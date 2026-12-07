import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
} from 'lightweight-charts';
import { RotateCcw } from 'lucide-react';
import {
  buildBhavcopyCandlestickDataset,
  type ChartSessionMeta,
  type HistoryBarWithIndicators,
} from '../utils/bhavcopyChartData';

export interface CandlestickPriceLevels {
  buyZoneLow: number | null;
  buyZoneHigh: number | null;
  maxChaseCap: number | null;
  stopLoss: number | null;
  uTurnTarget?: number | null;
  uTurnStopLoss?: number | null;
}

interface BhavcopyCandlestickChartProps {
  symbol: string;
  history: ReadonlyArray<HistoryBarWithIndicators>;
  levels: CandlestickPriceLevels;
  height?: number;
}

function formatTimeKey(time: Time | undefined): string | null {
  if (!time) return null;
  if (typeof time === 'string') return time;
  if (typeof time === 'object' && 'year' in time) {
    const mm = String(time.month).padStart(2, '0');
    const dd = String(time.day).padStart(2, '0');
    return `${time.year}-${mm}-${dd}`;
  }
  return null;
}

export const BhavcopyCandlestickChart: React.FC<BhavcopyCandlestickChartProps> = ({
  symbol,
  history,
  levels,
  height = 360,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);

  const [showLevels, setShowLevels] = useState(true);
  const [showEmas, setShowEmas] = useState(true);
  const [showVolume, setShowVolume] = useState(true);
  const [hoveredMeta, setHoveredMeta] = useState<ChartSessionMeta | null>(null);

  const dataset = useMemo(() => buildBhavcopyCandlestickDataset(history), [history]);
  const activeMeta = hoveredMeta ?? dataset.latestMeta;

  useEffect(() => {
    setHoveredMeta(null);
  }, [symbol, dataset.latestMeta?.time]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || dataset.candles.length < 2) {
      return;
    }

    let disposed = false;
    const initialWidth = Math.max(280, Math.floor(container.clientWidth || 640));

    const chart = createChart(container, {
      width: initialWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: '#FFFFFF' },
        textColor: '#475569',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 11,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: '#F1F5F9' },
        horzLines: { color: '#F1F5F9' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: '#94A3B8',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#0F172A',
        },
        horzLine: {
          color: '#94A3B8',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#0F172A',
        },
      },
      rightPriceScale: {
        borderColor: '#E2E8F0',
        scaleMargins: {
          top: 0.08,
          bottom: showVolume ? 0.24 : 0.08,
        },
      },
      timeScale: {
        borderColor: '#E2E8F0',
        timeVisible: false,
        rightOffset: 4,
        barSpacing: dataset.candles.length <= 45 ? 12 : 8,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true,
      },
    });

    chartRef.current = chart;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#059669',
      downColor: '#E11D48',
      borderVisible: false,
      wickUpColor: '#059669',
      wickDownColor: '#E11D48',
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: 0.05,
      },
    });
    candleSeries.setData(dataset.candles);
    candleSeriesRef.current = candleSeries;

    if (showVolume && dataset.volume.length > 0) {
      const volumeSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
        lastValueVisible: false,
        priceLineVisible: false,
      });
      chart.priceScale('volume').applyOptions({
        scaleMargins: {
          top: 0.8,
          bottom: 0,
        },
      });
      volumeSeries.setData(dataset.volume);
    }

    if (showEmas && dataset.ema21.length >= 2) {
      const ema21Series = chart.addSeries(LineSeries, {
        color: '#059669',
        lineWidth: 2,
        crosshairMarkerVisible: false,
        lastValueVisible: true,
        priceLineVisible: false,
        title: 'EMA21',
      });
      ema21Series.setData(dataset.ema21);
    }

    if (showEmas && dataset.ema44.length >= 2) {
      const ema44Series = chart.addSeries(LineSeries, {
        color: '#7C3AED',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        crosshairMarkerVisible: false,
        lastValueVisible: true,
        priceLineVisible: false,
        title: 'EMA44',
      });
      ema44Series.setData(dataset.ema44);
    }

    priceLinesRef.current = [];
    if (showLevels) {
      const addLevelLine = (
        price: number | null | undefined,
        color: string,
        title: string,
        lineStyle: LineStyle
      ) => {
        if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
          return;
        }
        const line = candleSeries.createPriceLine({
          price,
          color,
          lineWidth: 1,
          lineStyle,
          axisLabelVisible: true,
          title,
        });
        priceLinesRef.current.push(line);
      };

      addLevelLine(levels.buyZoneHigh, '#059669', 'Buy Zone Cap', LineStyle.Dashed);
      if (
        levels.buyZoneLow !== null &&
        levels.buyZoneHigh !== null &&
        Math.abs(levels.buyZoneLow - levels.buyZoneHigh) >= 0.5
      ) {
        addLevelLine(levels.buyZoneLow, '#10B981', 'Buy Zone Base', LineStyle.Dotted);
      }
      addLevelLine(levels.maxChaseCap, '#D97706', 'Max Chase Cap', LineStyle.Dashed);
      addLevelLine(levels.stopLoss, '#DC2626', 'Stop-Loss', LineStyle.Solid);
      addLevelLine(levels.uTurnTarget, '#2563EB', 'U-Turn Target', LineStyle.Dotted);
      if (
        levels.uTurnStopLoss !== null &&
        levels.uTurnStopLoss !== undefined &&
        (levels.stopLoss === null || Math.abs(levels.uTurnStopLoss - levels.stopLoss) >= 0.5)
      ) {
        addLevelLine(levels.uTurnStopLoss, '#BE123C', 'U-Turn Inv', LineStyle.Dotted);
      }
    }

    chart.timeScale().fitContent();

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (disposed) return;
      if (!param.point || !param.time) {
        setHoveredMeta(null);
        return;
      }
      const key = formatTimeKey(param.time);
      if (key && dataset.metaByTime[key]) {
        setHoveredMeta(dataset.metaByTime[key]);
      } else {
        setHoveredMeta(null);
      }
    };
    chart.subscribeCrosshairMove(handleCrosshairMove);

    const resizeChart = () => {
      if (disposed || !containerRef.current || !chartRef.current) return;
      const nextWidth = Math.floor(containerRef.current.clientWidth);
      if (nextWidth > 0) {
        chartRef.current.applyOptions({ width: Math.max(280, nextWidth) });
      }
    };

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => resizeChart());
      observer.observe(container);
    }
    window.addEventListener('resize', resizeChart);

    return () => {
      disposed = true;
      window.removeEventListener('resize', resizeChart);
      observer?.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      priceLinesRef.current = [];
      candleSeriesRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, [
    dataset,
    height,
    showLevels,
    showEmas,
    showVolume,
    levels.buyZoneLow,
    levels.buyZoneHigh,
    levels.maxChaseCap,
    levels.stopLoss,
    levels.uTurnTarget,
    levels.uTurnStopLoss,
  ]);

  if (dataset.candles.length < 2) {
    return (
      <div className="p-6 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md">
        Insufficient valid Bhavcopy OHLC bars for {symbol} ({dataset.candles.length} valid session
        {dataset.candles.length === 1 ? '' : 's'}). Candlesticks are never fabricated from missing data.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Crosshair Readout + Overlay Controls */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 px-3 py-2 bg-slate-50 border border-slate-200/80 rounded-md">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-slate-700">
          {activeMeta && (
            <>
              <span className="font-semibold text-slate-900">{activeMeta.time}</span>
              <span>O {activeMeta.open.toFixed(2)}</span>
              <span>H {activeMeta.high.toFixed(2)}</span>
              <span>L {activeMeta.low.toFixed(2)}</span>
              <span
                className={`font-semibold ${
                  activeMeta.close >= activeMeta.open ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                C {activeMeta.close.toFixed(2)}
              </span>
              {activeMeta.ema21 !== null && (
                <span className="text-emerald-700">E21 {activeMeta.ema21.toFixed(1)}</span>
              )}
              {activeMeta.ema44 !== null && (
                <span className="text-violet-700">E44 {activeMeta.ema44.toFixed(1)}</span>
              )}
              {activeMeta.delivPer !== null && (
                <span className="text-blue-700">Deliv {activeMeta.delivPer.toFixed(1)}%</span>
              )}
              {activeMeta.turnoverLacs !== null && (
                <span>Turn ₹{(activeMeta.turnoverLacs / 100).toFixed(2)}Cr</span>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowLevels((v) => !v)}
            aria-pressed={showLevels}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
              showLevels
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
            }`}
          >
            Buy / Stop Levels
          </button>
          <button
            type="button"
            onClick={() => setShowEmas((v) => !v)}
            aria-pressed={showEmas}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
              showEmas
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
            }`}
          >
            EMA 21 / 44
          </button>
          <button
            type="button"
            onClick={() => setShowVolume((v) => !v)}
            aria-pressed={showVolume}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
              showVolume
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
            }`}
          >
            Volume
          </button>
          <button
            type="button"
            onClick={() => chartRef.current?.timeScale().fitContent()}
            title="Reset zoom to fit all sessions"
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Fit</span>
          </button>
        </div>
      </div>

      {/* Candlestick Canvas */}
      <div
        ref={containerRef}
        className="w-full rounded-md border border-slate-200 overflow-hidden bg-white"
        style={{ height }}
      />

      {/* Quiet Legend + Attribution */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>Candles: Bhavcopy OHLC ({dataset.candles.length} sessions)</span>
          {showEmas && dataset.ema21.length >= 2 && (
            <span className="text-emerald-700">Green line: EMA21</span>
          )}
          {showEmas && dataset.ema44.length >= 2 && (
            <span className="text-violet-700">Purple dashed: EMA44</span>
          )}
          {showLevels && (
            <>
              {levels.buyZoneHigh !== null && (
                <span className="text-emerald-700">Buy Zone Cap: ₹{levels.buyZoneHigh.toFixed(2)}</span>
              )}
              {levels.maxChaseCap !== null && (
                <span className="text-amber-700">Chase Cap: ₹{levels.maxChaseCap.toFixed(2)}</span>
              )}
              {levels.stopLoss !== null && (
                <span className="text-rose-700">Stop-Loss: ₹{levels.stopLoss.toFixed(2)}</span>
              )}
              {levels.uTurnTarget !== null && levels.uTurnTarget !== undefined && (
                <span className="text-blue-700">U-Turn Target: ₹{levels.uTurnTarget.toFixed(2)}</span>
              )}
            </>
          )}
        </div>
        <a
          href="https://www.tradingview.com/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-[10px] text-slate-400 hover:text-slate-600 transition-colors whitespace-nowrap"
        >
          Lightweight Charts™ by TradingView
        </a>
      </div>
    </div>
  );
};
