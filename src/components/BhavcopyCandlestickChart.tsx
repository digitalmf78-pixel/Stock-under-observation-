import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BaselineSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type AutoscaleInfo,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
} from 'lightweight-charts';
import { Lock, Maximize2, Minimize2, RefreshCw, RotateCcw, Unlock, ZoomIn, ZoomOut } from 'lucide-react';
import {
  buildBhavcopyCandlestickDataset,
  computeCandlestickAutoscaleRange,
  formatVolumeShares,
  normalizeCandlestickLevels,
  type CandlestickPriceLevels,
  type ChartSessionMeta,
  type HistoryBarWithIndicators,
} from '../utils/bhavcopyChartData';

export type { CandlestickPriceLevels } from '../utils/bhavcopyChartData';

interface ChartZoneBandProp {
  low: number;
  high: number;
  basis?: 'NSE_BSE_EPS' | 'TECHNICAL_EOD';
  label?: string;
}

interface BhavcopyCandlestickChartProps {
  symbol: string;
  history: ReadonlyArray<HistoryBarWithIndicators>;
  levels: CandlestickPriceLevels;
  support?: number | null;
  resistance?: number | null;
  supportZone?: ChartZoneBandProp | null;
  resistanceZone?: ChartZoneBandProp | null;
  height?: number;
  onRefreshLiveCandle?: () => void;
  liveCandleRefreshing?: boolean;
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
  support,
  resistance,
  supportZone,
  resistanceZone,
  height = 380,
  onRefreshLiveCandle,
  liveCandleRefreshing = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);

  const [showLevels, setShowLevels] = useState(true);
  const [showEmas, setShowEmas] = useState(true);
  const [showVolume, setShowVolume] = useState(true);
  const [wheelZoomEnabled, setWheelZoomEnabled] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [hoveredMeta, setHoveredMeta] = useState<ChartSessionMeta | null>(null);

  const dataset = useMemo(() => buildBhavcopyCandlestickDataset(history), [history]);
  const normalizedLevels = useMemo(() => normalizeCandlestickLevels(levels), [levels]);
  const activeMeta = hoveredMeta ?? dataset.latestMeta;

  const hasAnyEma =
    dataset.ema20.length >= 2 ||
    dataset.ema21.length >= 2 ||
    dataset.ema44.length >= 2 ||
    dataset.ema50.length >= 2;

  useEffect(() => {
    setHoveredMeta(null);
  }, [symbol, dataset]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || dataset.candles.length < 2) {
      return;
    }

    let disposed = false;
    const initialWidth = Math.max(280, Math.floor(container.clientWidth || 640));
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    const defaultNormalHeight = isMobile ? 390 : 560;
    const defaultExpandedHeight = isMobile ? 520 : 680;
    const initialHeight = Math.max(
      320,
      container.clientHeight > 0
        ? container.clientHeight
        : height && height !== 380
        ? height
        : isExpanded
        ? defaultExpandedHeight
        : defaultNormalHeight
    );

    const chart = createChart(container, {
      width: initialWidth,
      height: initialHeight,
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
        entireTextOnly: true,
        scaleMargins: {
          top: 0.10,
          bottom: showVolume ? 0.28 : 0.10,
        },
      },
      timeScale: {
        borderColor: '#E2E8F0',
        timeVisible: false,
        rightOffset: 6,
        barSpacing: dataset.candles.length <= 45 ? 12 : 8,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true,
      },
    });

    chartRef.current = chart;

    // Render shaded Green Zone band (U-Turn Support Floor)
    if (showLevels && supportZone && supportZone.low > 0 && supportZone.high > 0) {
      const greenZoneSeries = chart.addSeries(BaselineSeries, {
        baseValue: { type: 'price', price: supportZone.low },
        relativeGradient: false,
        topFillColor1: 'rgba(16, 185, 129, 0.16)',
        topFillColor2: 'rgba(16, 185, 129, 0.10)',
        topLineColor: 'rgba(5, 150, 105, 0.45)',
        bottomFillColor1: 'rgba(16, 185, 129, 0.0)',
        bottomFillColor2: 'rgba(16, 185, 129, 0.0)',
        bottomLineColor: 'rgba(5, 150, 105, 0.0)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        autoscaleInfoProvider: () => null,
      });
      greenZoneSeries.setData(
        dataset.candles.map((c) => ({
          time: c.time,
          value: supportZone.high,
        }))
      );
    }

    // Render shaded Red Zone band (Turnaround Top Ceiling)
    if (showLevels && resistanceZone && resistanceZone.low > 0 && resistanceZone.high > 0) {
      const redZoneSeries = chart.addSeries(BaselineSeries, {
        baseValue: { type: 'price', price: resistanceZone.low },
        relativeGradient: false,
        topFillColor1: 'rgba(239, 68, 68, 0.16)',
        topFillColor2: 'rgba(239, 68, 68, 0.10)',
        topLineColor: 'rgba(220, 38, 38, 0.45)',
        bottomFillColor1: 'rgba(239, 68, 68, 0.0)',
        bottomFillColor2: 'rgba(239, 68, 68, 0.0)',
        bottomLineColor: 'rgba(220, 38, 38, 0.0)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        autoscaleInfoProvider: () => null,
      });
      redZoneSeries.setData(
        dataset.candles.map((c) => ({
          time: c.time,
          value: resistanceZone.high,
        }))
      );
    }

    // Render shaded Entry Zone band beneath candlesticks when Entry Low & High form a valid band (Yellow)
    if (
      showLevels &&
      normalizedLevels.hasEntryBand &&
      normalizedLevels.entryLow !== null &&
      normalizedLevels.entryHigh !== null
    ) {
      const isRef = normalizedLevels.isReferenceEntryZone;
      const entryZoneSeries = chart.addSeries(BaselineSeries, {
        baseValue: { type: 'price', price: normalizedLevels.entryLow },
        relativeGradient: false,
        topFillColor1: isRef ? 'rgba(234, 179, 8, 0.14)' : 'rgba(234, 179, 8, 0.24)',
        topFillColor2: isRef ? 'rgba(234, 179, 8, 0.08)' : 'rgba(234, 179, 8, 0.14)',
        topLineColor: isRef ? 'rgba(202, 138, 4, 0.55)' : 'rgba(202, 138, 4, 0.78)',
        bottomFillColor1: 'rgba(234, 179, 8, 0.0)',
        bottomFillColor2: 'rgba(234, 179, 8, 0.0)',
        bottomLineColor: 'rgba(202, 138, 4, 0.0)',
        lineWidth: 1,
        lineStyle: isRef ? LineStyle.Dashed : LineStyle.Dotted,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        autoscaleInfoProvider: () => null,
      });
      entryZoneSeries.setData(
        dataset.candles.map((c) => ({
          time: c.time,
          value: normalizedLevels.entryHigh as number,
        }))
      );
    }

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
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const base = original();
        const expanded = computeCandlestickAutoscaleRange(
          base?.priceRange ?? null,
          dataset.candles,
          normalizedLevels,
          showLevels,
          { supportZone, resistanceZone }
        );
        if (!expanded) return base;
        return {
          priceRange: expanded,
          margins: base?.margins,
        };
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

    if (showEmas && dataset.ema20.length >= 2) {
      const ema20Series = chart.addSeries(LineSeries, {
        color: '#0284C7',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        title: 'EMA20',
      });
      ema20Series.setData(dataset.ema20);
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

    if (showEmas && dataset.ema50.length >= 2) {
      const ema50Series = chart.addSeries(LineSeries, {
        color: '#475569',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        title: 'EMA50',
      });
      ema50Series.setData(dataset.ema50);
    }

    priceLinesRef.current = [];
    if (showLevels) {
      const addLevelLine = (
        price: number | null | undefined,
        color: string,
        title: string,
        lineStyle: LineStyle,
        lineWidth: 1 | 2 | 3 | 4 = 1
      ) => {
        if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
          return;
        }
        const line = candleSeries.createPriceLine({
          price,
          color,
          lineWidth,
          lineStyle,
          axisLabelVisible: true,
          title,
        });
        priceLinesRef.current.push(line);
      };

      addLevelLine(support, '#0F766E', 'S1', LineStyle.Dashed);
      addLevelLine(resistance, '#B45309', 'R1', LineStyle.Dashed);
      if (supportZone && supportZone.low > 0 && supportZone.high > 0) {
        addLevelLine(supportZone.low, '#059669', 'Green Zone Low', LineStyle.Dashed, 1);
        addLevelLine(supportZone.high, '#10B981', 'Green Zone High', LineStyle.Dashed, 2);
      }
      if (resistanceZone && resistanceZone.low > 0 && resistanceZone.high > 0) {
        addLevelLine(resistanceZone.low, '#F87171', 'Red Zone Low', LineStyle.Dashed, 2);
        addLevelLine(resistanceZone.high, '#DC2626', 'Red Zone High', LineStyle.Dotted, 1);
      }
      if (normalizedLevels.hasEntryBand) {
        const isRef = normalizedLevels.isReferenceEntryZone;
        addLevelLine(
          normalizedLevels.entryHigh,
          '#CA8A04',
          isRef ? 'Ref Entry High' : 'Yellow Entry High',
          LineStyle.Dashed,
          1
        );
        addLevelLine(
          normalizedLevels.entryLow,
          '#EAB308',
          isRef ? 'Ref Entry Low' : 'Yellow Entry Low',
          LineStyle.Dotted,
          1
        );
      } else {
        addLevelLine(
          normalizedLevels.entryHigh ?? normalizedLevels.entryLow,
          '#CA8A04',
          normalizedLevels.isReferenceEntryZone ? 'Ref Entry' : 'Yellow Entry',
          LineStyle.Dashed,
          1
        );
      }

      addLevelLine(normalizedLevels.maxChaseCap, '#D97706', 'Max Chase', LineStyle.Dashed, 1);
      addLevelLine(normalizedLevels.stopLoss, '#DC2626', 'SL', LineStyle.Solid, 2);
      addLevelLine(
        normalizedLevels.target1,
        '#2563EB',
        normalizedLevels.target1Label,
        LineStyle.Dashed,
        2
      );
      addLevelLine(
        normalizedLevels.target2,
        '#0D9488',
        normalizedLevels.target2Label,
        LineStyle.Dashed,
        2
      );

      if (
        normalizedLevels.uTurnTarget !== null &&
        (normalizedLevels.target1 === null ||
          Math.abs(normalizedLevels.uTurnTarget - normalizedLevels.target1) >= 0.5)
      ) {
        addLevelLine(normalizedLevels.uTurnTarget, '#4F46E5', 'U-Turn Target', LineStyle.Dotted, 1);
      }
      if (
        normalizedLevels.uTurnStopLoss !== null &&
        (normalizedLevels.stopLoss === null ||
          Math.abs(normalizedLevels.uTurnStopLoss - normalizedLevels.stopLoss) >= 0.5)
      ) {
        addLevelLine(normalizedLevels.uTurnStopLoss, '#BE123C', 'U-Turn Inv', LineStyle.Dotted, 1);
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
      const nextHeight = Math.floor(containerRef.current.clientHeight);
      if (nextWidth > 0) {
        chartRef.current.applyOptions({
          width: Math.max(280, nextWidth),
          ...(nextHeight > 0 ? { height: Math.max(320, nextHeight) } : {}),
        });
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
  }, [dataset, height, isExpanded, showLevels, showEmas, showVolume, normalizedLevels, support, resistance, supportZone, resistanceZone]);

  useEffect(() => {
    if (!containerRef.current || !chartRef.current) return;
    const timer = setTimeout(() => {
      if (!containerRef.current || !chartRef.current) return;
      const nextWidth = Math.floor(containerRef.current.clientWidth);
      const nextHeight = Math.floor(containerRef.current.clientHeight);
      if (nextWidth > 0) {
        chartRef.current.applyOptions({
          width: Math.max(280, nextWidth),
          ...(nextHeight > 0 ? { height: Math.max(320, nextHeight) } : {}),
        });
        chartRef.current.timeScale().fitContent();
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [isExpanded]);

  useEffect(() => {
    if (!chartRef.current) return;
    chartRef.current.applyOptions({
      handleScroll: {
        mouseWheel: wheelZoomEnabled,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: wheelZoomEnabled,
        pinch: wheelZoomEnabled,
      },
    });
  }, [wheelZoomEnabled]);

  const zoomTimeScale = (factor: number) => {
    const ts = chartRef.current?.timeScale();
    if (!ts) return;
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const span = Math.max(8, range.to - range.from);
    const center = (range.from + range.to) / 2;
    const nextSpan = Math.max(10, Math.min(dataset.candles.length + 20, span * factor));
    ts.setVisibleLogicalRange({
      from: center - nextSpan / 2,
      to: center + nextSpan / 2,
    });
  };

  const showLastSessions = (sessions: number) => {
    const ts = chartRef.current?.timeScale();
    if (!ts) return;
    const total = dataset.candles.length;
    if (sessions >= total) {
      ts.fitContent();
      return;
    }
    ts.setVisibleLogicalRange({
      from: Math.max(0, total - sessions),
      to: total + 3,
    });
  };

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
      {dataset.latestMeta?.isLiveProvisional && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-amber-50/90 border border-amber-200 rounded-md text-[11px]">
          <span
            data-testid="live-session-candle-badge"
            className="inline-flex items-center gap-1.5 font-semibold text-amber-900"
          >
            <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" aria-hidden="true" />
            <span>LIVE SESSION CANDLE (Provisional • EOD Delivery Pending)</span>
          </span>
          <span className="text-amber-800 font-mono">
            Intraday OHLC + live EMAs · EOD Bhavcopy cache untouched
          </span>
        </div>
      )}

      {/* Crosshair Readout + Overlay Controls */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 px-3 py-2 bg-slate-50 border border-slate-200/80 rounded-md">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-slate-700">
          {activeMeta && (
            <>
              <span className="font-semibold text-slate-900">{activeMeta.time}</span>
              {activeMeta.isLiveProvisional && (
                <span
                  data-testid="live-provisional-crosshair-tag"
                  className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-sans text-[10px] font-semibold"
                >
                  Provisional
                </span>
              )}
              <span>O {activeMeta.open.toFixed(2)}</span>
              <span>H {activeMeta.high.toFixed(2)}</span>
              <span>L {activeMeta.low.toFixed(2)}</span>
              <span
                className={`font-semibold inline-flex items-center gap-1 ${
                  activeMeta.close >= activeMeta.open ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                <span>C {activeMeta.close.toFixed(2)}</span>
                {typeof activeMeta.changePct === 'number' && Number.isFinite(activeMeta.changePct) && (
                  <span className={`text-[11px] px-1 py-0.2 rounded font-mono font-bold ${
                    activeMeta.changePct >= 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                  }`}>
                    {activeMeta.changePct >= 0 ? '+' : ''}{activeMeta.changePct.toFixed(2)}%
                  </span>
                )}
              </span>
              {typeof activeMeta.volume === 'number' && Number.isFinite(activeMeta.volume) && activeMeta.volume >= 0 && (
                <span title={activeMeta.volume.toLocaleString('en-IN') + ' shares'}>Vol {formatVolumeShares(activeMeta.volume)}</span>
              )}
              <span>RVOL {activeMeta.rvol == null ? '—' : activeMeta.rvol.toFixed(2) + 'x'}</span>
              <span>RSI14 {activeMeta.rsi14?.toFixed(2) ?? '—'}</span>
              {activeMeta.isLiveProvisional ? (
                <span className="text-amber-700 font-medium">Deliv %: Live Pending</span>
              ) : (
                typeof activeMeta.delivPer === 'number' &&
                Number.isFinite(activeMeta.delivPer) &&
                activeMeta.delivPer >= 0 &&
                activeMeta.delivPer <= 100 && (
                  <span className="text-blue-700">Deliv {activeMeta.delivPer.toFixed(2)}%</span>
                )
              )}
              {typeof activeMeta.turnoverLacs === 'number' && Number.isFinite(activeMeta.turnoverLacs) && activeMeta.turnoverLacs >= 0 && (
                <span>Turn ₹{(activeMeta.turnoverLacs / 100).toFixed(2)}Cr</span>
              )}
              {typeof activeMeta.ema20 === 'number' && Number.isFinite(activeMeta.ema20) && activeMeta.ema20 > 0 && (
                <span className="text-sky-700">E20 {activeMeta.ema20.toFixed(2)}</span>
              )}
              {typeof activeMeta.ema21 === 'number' && Number.isFinite(activeMeta.ema21) && activeMeta.ema21 > 0 && (
                <span className="text-emerald-700">E21 {activeMeta.ema21.toFixed(2)}</span>
              )}
              {typeof activeMeta.ema44 === 'number' && Number.isFinite(activeMeta.ema44) && activeMeta.ema44 > 0 && (
                <span className="text-violet-700">E44 {activeMeta.ema44.toFixed(2)}</span>
              )}
              {typeof activeMeta.ema50 === 'number' && Number.isFinite(activeMeta.ema50) && activeMeta.ema50 > 0 && (
                <span className="text-slate-600">E50 {activeMeta.ema50.toFixed(2)}</span>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {!normalizedLevels.isMapped ? (
            <span
              data-testid="unmapped-trade-levels-badge"
              className="px-2.5 py-1 text-[11px] font-medium rounded border border-amber-200 bg-amber-50 text-amber-800 whitespace-nowrap shrink-0"
            >
              Trade Levels: Not Mapped / Unconfirmed
            </span>
          ) : normalizedLevels.isReferenceEntryZone ? (
            <span
              data-testid="reference-entry-zone-badge"
              className="px-2.5 py-1 text-[11px] font-medium rounded border border-amber-200 bg-amber-50 text-amber-800 whitespace-nowrap shrink-0"
            >
              Setup: AVOID · Ref EMA21 Zone Only
            </span>
          ) : null}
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
            Entry / SL / Targets
          </button>
          <button
            type="button"
            onClick={() => setShowEmas((v) => !v)}
            aria-pressed={showEmas}
            disabled={!hasAnyEma}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 ${
              showEmas && hasAnyEma
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
            }`}
          >
            EMAs 20/21/44/50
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
          <div className="inline-flex items-center rounded border border-slate-200 bg-white overflow-hidden shrink-0">
            <button
              type="button"
              onClick={() => showLastSessions(22)}
              title="Show last 1 month (~22 sessions)"
              className="px-2 py-1 text-[11px] font-mono font-medium text-slate-700 hover:bg-slate-100 border-r border-slate-200 transition-colors"
            >
              1M
            </button>
            <button
              type="button"
              onClick={() => showLastSessions(65)}
              title="Show last 3 months (~65 sessions)"
              className="px-2 py-1 text-[11px] font-mono font-medium text-slate-700 hover:bg-slate-100 border-r border-slate-200 transition-colors"
            >
              3M
            </button>
            <button
              type="button"
              onClick={() => showLastSessions(130)}
              title="Show last 6 months (~130 sessions)"
              className="px-2 py-1 text-[11px] font-mono font-medium text-slate-700 hover:bg-slate-100 border-r border-slate-200 transition-colors"
            >
              6M
            </button>
            <button
              type="button"
              onClick={() => chartRef.current?.timeScale().fitContent()}
              title="Reset zoom to fit all sessions"
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 border-r border-slate-200 transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Fit</span>
            </button>
            <button
              type="button"
              onClick={() => zoomTimeScale(0.75)}
              title="Zoom in chart"
              aria-label="Zoom in chart"
              className="p-1.5 text-slate-700 hover:bg-slate-100 border-r border-slate-200 transition-colors"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => zoomTimeScale(1.35)}
              title="Zoom out chart"
              aria-label="Zoom out chart"
              className="p-1.5 text-slate-700 hover:bg-slate-100 transition-colors"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setWheelZoomEnabled((v) => !v)}
            aria-pressed={wheelZoomEnabled}
            title={
              wheelZoomEnabled
                ? 'Wheel zoom active over chart (click to unlock page scrolling)'
                : 'Page scroll unlocked over chart (click to zoom chart with mouse wheel)'
            }
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
              wheelZoomEnabled
                ? 'bg-blue-700 text-white border-blue-700'
                : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
            }`}
          >
            {wheelZoomEnabled ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
            <span>{wheelZoomEnabled ? 'Wheel Zoom: On' : 'Wheel Zoom: Off'}</span>
          </button>
          <button
            type="button"
            onClick={() => setIsExpanded((v) => !v)}
            aria-pressed={isExpanded}
            title={
              isExpanded
                ? 'Restore normal chart height'
                : 'Expand full-height chart (zero scroll clipping · candles, EMAs, volume & date axis)'
            }
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
              isExpanded
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs font-semibold'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {isExpanded ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
            <span>{isExpanded ? 'Full Height: Active' : 'Expand Height'}</span>
          </button>
          {onRefreshLiveCandle && (
            <button
              type="button"
              onClick={onRefreshLiveCandle}
              disabled={liveCandleRefreshing}
              title="Refresh today's live provisional candle from free quote feed"
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${liveCandleRefreshing ? 'animate-spin' : ''}`} />
              <span>{liveCandleRefreshing ? 'Refreshing...' : 'Refresh Live Candle'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Candlestick Canvas */}
      <div
        ref={containerRef}
        className={`w-full min-w-0 rounded-md border border-slate-200 overflow-hidden bg-white transition-[height] duration-200 ${
          isExpanded
            ? 'h-[520px] md:h-[680px]'
            : height && height !== 380
            ? ''
            : 'h-[390px] md:h-[560px]'
        } ${wheelZoomEnabled ? 'touch-none' : 'touch-pan-y'}`}
        style={!isExpanded && height && height !== 380 ? { height } : undefined}
      />

      {/* Mapped Levels & Legend Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
          <span className="font-sans">Candles: Daily OHLC ({dataset.candles.length} sessions)</span>
          {showEmas && dataset.ema20.length >= 2 && (
            <span className="text-sky-700">EMA20</span>
          )}
          {showEmas && dataset.ema21.length >= 2 && (
            <span className="text-emerald-700">EMA21</span>
          )}
          {showEmas && dataset.ema44.length >= 2 && (
            <span className="text-violet-700">EMA44</span>
          )}
          {showEmas && dataset.ema50.length >= 2 && (
            <span className="text-slate-600">EMA50</span>
          )}
          {showLevels && typeof support === 'number' && Number.isFinite(support) && support > 0 && (
            <span className="text-teal-700">EOD S1 ₹{support.toFixed(2)}</span>
          )}
          {showLevels && typeof resistance === 'number' && Number.isFinite(resistance) && resistance > 0 && (
            <span className="text-amber-700">EOD R1 ₹{resistance.toFixed(2)}</span>
          )}
          {supportZone && supportZone.low > 0 && supportZone.high > 0 && (
            <span className="text-emerald-800 bg-emerald-50 border border-emerald-200/80 px-1.5 py-0.5 rounded font-semibold">
              🟢 Green Zone: ₹{supportZone.low.toFixed(0)}–₹{supportZone.high.toFixed(0)}
              {supportZone.basis && (
                <span className="ml-1 font-normal text-[10px] text-emerald-700">
                  ({supportZone.basis === 'NSE_BSE_EPS' ? 'NSE/BSE EPS' : 'Tech EOD'})
                </span>
              )}
            </span>
          )}
          {resistanceZone && resistanceZone.low > 0 && resistanceZone.high > 0 && (
            <span className="text-rose-800 bg-rose-50 border border-rose-200/80 px-1.5 py-0.5 rounded font-semibold">
              🔴 Red Zone: ₹{resistanceZone.low.toFixed(0)}–₹{resistanceZone.high.toFixed(0)}
              {resistanceZone.basis && (
                <span className="ml-1 font-normal text-[10px] text-rose-700">
                  ({resistanceZone.basis === 'NSE_BSE_EPS' ? 'NSE/BSE EPS' : 'Tech EOD'})
                </span>
              )}
            </span>
          )}
          {showLevels && normalizedLevels.isMapped && (
            <>
              {(normalizedLevels.entryLow !== null || normalizedLevels.entryHigh !== null) && (
                <span className="text-amber-900 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded font-semibold">
                  🟡 Yellow Entry Zone:{' '}
                  {normalizedLevels.hasEntryBand
                    ? `₹${normalizedLevels.entryLow!.toFixed(2)}–₹${normalizedLevels.entryHigh!.toFixed(2)}`
                    : `₹${(normalizedLevels.entryHigh ?? normalizedLevels.entryLow)!.toFixed(2)}`}
                  {normalizedLevels.isReferenceEntryZone && (
                    <span className="ml-1 font-normal text-[10px] text-amber-700">(Ref · Avoid)</span>
                  )}
                </span>
              )}
              {normalizedLevels.sourceLabel && (
                <span className="font-sans font-semibold text-slate-700">
                  [{normalizedLevels.sourceLabel}]
                </span>
              )}
              {normalizedLevels.stopLoss !== null && (
                <span className="text-rose-700 font-semibold">
                  SL: ₹{normalizedLevels.stopLoss.toFixed(2)}
                </span>
              )}
              {normalizedLevels.target1 !== null && (
                <span className="text-blue-700 font-semibold">
                  {normalizedLevels.target1Label}: ₹{normalizedLevels.target1.toFixed(2)}
                </span>
              )}
              {normalizedLevels.target2 !== null && (
                <span className="text-teal-700 font-semibold">
                  {normalizedLevels.target2Label}: ₹{normalizedLevels.target2.toFixed(2)}
                </span>
              )}
              {normalizedLevels.maxChaseCap !== null && (
                <span className="text-amber-700">
                  Chase Cap: ₹{normalizedLevels.maxChaseCap.toFixed(2)}
                </span>
              )}
              {normalizedLevels.uTurnTarget !== null && (
                <span className="text-indigo-700 font-semibold">
                  U-Turn Target: ₹{normalizedLevels.uTurnTarget.toFixed(2)}
                </span>
              )}
              {normalizedLevels.uTurnStopLoss !== null && (
                <span className="text-rose-800 font-semibold">
                  U-Turn Inv: ₹{normalizedLevels.uTurnStopLoss.toFixed(2)}
                </span>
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
