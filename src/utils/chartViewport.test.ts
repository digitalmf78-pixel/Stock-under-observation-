import assert from 'node:assert/strict';
import test from 'node:test';
import { captureChartViewport, restoreChartViewport, chartGestureOptions } from './chartViewport.ts';

const candles = Array.from({ length: 160 }, (_, i) => ({
  time: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
}));

test('a 22-session chart keeps its zoom across overlays, expansion and a new live bar', () => {
  const range = { from: 138, to: 163 };
  const saved = captureChartViewport('AAA', candles, range);
  assert.deepEqual(restoreChartViewport(saved, 'AAA', candles), range);
  assert.deepEqual(restoreChartViewport(saved, 'AAA', [...candles, { time: '2026-06-10' }]), { from: 139, to: 164 });
  assert.equal(restoreChartViewport(saved, 'BBB', candles), null);
});

test('panned history follows its dates after backfill and resets when its anchor disappears', () => {
  const saved = captureChartViewport('AAA', candles, { from: 21.25, to: 43.75 });
  assert.deepEqual(restoreChartViewport(saved, 'AAA', [{ time: '2025-12-31' }, ...candles]), { from: 22.25, to: 44.75 });
  assert.equal(restoreChartViewport(saved, 'AAA', candles.slice(80)), null);
  assert.equal(captureChartViewport('AAA', candles, { from: -1, to: 159 }), null);
  assert.equal(captureChartViewport('AAA', candles, null), null);
});

test('wheel and pinch follow the selected control and vertical touch scroll belongs to the page', () => {
  for (const enabled of [false, true]) {
    const { handleScale, handleScroll } = chartGestureOptions(enabled);
    assert.equal(handleScale.mouseWheel, enabled);
    assert.equal(handleScale.pinch, enabled);
    assert.equal(handleScroll.mouseWheel, enabled);
    assert.equal(handleScroll.vertTouchDrag, false);
  }
});
