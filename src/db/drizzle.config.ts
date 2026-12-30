import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

export function resolveDrizzleDbCredentials(env: NodeJS.ProcessEnv = process.env) {
  const host = env['SQL_HOST']?.trim();
  const database = env['SQL_DB_NAME']?.trim();
  const user = env['SQL_ADMIN_USER']?.trim() || env['SQL_USER']?.trim();
  const password = env['SQL_ADMIN_PASSWORD']?.trim() || env['SQL_PASSWORD']?.trim();

  if (!host) throw new Error('SQL_HOST must be set in environment variables.');
  if (!database) throw new Error('SQL_DB_NAME must be set in environment variables.');
  if (!user) throw new Error('SQL_ADMIN_USER or SQL_USER must be set in environment variables.');
  if (!password) throw new Error('SQL_ADMIN_PASSWORD or SQL_PASSWORD must be set in environment variables.');

  return { host, user, password, database, ssl: false as const };
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: resolveDrizzleDbCredentials(),
  verbose: true,
});
