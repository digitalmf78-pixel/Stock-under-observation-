import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { is, sql } from 'drizzle-orm';
import { getTableConfig, PgDialect, PgTable, type PgColumn } from 'drizzle-orm/pg-core';
import { createRequire } from 'node:module';
import * as dbSchema from '../src/db/schema.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const DRIZZLE_DIR = path.join(REPO_ROOT, 'drizzle');
const MIGRATION_TAG = '0000_aimi_shadow_contract';
const MIGRATION_PATH = path.join(DRIZZLE_DIR, `${MIGRATION_TAG}.sql`);
const JOURNAL_PATH = path.join(DRIZZLE_DIR, 'meta', '_journal.json');
const SNAPSHOT_PATH = path.join(DRIZZLE_DIR, 'meta', '0000_snapshot.json');
const DRIZZLE_CONFIG_PATH = path.join(REPO_ROOT, 'src', 'db', 'drizzle.config.ts');

const pgDialect = new PgDialect();

interface ParsedColumnDef {
  sqlType: string;
  notNull: boolean;
  primaryKey: boolean;
  defaultSql: string | null;
}

interface ParsedIndexDef {
  name: string;
  table: string;
  unique: boolean;
  columns: string[];
}

interface ParsedFkDef {
  name: string;
  table: string;
  column: string;
  refTable: string;
  refColumn: string;
}

function stripSqlComments(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) => {
      const idx = line.indexOf('--');
      if (idx === -1) return line;
      return line.slice(0, idx);
    })
    .join('\n');
}

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function normalizeDefault(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  let d = normalizeWhitespace(raw).toLowerCase();
  if (d.startsWith('(') && d.endsWith(')')) d = d.slice(1, -1).trim();
  // Normalize typed string defaults: 'foo'::text === 'foo'
  d = d.replace(/^('(?:[^']|'')*')::(?:text|character varying)$/, '$1');
  return d;
}

function getSchemaColumnDefaultSql(col: PgColumn): string | null {
  if (!col.hasDefault) return null;
  const def = col.default;
  if (def === undefined) return null;
  if (typeof def === 'object' && def !== null && 'queryChunks' in def) {
    return pgDialect.sqlToQuery(def as ReturnType<typeof sql>).sql;
  }
  if (col.columnType === 'PgJsonb') {
    return `'${JSON.stringify(def).replace(/'/g, "''")}'::jsonb`;
  }
  if (typeof def === 'string') {
    return `'${def.replace(/'/g, "''")}'::text`;
  }
  if (typeof def === 'boolean' || typeof def === 'number') {
    return String(def);
  }
  throw new Error(`Unsupported default representation on column ${col.name}: ${String(def)}`);
}

function parseColumnSpec(specRaw: string): ParsedColumnDef {
  let spec = normalizeWhitespace(specRaw);
  let primaryKey = false;
  let notNull = false;
  let defaultSql: string | null = null;

  if (/\bNOT NULL\b/i.test(spec)) {
    notNull = true;
    spec = spec.replace(/\bNOT NULL\b/gi, '').trim();
  }
  if (/\bPRIMARY KEY\b/i.test(spec)) {
    primaryKey = true;
    spec = spec.replace(/\bPRIMARY KEY\b/gi, '').trim();
  }
  const defMatch = spec.match(/\bDEFAULT\s+(.+)$/i);
  if (defMatch) {
    defaultSql = defMatch[1]!.trim();
    spec = spec.slice(0, defMatch.index).trim();
  }

  return {
    sqlType: normalizeWhitespace(spec).toLowerCase(),
    notNull,
    primaryKey,
    defaultSql,
  };
}

