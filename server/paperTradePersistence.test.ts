import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PAPER_TRADES_FILE_BYTES,
  serializePaperTradesPayloadWithinLimit,
} from './paperTradePersistence.ts';

test('paper trade JSON serializer matches pretty atomic-write format and stays under cap', () => {
  const payload = serializePaperTradesPayloadWithinLimit({ trades: [] });
  assert.equal(payload, '{\n  "trades": []\n}\n');
  assert.ok(Buffer.byteLength(payload, 'utf8') <= MAX_PAPER_TRADES_FILE_BYTES);
});

test('paper trade persistence guard measures UTF-8 bytes and blocks oversize payloads', () => {
  assert.throws(
    () => serializePaperTradesPayloadWithinLimit({ note: '₹₹₹₹' }, 10),
    /exceeding the 10-byte file cap/
  );
  assert.ok(MAX_PAPER_TRADES_FILE_BYTES === 50 * 1024 * 1024);
});
