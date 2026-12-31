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

function writeAndSyncFile(targetPath: string, content: string): number {
  const buf = Buffer.from(content, 'utf-8');
  const fd = fs.openSync(targetPath, 'wx', 0o666);
  try {
    let offset = 0;
    while (offset < buf.length) {
      const written = fs.writeSync(fd, buf, offset, buf.length - offset);
      if (written <= 0) {
        throw new Error(`Short write while staging ${path.basename(targetPath)} (${offset}/${buf.length} bytes)`);
      }
      offset += written;
    }
    fs.fsyncSync(fd);
    return buf.length;
  } finally {
    fs.closeSync(fd);
  }
}

function validateStagedTempFile(
  tmpPath: string,
  expectedContent: string,
  expectedBytes: number,
  validateContent?: (raw: string) => boolean
): void {
  const stat = fs.statSync(tmpPath);
  if (stat.size !== expectedBytes) {
    throw new Error(
      `Staged temp file size mismatch for ${path.basename(tmpPath)}: expected ${expectedBytes} bytes, got ${stat.size}`
    );
  }
  const readBack = fs.readFileSync(tmpPath, 'utf-8');
  if (readBack !== expectedContent) {
    throw new Error(`Staged temp file content verification failed for ${path.basename(tmpPath)}`);
  }
  if (validateContent && !validateContent(readBack)) {
    throw new Error(`Staged temp file failed validation for ${path.basename(tmpPath)}`);
  }
}

function atomicWriteViaTempRename(
  targetPath: string,
  content: string,
  validateContent?: (raw: string) => boolean
): void {
  const targetDir = path.dirname(targetPath);
  fs.mkdirSync(targetDir, { recursive: true });
  const tmp = nextLocalTmpPath(targetPath);
  let renamed = false;
  try {
    const expectedBytes = writeAndSyncFile(tmp, content);
    validateStagedTempFile(tmp, content, expectedBytes, validateContent);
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
 * Persists text content safely using a same-directory temporary file, fsync, on-disk
 * readback/parse/structure validation, and atomic rename.
 * Promotes `.bak` via its own validated temporary file ONLY when the existing primary file
 * passes validation, so a corrupted primary file or interrupted write NEVER replaces the
 * last known-good `.bak` backup.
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
        atomicWriteViaTempRename(bakPath, existingRaw, validator);
      } else {
        console.warn(
          `[filePersistence] Preserving existing backup for ${path.basename(filePath)}; current primary failed validation.`
        );
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.warn(
        `[filePersistence] Backup promotion skipped for ${path.basename(filePath)}; existing .bak preserved: ${detail}`
      );
    }
  }

  atomicWriteViaTempRename(filePath, content, validator);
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
 * Reads and parses a JSON file safely, falling back to `.bak` if primary is corrupt or missing.
 * When `throwOnCorruptWithoutBackup` is true, fails closed with an explicit RECOVERY_REQUIRED
 * error if recovery cannot succeed so callers never silently overwrite or reset historical data.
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

  const backupPath = `${filePath}.bak`;
  const backup = tryParse(backupPath);
  if (backup.ok) {
    try {
      options?.onBackupRecovered?.(filePath);
    } catch {
      // Recovery telemetry must never prevent returning a valid backup.
    }
    return backup.value;
  }

  if (options?.throwOnCorruptWithoutBackup && (primary.existsNonEmpty || backup.existsNonEmpty)) {
    const base = path.basename(filePath);
    if (primary.existsNonEmpty && backup.existsNonEmpty) {
      throw new Error(
        `RECOVERY_REQUIRED: Both ${base} and ${base}.bak are invalid or corrupt (primary: ${
          primary.err?.message || 'parse error'
        }; backup: ${backup.err?.message || 'parse error'}). Refusing to overwrite corrupted JSON store ${base}.`
      );
    }
    if (primary.existsNonEmpty) {
      throw new Error(
        `RECOVERY_REQUIRED: Refusing to overwrite corrupted JSON store ${base} (no valid backup available): ${
          primary.err?.message || 'parse error'
        }`
      );
    }
    throw new Error(
      `RECOVERY_REQUIRED: Primary JSON store ${base} is missing/empty and backup ${base}.bak is corrupt: ${
        backup.err?.message || 'parse error'
      }`
    );
  }

  return fallback;
}
