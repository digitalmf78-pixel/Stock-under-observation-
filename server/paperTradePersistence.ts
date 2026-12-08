export const MAX_PAPER_TRADES_FILE_BYTES = 50 * 1024 * 1024;

/** Serialize the same pretty JSON payload used by atomicWriteJsonSync and enforce the project file-size cap. */
export function serializePaperTradesPayloadWithinLimit(
  data: unknown,
  maxBytes = MAX_PAPER_TRADES_FILE_BYTES
): string {
  const payload = JSON.stringify(data, null, 2) + '\n';
  const bytes = Buffer.byteLength(payload, 'utf8');
  if (bytes > maxBytes) {
    throw new Error(
      `Paper trade persistence blocked: paper_trades.json would be ${bytes} bytes, exceeding the ${maxBytes}-byte file cap.`
    );
  }
  return payload;
}
