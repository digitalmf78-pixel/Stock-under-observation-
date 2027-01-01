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
      connectionTimeoutMillis: 25_000,
      idleTimeoutMillis: 15_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err instanceof Error ? err.message : String(err));
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });

const TRANSIENT_SQLSTATE_CODES = new Set([
  '08000', // connection_exception
  '08001', // sqlclient_unable_to_establish_sqlconnection
  '08003', // connection_does_not_exist
  '08004', // sqlserver_rejected_establishment_of_sqlconnection
  '08006', // connection_failure
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
]);

const TRANSIENT_SOCKET_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

const TRANSIENT_MESSAGE_PATTERNS = [
  'connection terminated unexpectedly',
  'connection terminated due to connection timeout',
  'timeout exceeded when trying to connect',
  'client has encountered a connection error',
  'socket hang up',
  'the database system is starting up',
  'the database system is shutting down',
];

const NON_TRANSIENT_MESSAGE_PATTERNS = [
  'cannot use a pool after calling end',
  'forecast_ledger_event_conflict',
  'forecast_already_terminal',
];

export function isTransientDbError(error: unknown): boolean {
  let current: unknown = error;
  const visited = new Set<unknown>();

  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current);
    const errObj = current as { code?: unknown; message?: unknown; cause?: unknown };

    const code = typeof errObj.code === 'string' ? errObj.code.toUpperCase() : '';
    const message = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';

    if (NON_TRANSIENT_MESSAGE_PATTERNS.some((pattern) => message.includes(pattern))) {
      return false;
    }

    if (code && (TRANSIENT_SQLSTATE_CODES.has(code) || TRANSIENT_SOCKET_CODES.has(code))) {
      return true;
    }

    if (TRANSIENT_MESSAGE_PATTERNS.some((pattern) => message.includes(pattern))) {
      return true;
    }

    current = errObj.cause;
  }

  return false;
}

export interface TransientDbRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function withTransientDbRetry<T>(
  operation: () => Promise<T>,
  options: TransientDbRetryOptions = {},
): Promise<T> {
  const maxRetries =
    typeof options.maxRetries === 'number' && Number.isInteger(options.maxRetries) && options.maxRetries >= 0
      ? options.maxRetries
      : 2;
  const baseDelayMs =
    typeof options.baseDelayMs === 'number' && Number.isFinite(options.baseDelayMs) && options.baseDelayMs >= 0
      ? options.baseDelayMs
      : 400;
  const sleep = options.sleep ?? defaultSleep;

  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= maxRetries || !isTransientDbError(error)) {
        throw error;
      }
      const jitterMs = Math.floor(Math.random() * 120);
      const delayMs = baseDelayMs * 2 ** attempt + jitterMs;
      attempt += 1;
      await sleep(delayMs);
    }
  }
}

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