function parseCreateTables(sqlText: string): {
  tables: Map<string, Map<string, ParsedColumnDef>>;
  tableUniqueConstraints: Map<string, Array<{ name: string; columns: string[] }>>;
} {
  const tables = new Map<string, Map<string, ParsedColumnDef>>();
  const tableUniqueConstraints = new Map<string, Array<{ name: string; columns: string[] }>>();
  const re = /CREATE TABLE IF NOT EXISTS "public"\."([a-z0-9_]+)"\s*\(([\s\S]*?)\);/gi;

  for (const match of sqlText.matchAll(re)) {
    const tableName = match[1]!;
    const body = match[2]!;
    const cols = new Map<string, ParsedColumnDef>();
    const uqs: Array<{ name: string; columns: string[] }> = [];

    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.trim().replace(/,$/, '').trim();
      if (!line) continue;

      const uqMatch = line.match(/^CONSTRAINT "([a-z0-9_]+)" UNIQUE \(([^)]+)\)$/i);
      if (uqMatch) {
        uqs.push({
          name: uqMatch[1]!,
          columns: uqMatch[2]!.split(',').map((c) => c.trim().replace(/^"|"$/g, '')),
        });
        continue;
      }

      const colMatch = line.match(/^"([a-z0-9_]+)"\s+(.+)$/);
      assert.ok(colMatch, `Unrecognized line in CREATE TABLE ${tableName}: ${line}`);
      cols.set(colMatch[1]!, parseColumnSpec(colMatch[2]!));
    }

    tables.set(tableName, cols);
    tableUniqueConstraints.set(tableName, uqs);
  }

  return { tables, tableUniqueConstraints };
}

function parseAlterAddColumns(sqlText: string): Map<string, Map<string, ParsedColumnDef>> {
  const result = new Map<string, Map<string, ParsedColumnDef>>();
  const re = /ALTER TABLE "public"\."([a-z0-9_]+)" ADD COLUMN IF NOT EXISTS "([a-z0-9_]+)"\s+([^;]+);/gi;

  for (const match of sqlText.matchAll(re)) {
    const tableName = match[1]!;
    const colName = match[2]!;
    const spec = parseColumnSpec(match[3]!);
    if (!result.has(tableName)) result.set(tableName, new Map());
    result.get(tableName)!.set(colName, spec);
  }
  return result;
}

function parseIndexes(sqlText: string): ParsedIndexDef[] {
  const indexes: ParsedIndexDef[] = [];
  const re = /CREATE (UNIQUE )?INDEX IF NOT EXISTS "([a-z0-9_]+)" ON "public"\."([a-z0-9_]+)" USING btree \(([^)]+)\);/gi;

  for (const match of sqlText.matchAll(re)) {
    indexes.push({
      unique: Boolean(match[1]),
      name: match[2]!,
      table: match[3]!,
      columns: match[4]!.split(',').map((c) => c.trim().replace(/^"|"$/g, '')),
    });
  }
  return indexes;
}

function extractDoBlocks(sqlText: string): string[] {
  return Array.from(sqlText.matchAll(/DO \$\$[\s\S]*?END \$\$;/gi), (m) => m[0]);
}

function parseGuardedForeignKeys(sqlText: string): ParsedFkDef[] {
  const fks: ParsedFkDef[] = [];
  for (const block of extractDoBlocks(sqlText)) {
    const match = block.match(
      /conname = '([a-z0-9_]+)'[\s\S]*?conrelid = 'public\.([a-z0-9_]+)'::regclass[\s\S]*?ADD CONSTRAINT "([a-z0-9_]+)"\s+FOREIGN KEY \("([a-z0-9_]+)"\)\s+REFERENCES "public"\."([a-z0-9_]+)"\("([a-z0-9_]+)"\)/i,
    );
    if (!match) continue;
    assert.equal(match[1], match[3], `FK guard conname mismatch: ${match[1]} vs ${match[3]}`);
    fks.push({
      name: match[1]!,
      table: match[2]!,
      column: match[4]!,
      refTable: match[5]!,
      refColumn: match[6]!,
    });
  }
  return fks;
}

