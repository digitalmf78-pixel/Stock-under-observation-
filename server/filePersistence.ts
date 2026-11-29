import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let tmpSeq = 0;
const fileLocks = new Map<string, Promise<unknown>>();

/**
 * Serializes read-modify-write operations targeting the same file path so
 * concurrent requests or cross-module writers cannot clobber each other.
 */
export function withFileLock<T>(filePath: string, fn: () => T | Promise<T>): Promise<T> {
  const key = path.resolve(filePath);
  const prev = fileLocks.get(key) ?? Promise.resolve();
  const next = prev.then(
    () => fn(),
    () => fn()
  );
  const tail = next.then(
    () => undefined,
    () => undefined
  );
  fileLocks.set(key, tail);
  void tail.finally(() => {
    if (fileLocks.get(key) === tail) {
      fileLocks.delete(key);
    }
  });
  return next;
}

function getStagingDir(): string {
  const dir = path.join(os.tmpdir(), 'nse-atomic-staging');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function nextStagingTmpPath(filePath: string): string {
  tmpSeq += 1;
  const base = path.basename(filePath).replace(/[^a-zA-Z0-9._-]/g, '_') || 'file';
  return path.join(getStagingDir(), `${base}.tmp.${process.pid}.${Date.now()}.${tmpSeq}`);
}

function writeAndSyncFile(targetPath: string, content: string): void {
  const fd = fs.openSync(targetPath, 'w', 0o666);
  try {
    fs.writeFileSync(fd, content, 'utf-8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Persists text content safely with fsync and optional `.bak` preservation.
 * Stages temporary files strictly in `os.tmpdir()` (never creating transient `.tmp`
 * files inside the target directory, which avoids ENOENT races with workspace directory scanners).
 * When `os.tmpdir()` is on a different mount (`EXDEV`), writes directly after `.bak` preservation.
 */
export function atomicWriteFileSync(
  filePath: string,
  content: string,
  options?: { preserveBackup?: boolean }
): void {
  const targetDir = path.dirname(filePath);
  fs.mkdirSync(targetDir, { recursive: true });

  if (options?.preserveBackup && fs.existsSync(filePath)) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > 0) {
        const bakPath = `${filePath}.bak`;
        fs.copyFileSync(filePath, bakPath);
      }
    } catch {
      // Non-fatal backup failure; proceed with primary write
    }
  }

  let sameDevice = false;
  try {
    const stagingDir = getStagingDir();
    sameDevice = fs.statSync(stagingDir).dev === fs.statSync(targetDir).dev;
  } catch {
    sameDevice = false;
  }

  if (sameDevice) {
    const tmp = nextStagingTmpPath(filePath);
    try {
      writeAndSyncFile(tmp, content);
      try {
        fs.renameSync(tmp, filePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'EXDEV') throw err;
        // Cross-device fallback: write directly without creating transient workspace .tmp files
        writeAndSyncFile(filePath, content);
        return;
      }
    } finally {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
    }
  }

  writeAndSyncFile(filePath, content);
}

export function atomicWriteJsonSync(
  filePath: string,
  data: unknown,
  options?: { pretty?: boolean; preserveBackup?: boolean }
): void {
  const payload = options?.pretty
    ? JSON.stringify(data, null, 2) + '\n'
    : JSON.stringify(data);
  atomicWriteFileSync(filePath, payload, { preserveBackup: options?.preserveBackup });
}

/**
 * Reads and parses a JSON file safely, falling back to `.bak` if primary is corrupt.
 * When `throwOnCorruptWithoutBackup` is true, refuses to silently treat a corrupt
 * non-empty file as empty so callers do not accidentally overwrite existing data.
 */
export function readJsonSafe<T>(
  filePath: string,
  fallback: T,
  options?: {
    validate?: (parsed: unknown) => parsed is T;
    throwOnCorruptWithoutBackup?: boolean;
  }
): T {
  const tryParse = (candidate: string): { ok: true; value: T } | { ok: false; existsNonEmpty: boolean; err?: Error } => {
    if (!fs.existsSync(candidate)) {
      return { ok: false, existsNonEmpty: false };
    }
    try {
      const raw = fs.readFileSync(candidate, 'utf-8');
      if (raw.trim().length === 0) {
        return { ok: false, existsNonEmpty: false };
      }
      const parsed: unknown = JSON.parse(raw);
      if (options?.validate && !options.validate(parsed)) {
        return {
          ok: false,
          existsNonEmpty: true,
          err: new Error(`Validation failed for JSON store ${path.basename(candidate)}`),
        };
      }
      return { ok: true, value: parsed as T };
    } catch (err) {
      return {
        ok: false,
        existsNonEmpty: true,
        err: err instanceof Error ? err : new Error(String(err)),
      };
    }
  };

  const primary = tryParse(filePath);
  if (primary.ok) return primary.value;

  const backup = tryParse(`${filePath}.bak`);
  if (backup.ok) return backup.value;

  if (primary.existsNonEmpty && options?.throwOnCorruptWithoutBackup) {
    throw new Error(
      `Refusing to overwrite corrupted JSON store ${path.basename(filePath)}: ${
        primary.err?.message || 'parse error'
      }`
    );
  }

  return fallback;
}
