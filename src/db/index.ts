import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export function isSqlDatabaseConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env['SQL_HOST']?.trim() &&
      env['SQL_DB_NAME']?.trim() &&
      env['SQL_USER']?.trim() &&
      env['SQL_PASSWORD']?.trim(),
  );
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err instanceof Error ? err.message : String(err));
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });

export interface SqlHealthStatus {
  configured: boolean;
  ok: boolean;
  status: 'OK' | 'UNAVAILABLE' | 'UNCONFIGURED';
}

export interface CheckSqlHealthOptions {
  timeoutMs?: number;
  cacheMs?: number;
  force?: boolean;
  nowMs?: number;
  isConfigured?: () => boolean;
  executePing?: () => Promise<unknown>;
}

let cachedSqlHealth: { value: SqlHealthStatus; expiresAtMs: number } | null = null;

export async function checkSqlHealth(options: CheckSqlHealthOptions = {}): Promise<SqlHealthStatus> {
  const configured = (options.isConfigured ?? (() => isSqlDatabaseConfigured()))();
  if (!configured) {
    return { configured: false, ok: false, status: 'UNCONFIGURED' };
  }

  const nowMs = options.nowMs ?? Date.now();
  const cacheMs =
    typeof options.cacheMs === 'number' && Number.isFinite(options.cacheMs) && options.cacheMs >= 0
      ? options.cacheMs
      : 15_000;
  const usesCustomPing = typeof options.executePing === 'function';

  if (!usesCustomPing && !options.force && cachedSqlHealth && nowMs < cachedSqlHealth.expiresAtMs) {
    return cachedSqlHealth.value;
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 2_500;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let result: SqlHealthStatus;
  try {
    await Promise.race([
      Promise.resolve().then(() => (options.executePing ? options.executePing() : pool.query('SELECT 1'))),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('SQL health ping timed out')), timeoutMs);
      }),
    ]);
    result = { configured: true, ok: true, status: 'OK' };
  } catch {
    result = { configured: true, ok: false, status: 'UNAVAILABLE' };
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!usesCustomPing && cacheMs > 0) {
    cachedSqlHealth = { value: result, expiresAtMs: nowMs + cacheMs };
  }
  return result;
}

