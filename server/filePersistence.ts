import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let tmpSeq = 0;
const fileLocks = new Map<string, Promise<unknown>>();

function canonicalLockKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  let probe = path.dirname(resolved);
  const trailing: string[] = [path.basename(resolved)];
  while (true) {
    try {
      if (fs.existsSync(probe)) {
        const realProbe = fs.realpathSync(probe);
        return path.join(realProbe, ...trailing.reverse());
      }
    } catch {
      return resolved;
    }
    const parent = path.dirname(probe);
    if (parent === probe) return resolved;
    trailing.push(path.basename(probe));
    probe = parent;
  }
}

/**
 * Serializes read-modify-write operations targeting the same canonical file path so
 * concurrent requests or cross-module writers cannot clobber each other.
 */
export function withFileLock<T>(filePath: string, fn: () => T | Promise<T>): Promise<T> {
  const key = canonicalLockKey(filePath);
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

function nextLocalTmpPath(filePath: string): string {
  tmpSeq += 1;
  const targetDir = path.dirname(filePath);
  const base = path.basename(filePath).replace(/[^a-zA-Z0-9._-]/g, '_') || 'file';
  const nonce = crypto.randomBytes(4).toString('hex');
  return path.join(targetDir, `.${base}.tmp.${process.pid}.${Date.now()}.${tmpSeq}.${nonce}`);
}

function writeAndSyncFile(targetPath: string, content: string): void {
  const fd = fs.openSync(targetPath, 'wx', 0o666);
  try {
    fs.writeFileSync(fd, content, 'utf-8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function atomicWriteViaTempRename(targetPath: string, content: string): void {
  const targetDir = path.dirname(targetPath);
  fs.mkdirSync(targetDir, { recursive: true });
  const tmp = nextLocalTmpPath(targetPath);
  let renamed = false;
  try {
    writeAndSyncFile(tmp, content);
    fs.renameSync(tmp, targetPath);
    renamed = true;
    try {
      const dirFd = fs.openSync(targetDir, 'r');
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Directory fsync is best-effort (unsupported on some virtual/Windows filesystems)
    }
  } finally {
    if (!renamed) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function isJsonPath(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.json');
}

function isValidJsonContent(raw: string): boolean {
  if (raw.trim().length === 0) return false;
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * Persists text content safely using a same-directory temporary file, fsync, and atomic rename.
 * Preserves `.bak` only when the existing primary file passes validation (for `.json` files or
 * custom validator), so a corrupted primary file NEVER overwrites a valid `.bak` backup.
 */
export function atomicWriteFileSync(
  filePath: string,
  content: string,
  options?: {
    preserveBackup?: boolean;
    validateContent?: (raw: string) => boolean;
  }
): void {
  const targetDir = path.dirname(filePath);
  fs.mkdirSync(targetDir, { recursive: true });

  const validator =
    options?.validateContent ?? (isJsonPath(filePath) ? isValidJsonContent : undefined);
  if (validator && !validator(content)) {
    throw new Error(`Refusing to write invalid content to ${path.basename(filePath)}`);
  }

  if (options?.preserveBackup && fs.existsSync(filePath)) {
    try {
      const existingRaw = fs.readFileSync(filePath, 'utf-8');
      const existingIsValid =
        existingRaw.trim().length > 0 && (!validator || validator(existingRaw));
      if (existingIsValid) {
        const bakPath = `${filePath}.bak`;
        atomicWriteViaTempRename(bakPath, existingRaw);
      }
    } catch {
      // Non-fatal backup read/copy failure; never overwrite valid .bak with unreadable/corrupt primary
    }
  }

  atomicWriteViaTempRename(filePath, content);
}

export function atomicWriteJsonSync(
  filePath: string,
  data: unknown,
  options?: {
    pretty?: boolean;
    preserveBackup?: boolean;
    validate?: (parsed: unknown) => boolean;
  }
): void {
  if (options?.validate && !options.validate(data)) {
    throw new Error(`Refusing to write invalid content to ${path.basename(filePath)}`);
  }
  const payload = options?.pretty
    ? JSON.stringify(data, null, 2) + '\n'
    : JSON.stringify(data);
  if (typeof payload !== 'string' || !isValidJsonContent(payload)) {
    throw new Error(`Refusing to write non-JSON payload to ${path.basename(filePath)}`);
  }
  const validateContent = options?.validate
    ? (raw: string): boolean => {
        if (raw.trim().length === 0) return false;
        try {
          const parsed: unknown = JSON.parse(raw);
          return Boolean(options.validate?.(parsed));
        } catch {
          return false;
        }
      }
    : isValidJsonContent;
  atomicWriteFileSync(filePath, payload, {
    preserveBackup: options?.preserveBackup ?? isJsonPath(filePath),
    validateContent,
  });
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
    onBackupRecovered?: (primaryPath: string) => void;
  }
): T {
  const tryParse = (
    candidate: string
  ): { ok: true; value: T } | { ok: false; existsNonEmpty: boolean; err?: Error } => {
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
  if (backup.ok) {
    try {
      options?.onBackupRecovered?.(filePath);
    } catch {
      // Recovery telemetry must never prevent returning a valid backup.
    }
    return backup.value;
  }

  if (primary.existsNonEmpty && options?.throwOnCorruptWithoutBackup) {
    throw new Error(
      `Refusing to overwrite corrupted JSON store ${path.basename(filePath)}: ${
        primary.err?.message || 'parse error'
      }`
    );
  }

  return fallback;
}