function parseGuardedUniqueConstraints(sqlText: string): Array<{ name: string; table: string; columns: string[] }> {
  const uqs: Array<{ name: string; table: string; columns: string[] }> = [];
  for (const block of extractDoBlocks(sqlText)) {
    const match = block.match(
      /conname = '([a-z0-9_]+)'[\s\S]*?conrelid = 'public\.([a-z0-9_]+)'::regclass[\s\S]*?ADD CONSTRAINT "([a-z0-9_]+)"\s+UNIQUE \(([^)]+)\)/i,
    );
    if (!match) continue;
    assert.equal(match[1], match[3], `UNIQUE guard conname mismatch: ${match[1]} vs ${match[3]}`);
    uqs.push({
      name: match[1]!,
      table: match[2]!,
      columns: match[4]!.split(',').map((c) => c.trim().replace(/^"|"$/g, '')),
    });
  }
  return uqs;
}

function getExportedPgTables(): PgTable[] {
  return (Object.values(dbSchema) as unknown[]).filter((val): val is PgTable => is(val, PgTable));
}

test('drizzle config, journal, and migration artifact exist and are consistent', () => {
  const configSource = fs.readFileSync(DRIZZLE_CONFIG_PATH, 'utf8');
  assert.match(configSource, /schema:\s*['"]\.\/src\/db\/schema\.ts['"]/);
  assert.match(configSource, /out:\s*['"]\.\/drizzle['"]/);
  assert.match(configSource, /dialect:\s*['"]postgresql['"]/);

  assert.equal(fs.existsSync(MIGRATION_PATH), true, 'Missing migration SQL file');
  assert.equal(fs.existsSync(JOURNAL_PATH), true, 'Missing Drizzle meta journal');

  const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8')) as {
    version: string;
    dialect: string;
    entries: Array<{ idx: number; tag: string; breakpoints: boolean }>;
  };
  assert.equal(journal.dialect, 'postgresql');
  assert.equal(journal.entries.length, 1);
  assert.equal(journal.entries[0]?.idx, 0);
  assert.equal(journal.entries[0]?.tag, MIGRATION_TAG);
  assert.equal(journal.entries[0]?.breakpoints, true);
});

test('migration SQL is strictly additive, idempotent, and contains zero destructive operations', () => {
  const raw = fs.readFileSync(MIGRATION_PATH, 'utf8');
  const code = stripSqlComments(raw);
  const codeWithoutOnDeleteNoAction = code.replace(/ON DELETE no action/gi, '');

  for (const forbidden of [
    /\bDROP\s+(TABLE|INDEX|COLUMN|CONSTRAINT|SCHEMA)\b/i,
    /\bTRUNCATE\b/i,
    /\bDELETE\s+FROM\b/i,
    /\bALTER\s+COLUMN\b/i,
    /\bUPDATE\s+"?public"?\./i,
    /\bINSERT\s+INTO\b/i,
  ]) {
    assert.equal(
      forbidden.test(codeWithoutOnDeleteNoAction),
      false,
      `Forbidden non-additive SQL matched ${forbidden}`,
    );
  }

  for (const match of code.matchAll(/\bCREATE\s+TABLE\b([^;]+)/gi)) {
    assert.match(match[0], /CREATE TABLE IF NOT EXISTS/i);
  }
  for (const match of code.matchAll(/\bCREATE\s+(UNIQUE\s+)?INDEX\b([^;]+)/gi)) {
    assert.match(match[0], /CREATE (?:UNIQUE )?INDEX IF NOT EXISTS/i);
  }
  for (const match of code.matchAll(/\bADD\s+COLUMN\b([^;]+)/gi)) {
    assert.match(match[0], /ADD COLUMN IF NOT EXISTS/i);
  }
});

test('migration SQL achieves exact column, type, nullability, default, constraint, and index parity with src/db/schema.ts', () => {
  const raw = fs.readFileSync(MIGRATION_PATH, 'utf8');
  const code = stripSqlComments(raw);
  const schemaTables = getExportedPgTables();
  assert.equal(schemaTables.length, 6, 'Expected 6 exported pgTable definitions');

  const { tables: sqlTables, tableUniqueConstraints } = parseCreateTables(code);
  const alterCols = parseAlterAddColumns(code);
  const sqlIndexes = parseIndexes(code);
  const sqlFks = parseGuardedForeignKeys(code);
  const sqlGuardedUqs = parseGuardedUniqueConstraints(code);

  const schemaTableNames = schemaTables.map((t) => getTableConfig(t).name).sort();
  assert.deepEqual(Array.from(sqlTables.keys()).sort(), schemaTableNames);

  const expectedIndexes: ParsedIndexDef[] = [];
  const expectedFks: ParsedFkDef[] = [];
  const expectedUqs: Array<{ name: string; table: string; columns: string[] }> = [];

  for (const table of schemaTables) {
    const cfg = getTableConfig(table);
    const sqlCols = sqlTables.get(cfg.name);
    assert.ok(sqlCols, `Missing CREATE TABLE for ${cfg.name}`);

    const schemaColNames = cfg.columns.map((c) => c.name).sort();
    assert.deepEqual(
      Array.from(sqlCols.keys()).sort(),
      schemaColNames,
      `Column set mismatch on table ${cfg.name}`,
    );

    const tableAlterCols = alterCols.get(cfg.name) ?? new Map<string, ParsedColumnDef>();

    for (const col of cfg.columns) {
      const actual: ParsedColumnDef | undefined = sqlCols.get(col.name);
      assert.ok(actual, `Missing column ${cfg.name}.${col.name} in CREATE TABLE`);
      assert.equal(
        actual.sqlType,
        col.getSQLType().toLowerCase(),
        `Type mismatch on ${cfg.name}.${col.name}`,
      );
      assert.equal(
        actual.notNull,
        col.notNull,
        `Nullability mismatch on ${cfg.name}.${col.name}`,
      );
      assert.equal(
        actual.primaryKey,
        col.primary,
        `Primary key mismatch on ${cfg.name}.${col.name}`,
      );

      // serial primary keys get an implicit sequence default in PostgreSQL
      const expectedDefault =
        col.columnType === 'PgSerial' ? null : normalizeDefault(getSchemaColumnDefaultSql(col));
      assert.equal(
        normalizeDefault(actual.defaultSql),
        expectedDefault,
        `Default mismatch on ${cfg.name}.${col.name}`,
      );

      // Every non-PK column must also have an idempotent ALTER TABLE ... ADD COLUMN IF NOT EXISTS statement
      if (!col.primary) {
        const alterDef = tableAlterCols.get(col.name);
        assert.ok(alterDef, `Missing ADD COLUMN IF NOT EXISTS for ${cfg.name}.${col.name}`);
        assert.equal(alterDef.sqlType, actual.sqlType, `ALTER type mismatch on ${cfg.name}.${col.name}`);
        assert.equal(alterDef.notNull, actual.notNull, `ALTER nullability mismatch on ${cfg.name}.${col.name}`);
        assert.equal(
          normalizeDefault(alterDef.defaultSql),
          normalizeDefault(actual.defaultSql),
          `ALTER default mismatch on ${cfg.name}.${col.name}`,
        );
      }

      if (col.isUnique) {
        assert.ok(col.uniqueName, `Unique column ${cfg.name}.${col.name} must have uniqueName`);
        expectedUqs.push({ name: col.uniqueName!, table: cfg.name, columns: [col.name] });
      }
    }

    for (const idx of cfg.indexes) {
      assert.ok(idx.config.name, `Index on ${cfg.name} must have an explicit name`);
      expectedIndexes.push({
        name: idx.config.name,
        table: cfg.name,
        unique: idx.config.unique,
        columns: idx.config.columns.map((c) => {
          assert.ok('name' in c, `Unexpected expression index in ${idx.config.name}`);
          return (c as PgColumn).name;
        }),
      });
    }

    for (const fk of cfg.foreignKeys) {
      const ref = fk.reference();
      const refCfg = getTableConfig(ref.foreignTable);
      assert.equal(ref.columns.length, 1);
      assert.equal(ref.foreignColumns.length, 1);
      expectedFks.push({
        name: fk.getName(),
        table: cfg.name,
        column: ref.columns[0]!.name,
        refTable: refCfg.name,
        refColumn: ref.foreignColumns[0]!.name,
      });
    }
  }

  // Exact unique constraints parity (both inside CREATE TABLE and guarded DO $$ block)
  const createTableUqs = Array.from(tableUniqueConstraints.entries()).flatMap(([table, list]) =>
    list.map((uq) => ({ table, ...uq })),
  );
  const sortByName = <T extends { name: string }>(arr: T[]) =>
    [...arr].sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(sortByName(createTableUqs), sortByName(expectedUqs));
  assert.deepEqual(sortByName(sqlGuardedUqs), sortByName(expectedUqs));

  // Exact foreign keys parity
  assert.deepEqual(sortByName(sqlFks), sortByName(expectedFks));

  // Exact indexes parity
  assert.deepEqual(sortByName(sqlIndexes), sortByName(expectedIndexes));
});

test('SQL-MIG-01: drizzle/meta/0000_snapshot.json matches src/db/schema.ts, journal entry 0, and produces zero future diff', async () => {
  assert.equal(fs.existsSync(SNAPSHOT_PATH), true, 'Missing drizzle/meta/0000_snapshot.json');

  const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8')) as {
    version: string;
    dialect: string;
    entries: Array<{ idx: number; version: string; tag: string; breakpoints: boolean }>;
  };
  const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8')) as {
    id: string;
    prevId: string;
    version: string;
    dialect: string;
    tables: Record<
      string,
      {
        name: string;
        schema: string;
        columns: Record<string, { name: string; type: string; notNull: boolean }>;
      }
    >;
  };

  assert.equal(snapshot.version, journal.version);
  assert.equal(snapshot.dialect, journal.dialect);
  assert.equal(journal.entries[0]?.idx, 0);
  assert.equal(journal.entries[0]?.tag, MIGRATION_TAG);
  assert.equal(snapshot.prevId, '00000000-0000-0000-0000-000000000000');
  assert.match(snapshot.id, /^[0-9a-f-]{36}$/i);

  const schemaTables = getExportedPgTables();
  const expectedKeys = schemaTables.map((t) => `public.${getTableConfig(t).name}`).sort();
  assert.deepEqual(Object.keys(snapshot.tables).sort(), expectedKeys);

  for (const table of schemaTables) {
    const cfg = getTableConfig(table);
    const snapTable = snapshot.tables[`public.${cfg.name}`];
    assert.ok(snapTable, `Missing snapshot table public.${cfg.name}`);
    assert.deepEqual(
      Object.keys(snapTable.columns).sort(),
      cfg.columns.map((c) => c.name).sort(),
    );
    for (const col of cfg.columns) {
      const snapCol = snapTable.columns[col.name];
      assert.ok(snapCol, `Missing snapshot column ${cfg.name}.${col.name}`);
      assert.equal(snapCol.type.toLowerCase(), col.getSQLType().toLowerCase());
      assert.equal(snapCol.notNull, col.notNull);
    }
  }

  const require = createRequire(path.join(REPO_ROOT, 'package.json'));
  const { generateDrizzleJson, generateMigration } = require('drizzle-kit/api') as {
    generateDrizzleJson: (schema: unknown, prevId?: string) => Promise<{ id: string }>;
    generateMigration: (prev: unknown, cur: unknown) => Promise<string[]>;
  };
  const nextSnapshot = await generateDrizzleJson(dbSchema, snapshot.id);
  const diffStatements = await generateMigration(snapshot, nextSnapshot);
  assert.deepEqual(diffStatements, [], 'Baseline snapshot should produce zero diff against current schema');
});
