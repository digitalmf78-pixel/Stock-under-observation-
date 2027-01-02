type Range = { from: number; to: number };
type Candle = { time: string };

export function captureChartViewport(symbol: string, candles: readonly Candle[], range: Range | null) {
  const last = candles.length - 1;
  if (!range || last < 0 || range.to <= range.from || (range.from <= 0 && range.to >= last)) return null;
  // Follow new bars at the right edge. Keep a historical view anchored to a dated candle.
  const atEnd = range.to >= last;
  const index = atEnd ? last : Math.max(0, Math.min(last, Math.round((range.from + range.to) / 2)));
  return { symbol, date: candles[index].time, atEnd, left: range.from - index, right: range.to - index };
}

export function restoreChartViewport(
  saved: ReturnType<typeof captureChartViewport>,
  symbol: string,
  candles: readonly Candle[],
): Range | null {
  if (!saved || saved.symbol !== symbol || !candles.length) return null;
  const anchor = candles.findIndex(candle => candle.time === saved.date);
  if (anchor < 0) return null;
  const index = saved.atEnd ? candles.length - 1 : anchor;
  return { from: index + saved.left, to: index + saved.right };
}

export function chartGestureOptions(wheelZoom: boolean) {
  return {
    handleScroll: { mouseWheel: wheelZoom, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { axisPressedMouseMove: true, mouseWheel: wheelZoom, pinch: wheelZoom },
  };
}
