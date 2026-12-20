"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { IChartApi, IPriceLine, ISeriesApi, ISeriesMarkersPluginApi, LineStyle, LogicalRange, Time, UTCTimestamp } from "lightweight-charts";
import { clock, dollarWindow, growToInclude, priceWindow, seriesNeedsReset } from "@/lib/practice-path";

export type ChartCandle = { t: number; o: number; h: number; l: number; c: number };
export type ChartMark = { time: number; side: "buy" | "sell"; text?: string; id?: string; tip?: string };
/** One fill, drawn as a short bar across its candle at the fill price. */
export type FillTick = { time: number; price: number; side: "buy" | "sell" };
const NO_TICKS: FillTick[] = [];
/**
 * One trade, drawn whether or not the Trades button is on: a dashed line at the entry price from the entry candle to
 * the exit candle (or the right edge while it is open), the label ("#1 short") above its start, and where it ended
 * ("#1 stop") at the exit price. `to` is null while the trade is open.
 */
export type TradeSpan = { from: number; to: number | null; price: number; label: string; exitPrice?: number; exitLabel?: string; short: boolean };
const NO_SPANS: TradeSpan[] = [];
const TRADE_COLORS = { buy: "#3d8bd9", sell: "#e3a33a" };

/** Draws each fill as a short horizontal bar across its candle at the exact fill price. */
class FillTicks {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private request: (() => void) | null = null;
  ticks: FillTick[] = [];
  spans: TradeSpan[] = [];
  setSpans(spans: TradeSpan[]) {
    this.spans = spans;
    this.request?.();
  }
  attached(param: { chart: unknown; series: unknown; requestUpdate: () => void }) {
    this.chart = param.chart as IChartApi;
    this.series = param.series as ISeriesApi<"Candlestick">;
    this.request = param.requestUpdate;
  }
  detached() {
    this.chart = null;
    this.series = null;
    this.request = null;
  }
  set(ticks: FillTick[]) {
    this.ticks = ticks;
    this.request?.();
  }
  updateAllViews() {}
  paneViews() {
    return [
      {
        zOrder: () => "top" as const,
        renderer: () => ({
          draw: (target: { useBitmapCoordinateSpace: (fn: (scope: { context: CanvasRenderingContext2D; horizontalPixelRatio: number; verticalPixelRatio: number }) => void) => void }) => {
            target.useBitmapCoordinateSpace((scope) => {
              const chart = this.chart;
              const series = this.series;
              if (!chart || !series) return;
              const ctx = scope.context;
              const half = Math.max(4, chart.timeScale().options().barSpacing * 0.5);
              const thick = Math.max(2, Math.round(2 * scope.verticalPixelRatio));
              const ratioX = scope.horizontalPixelRatio;
              const ratioY = scope.verticalPixelRatio;
              const width = chart.timeScale().width();
              const css = getComputedStyle(document.documentElement);
              const ink = css.getPropertyValue("--ink").trim() || "#e8e4d8";
              ctx.font = `${Math.round(12 * ratioY)}px system-ui, sans-serif`;
              ctx.textBaseline = "bottom";
              for (const span of this.spans) {
                const x1 = chart.timeScale().timeToCoordinate(span.from as UTCTimestamp);
                const y1 = series.priceToCoordinate(span.price);
                if (y1 === null) continue;
                const x2 = span.to === null ? width : chart.timeScale().timeToCoordinate(span.to as UTCTimestamp);
                const left = x1 === null ? 0 : x1;
                const right = x2 === null ? width : x2;
                if (right < 0 || left > width) continue;
                const color = span.short ? TRADE_COLORS.sell : TRADE_COLORS.buy;
                ctx.save();
                ctx.strokeStyle = color;
                ctx.lineWidth = Math.max(1, Math.round(1.5 * ratioY));
                ctx.setLineDash([6 * ratioX, 4 * ratioX]);
                ctx.beginPath();
                ctx.moveTo(left * ratioX, y1 * ratioY);
                ctx.lineTo(right * ratioX, y1 * ratioY);
                ctx.stroke();
                ctx.setLineDash([]);
                const tag = (text: string, x: number, y: number) => {
                  const w = ctx.measureText(text).width;
                  const px = Math.max(2, Math.min(x * ratioX, width * ratioX - w - 4));
                  ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
                  ctx.fillRect(px - 2, y * ratioY - 15 * ratioY, w + 4, 16 * ratioY);
                  ctx.fillStyle = color;
                  ctx.fillText(text, px, y * ratioY);
                };
                if (x1 !== null) tag(span.label, x1 + 2, y1 - 2);
                if (span.to !== null && span.exitLabel && x2 !== null) {
                  const y2 = span.exitPrice !== undefined ? series.priceToCoordinate(span.exitPrice) : y1;
                  if (y2 !== null) {
                    ctx.fillStyle = ink;
                    ctx.beginPath();
                    ctx.arc(x2 * ratioX, y2 * ratioY, 3.5 * ratioX, 0, Math.PI * 2);
                    ctx.fill();
                    tag(span.exitLabel, x2 + 6, y2 - 4);
                  }
                }
                ctx.restore();
              }
              for (const tick of this.ticks) {
                const x = chart.timeScale().timeToCoordinate(tick.time as UTCTimestamp);
                const y = series.priceToCoordinate(tick.price);
                if (x === null || y === null) continue;
                const barLeft = Math.round((x - half) * scope.horizontalPixelRatio);
                const barWidth = Math.round(2 * half * scope.horizontalPixelRatio);
                const top = Math.round(y * scope.verticalPixelRatio - thick / 2);
                // A dark edge keeps the bar readable on top of either candle color.
                ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
                ctx.fillRect(barLeft - 1, top - 1, barWidth + 2, thick + 2);
                ctx.fillStyle = TRADE_COLORS[tick.side];
                ctx.fillRect(barLeft, top, barWidth, thick);
              }
            });
          },
        }),
      },
    ];
  }
}
export type CostLine = { kind: "tqqq" | "sqqq"; price: number; /** Drawn on the line, like "#1 short". */ title?: string };
const NO_COST_LINES: CostLine[] = [];
/** A fixed level drawn across the chart with a tag on the price axis, like the prior close or pre-market high. */
export type LevelLine = { price: number; title: string; tone: "prior" | "pre" };
const NO_LEVELS: LevelLine[] = [];
/** VWAP at each candle's time, or null to hide it. */
export type VwapPoint = { time: number; value: number };
export type PracticeChartHandle = {
  zoom: (factor: number) => void;
  auto: () => void;
};

function toBar(bar: ChartCandle) {
  return { time: bar.t as UTCTimestamp, open: bar.o, high: bar.h, low: bar.l, close: bar.c };
}

type Bar = ReturnType<typeof toBar>;
type Follow = { bar: Bar; x: number; v: number; high: number; low: number; last: number; frame: number };
const follows = new WeakMap<object, Follow>();
// The price axis each chart is holding still (see autoscaleInfoProvider).
const axes = new WeakMap<object, { from: number; to: number }>();
// How far each chart's price axis is stretched (1 = 1.5% of the price, top to bottom), set by dragging the axis.
const Y_SCALE_KEY = "snc-practice-yscale:v1";
const yScales = new WeakMap<object, number>();
function yScaleOf(host: HTMLElement | null): number {
  if (!host) return 1;
  const known = yScales.get(host);
  if (known) return known;
  let saved = 1;
  try {
    saved = Number(localStorage.getItem(Y_SCALE_KEY)) || 1;
  } catch {
    /* Private mode can refuse storage. */
  }
  const value = Math.max(0.25, Math.min(8, saved));
  yScales.set(host, value);
  return value;
}
function setYScale(host: HTMLElement, value: number) {
  yScales.set(host, value);
  try {
    localStorage.setItem(Y_SCALE_KEY, String(Math.round(value * 1000) / 1000));
  } catch {
    /* Private mode can refuse storage. */
  }
}
// How quickly the drawn candle follows the game's price: a critically damped spring, about a sixth of a second behind, so it is always in motion.
const FOLLOW_RATE = 13;

/** Stops the forming candle's follow (when the whole series is redrawn). */
function stopTween(series: ISeriesApi<"Candlestick">) {
  const follow = follows.get(series);
  if (follow?.frame) window.cancelAnimationFrame(follow.frame);
  follows.delete(series);
}

/**
 * Draws the forming candle smoothly following the game's price at the screen's frame rate, like a light spring, so
 * it never hops or changes speed abruptly between the game's updates. The wick grows smoothly to the real high and
 * low, and the candle lands exactly on the game's price when it settles or the next candle starts.
 */
function glideTo(series: ISeriesApi<"Candlestick">, bar: Bar) {
  const now = performance.now();
  const prior = follows.get(series);
  if (!prior || prior.bar.time !== bar.time) {
    if (prior?.frame) window.cancelAnimationFrame(prior.frame);
    if (prior && prior.bar.time < bar.time) series.update(prior.bar);
    series.update(bar);
    follows.set(series, { bar, x: bar.close, v: 0, high: bar.high, low: bar.low, last: now, frame: 0 });
    return;
  }
  prior.bar = bar;
  if (prior.frame) return;
  prior.last = now;
  const follow = prior;
  const step = () => {
    const time = performance.now();
    const dt = Math.min(0.05, (time - follow.last) / 1000);
    follow.last = time;
    const target = follow.bar;
    const w = FOLLOW_RATE;
    follow.v += (w * w * (target.close - follow.x) - 2 * w * follow.v) * dt;
    follow.x += follow.v * dt;
    const catchUp = Math.min(1, dt * w);
    follow.high = Math.max(follow.x, follow.high + (target.high - follow.high) * catchUp);
    follow.low = Math.min(follow.x, follow.low + (target.low - follow.low) * catchUp);
    const settled = Math.abs(target.close - follow.x) < 1e-4 && Math.abs(follow.v) < 1e-3 && Math.abs(target.high - follow.high) < 1e-4 && Math.abs(target.low - follow.low) < 1e-4;
    if (settled) {
      follow.x = target.close;
      follow.v = 0;
      follow.high = target.high;
      follow.low = target.low;
    }
    try {
      series.update(settled ? target : { ...target, close: follow.x, high: Math.max(follow.high, follow.x), low: Math.min(follow.low, follow.x) });
    } catch {
      follows.delete(series);
      return;
    }
    follow.frame = settled ? 0 : window.requestAnimationFrame(step);
  };
  follow.frame = window.requestAnimationFrame(step);
}

function applyMarkers(
  marks: ISeriesMarkersPluginApi<Time> | null,
  markerData: { time: UTCTimestamp; position: "belowBar" | "aboveBar"; shape: "arrowUp" | "arrowDown"; color: string; text: string; size?: number; id?: string }[],
  markerSig: { current: string },
  sig: string,
) {
  if (!marks || markerSig.current === sig) return;
  try {
    marks.setMarkers(markerData);
    markerSig.current = sig;
  } catch {
    try {
      marks.setMarkers([]);
    } catch {
      /* The candle series is still updated when a marker is rejected. */
    }
    markerSig.current = "";
  }
}

function publish(chart: IChartApi, candles: ChartCandle[], host: HTMLElement | null, manual: boolean) {
  if (!host) return;
  const price = chart.priceScale("right").getVisibleRange();
  const time = chart.timeScale().getVisibleLogicalRange();
  if (price) {
    host.dataset.priceFrom = String(price.from);
    host.dataset.priceTo = String(price.to);
  }
  // Read the scale after the chart has redrawn, so autoscale changes are included.
  window.requestAnimationFrame(() => {
    try {
      const range = chart.priceScale("right").getVisibleRange();
      const height = chart.paneSize().height;
      const span = range ? Math.abs(range.to - range.from) : 0;
      if (height > 0 && span > 0) host.dispatchEvent(new CustomEvent("pr-scale", { detail: height / span }));
    } catch {
      /* The chart was removed before the frame ran. */
    }
  });
  if (time) {
    host.dataset.timeFrom = String(time.from);
    host.dataset.timeTo = String(time.to);
  }
  host.dataset.barCount = String(candles.length);
  host.dataset.last = candles.length ? String(candles[candles.length - 1].c) : "";
  host.dataset.manual = manual ? "1" : "0";
}

/** With a hand-set price range, widen it just enough (plus a little room) when the live candle pokes out. */
function keepLiveCandleInView(chart: IChartApi, candles: ChartCandle[]) {
  const scale = chart.priceScale("right");
  if (!candles.length || scale.options().autoScale) return;
  const range = scale.getVisibleRange();
  if (!range) return;
  const next = growToInclude(range, candles[candles.length - 1]);
  if (next) scale.setVisibleRange(next);
}

function holdApply(applying: { current: boolean }, run: () => void) {
  applying.current = true;
  run();
  window.setTimeout(() => {
    applying.current = false;
  }, 120);
}

/**
 * The default view: the last 15 candles, or with `fromStart` every candle since 9:30 (for a day started later, so
 * the morning stays in view; candles shrink to as thin as 2px before any scroll off the left).
 */
function fitNow(chart: IChartApi, candles: ChartCandle[], host: HTMLElement | null, applying: { current: boolean }, fromStart = false) {
  const scale = chart.priceScale("right");
  const recent = fromStart ? candles : candles.slice(-20);
  const window = recent.length
    ? dollarWindow(Math.min(...recent.map((bar) => bar.l)), Math.max(...recent.map((bar) => bar.h)), recent[recent.length - 1].c, yScaleOf(host))
    : null;
  holdApply(applying, () => {
    chart.timeScale().applyOptions({ barSpacing: 16, rightOffset: 5, minBarSpacing: fromStart ? 2 : 8 });
    if (window) {
      scale.setVisibleRange({ from: window.from, to: window.to });
      scale.setAutoScale(true);
    }
    const last = Math.max(candles.length - 1, 0);
    chart.timeScale().setVisibleLogicalRange({ from: fromStart ? -1 : last - 14, to: last + 5 });
  });
  publish(chart, candles, host, false);
}

export const PracticeChart = forwardRef<PracticeChartHandle, {
  candles: ChartCandle[];
  markers: ChartMark[];
  theme: string;
  priorClose: number | null;
  /** Average entry of each open position, drawn as a dashed line with no right-axis tag. */
  costLines?: CostLine[];
  /** Prior-day and pre-market levels. */
  levels?: LevelLine[];
  /** VWAP line, one point per candle; null hides it. */
  vwap?: VwapPoint[] | null;
  /** Each fill as a bar across its candle at the fill price. */
  ticks?: FillTick[];
  /** Each trade as a dashed line from entry to exit with its label, always shown. */
  spans?: TradeSpan[];
  seriesId: string;
  /** Pixels per dollar on the price axis, reported whenever the view changes. */
  onScale?: (pxPerDollar: number) => void;
  /** A click on the chart (not on a trade mark): the price there and its height in the chart, for chart orders. */
  onPriceClick?: (price: number, y: number) => void;
  /** The working chart order, drawn as a labeled line. */
  orderLine?: { price: number; label: string; side: "buy" | "sell" } | null;
  /** Cancel the working chart order (the ✕ on its tag). */
  onCancelOrder?: () => void;
  /** Ruler on: dragging on the chart measures the price change in $ and %. (Shift+drag measures any time.) */
  ruler?: boolean;
  /** Fit the view to every candle since 9:30 instead of the last 15 (a day started later than 9:30). */
  fromStart?: boolean;
}>(function PracticeChart({ candles, markers, theme, priorClose, costLines = NO_COST_LINES, levels = NO_LEVELS, vwap = null, ticks = NO_TICKS, spans = NO_SPANS, seriesId, onScale, onPriceClick, orderLine = null, onCancelOrder, ruler = false, fromStart = false }, ref) {
  const rulerRef = useRef(ruler);
  rulerRef.current = ruler;
  const cancelRef = useRef(onCancelOrder);
  cancelRef.current = onCancelOrder;
  const clickRef = useRef(onPriceClick);
  clickRef.current = onPriceClick;
  const orderRef = useRef<{ line: IPriceLine | null; sig: string; series: ISeriesApi<"Candlestick"> | null }>({ line: null, sig: "", series: null });
  const ticksRef = useRef<FillTicks | null>(null);
  const spansRef = useRef<TradeSpan[]>(spans);
  spansRef.current = spans;
  const tipRef = useRef<HTMLDivElement | null>(null);
  const vwapRef = useRef<ISeriesApi<"Line"> | null>(null);
  const levelRef = useRef<{ lines: IPriceLine[]; sig: string; series: ISeriesApi<"Candlestick"> | null }>({ lines: [], sig: "", series: null });
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const marksRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const lineRef = useRef<IPriceLine | null>(null);
  const costRef = useRef<{ lines: IPriceLine[]; sig: string; series: ISeriesApi<"Candlestick"> | null }>({ lines: [], sig: "", series: null });
  const barsRef = useRef<ChartCandle[] | null>(null);
  const seriesIdRef = useRef<string | null>(null);
  const markerSig = useRef("");
  const manual = useRef(false);
  const applying = useRef(false);
  const latest = useRef({ candles, markers, priorClose, seriesId, fromStart });
  latest.current = { candles, markers, priorClose, seriesId, fromStart };

  useImperativeHandle(ref, () => ({
    zoom(factor: number) {
      const chart = chartRef.current;
      if (!chart) return;
      const range = chart.timeScale().getVisibleLogicalRange();
      if (!range) return;
      manual.current = true;
      const center = (range.from + range.to) / 2;
      const half = Math.max(2, ((range.to - range.from) / 2) * factor);
      applying.current = true;
      chart.timeScale().setVisibleLogicalRange({ from: center - half, to: center + half });
      applying.current = false;
      publish(chart, latest.current.candles, host.current, true);
    },
    auto() {
      const chart = chartRef.current;
      if (!chart) return;
      manual.current = false;
      // Auto also undoes a stretched or squeezed price axis.
      if (host.current) {
        setYScale(host.current, 1);
        axes.delete(host.current);
      }
      fitNow(chart, latest.current.candles, host.current, applying, latest.current.fromStart);
      window.setTimeout(() => {
        manual.current = false;
        if (chartRef.current) publish(chartRef.current, latest.current.candles, host.current, false);
      }, 160);
    },
  }));

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let dead = false;
    let chart: IChartApi | null = null;
    void import("lightweight-charts").then(({ CandlestickSeries, ColorType, createChart, createSeriesMarkers, LineSeries }) => {
      if (dead || !host.current) return;
      const style = getComputedStyle(document.documentElement);
      const pick = (name: string) => style.getPropertyValue(name).trim();
      chart = createChart(host.current, {
        autoSize: true,
        layout: {
          background: { type: ColorType.Solid, color: "transparent" },
          textColor: pick("--ink-soft"),
          fontFamily: "var(--font-sans), sans-serif",
          attributionLogo: false,
        },
        grid: { vertLines: { color: pick("--line") }, horzLines: { color: pick("--line") } },
        rightPriceScale: { borderColor: pick("--line"), scaleMargins: { top: 0.02, bottom: 0.02 } },
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
        handleScale: {
          mouseWheel: true,
          pinch: true,
          // The price axis is dragged by our own handler below, which works with a finger too and survives play.
          axisPressedMouseMove: { time: true, price: false },
          axisDoubleClickReset: { time: true, price: false },
        },
        timeScale: {
          borderColor: pick("--line"),
          timeVisible: true,
          secondsVisible: false,
          barSpacing: 16,
          minBarSpacing: 8,
          rightOffset: 5,
          shiftVisibleRangeOnNewBar: true,
          tickMarkFormatter: (time: Time) => clock(typeof time === "number" ? time : 0),
        },
        localization: { timeFormatter: (time: Time) => clock(typeof time === "number" ? time : 0) },
      });
      const gesture = { current: false };
      const arm = () => {
        gesture.current = true;
      };
      const disarm = () => {
        window.setTimeout(() => {
          gesture.current = false;
        }, 250);
      };
      host.current.addEventListener("pointerdown", arm);
      // Drag the price axis (mouse or finger) up to stretch it, down to squeeze it; double-tap it to reset.
      const hostEl = host.current;
      let lastTap = 0;
      const rescale = (value: number) => {
        setYScale(hostEl, value);
        axes.delete(hostEl);
        const scale = chart?.priceScale("right");
        scale?.setAutoScale(false);
        scale?.setAutoScale(true);
      };
      hostEl.addEventListener(
        "pointerdown",
        (event) => {
          if (!chart) return;
          const rect = hostEl.getBoundingClientRect();
          const axisWidth = chart.priceScale("right").width();
          if (event.clientX < rect.right - axisWidth - 2 || event.clientY > rect.bottom - 30) return;
          event.preventDefault();
          event.stopPropagation();
          const now = Date.now();
          if (now - lastTap < 320) {
            lastTap = 0;
            rescale(1);
            return;
          }
          lastTap = now;
          const startY = event.clientY;
          const startScale = yScaleOf(hostEl);
          const move = (next: PointerEvent) => {
            next.preventDefault();
            rescale(Math.max(0.25, Math.min(8, startScale * Math.exp((next.clientY - startY) / 160))));
          };
          const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", up);
          };
          window.addEventListener("pointermove", move, { passive: false });
          window.addEventListener("pointerup", up);
          window.addEventListener("pointercancel", up);
        },
        { capture: true },
      );
      host.current.addEventListener("pointerup", disarm);
      host.current.addEventListener("wheel", arm, { passive: true });
      const onRange = () => {
        // Scrolling or zooming time keeps the user's time window, but the price axis keeps fitting the candles.
        if (gesture.current && !applying.current) manual.current = true;
        if (chart) publish(chart, latest.current.candles, host.current, manual.current);
      };
      chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
      const series = chart.addSeries(CandlestickSeries, {
        upColor: pick("--up"),
        downColor: pick("--down"),
        wickUpColor: pick("--up"),
        wickDownColor: pick("--down"),
        borderVisible: false,
        // Always a $1 range, top to bottom, around the candles in view.
        autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number } | null } | null) => {
          const data = latest.current.candles;
          if (!data.length) return null;
          const seen = base()?.priceRange;
          const last = data[data.length - 1].c;
          const bar = data[data.length - 1];
          // Hold the axis still while the forming candle stays comfortably inside it, so the chart doesn't shift
          // every time the candle makes a new high or low; move it only when the price nears the top or bottom.
          // A day started after 9:30 shows every candle since the open: widen the axis to fit them all.
          if (latest.current.fromStart && seen) {
            const usual = dollarWindow(seen.minValue, seen.maxValue, last, yScaleOf(host.current));
            if (seen.maxValue - seen.minValue > (usual.to - usual.from) * 0.9) {
              const pad = (seen.maxValue - seen.minValue) * 0.06;
              const wide = { from: seen.minValue - pad, to: seen.maxValue + pad };
              if (host.current) axes.set(host.current, wide);
              return { priceRange: { minValue: wide.from, maxValue: wide.to } };
            }
          }
          const held = host.current ? axes.get(host.current) : undefined;
          if (held) {
            const room = (held.to - held.from) * 0.06;
            const coversView = !seen || (seen.minValue >= held.from && seen.maxValue <= held.to) || seen.maxValue - seen.minValue > held.to - held.from;
            if (coversView && bar.h <= held.to - room && bar.l >= held.from + room) return { priceRange: { minValue: held.from, maxValue: held.to } };
          }
          const window = dollarWindow(seen?.minValue ?? last, seen?.maxValue ?? last, last, yScaleOf(host.current));
          if (host.current) axes.set(host.current, window);
          return { priceRange: { minValue: window.from, maxValue: window.to } };
        },
      });
      // VWAP: drawn behind nothing in particular and kept out of the price range, which stays at $1.
      vwapRef.current = chart.addSeries(LineSeries, {
        color: "#d0609a",
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        autoscaleInfoProvider: () => null,
      });
      const fillTicks = new FillTicks();
      series.attachPrimitive(fillTicks as never);
      ticksRef.current = fillTicks;
      fillTicks.setSpans(spansRef.current);
      // Hovering a numbered trade mark shows just that trade's gain or loss.
      const tip = document.createElement("div");
      tip.className = "pr-tradetip";
      tip.hidden = true;
      host.current.appendChild(tip);
      tipRef.current = tip;
      chart.subscribeClick((param) => {
        if (!param.point) return;
        // A click on a numbered trade mark shows its result instead; anything else (price lines included) places an order.
        const hovered = param.hoveredObjectId;
        if (typeof hovered === "string" && latest.current.markers.some((mark) => mark.id === hovered)) return;
        const price = series.coordinateToPrice(param.point.y);
        if (price !== null && Number.isFinite(price)) clickRef.current?.(price, param.point.y);
      });
      // Robinhood Legend's "+": it rides up and down next to the price axis at the mouse's price, and clicking it
      // opens the order bar at that price. It hides when the mouse leaves the chart (not when it moves onto the +).
      const plus = document.createElement("button");
      plus.type = "button";
      plus.className = "pr-plus";
      plus.textContent = "+";
      plus.hidden = true;
      plus.setAttribute("aria-label", "Place an order at this price");
      host.current.appendChild(plus);
      let plusPrice = 0;
      let plusY = 0;
      plus.addEventListener("click", (event) => {
        event.stopPropagation();
        if (plusPrice > 0) clickRef.current?.(plusPrice, plusY);
      });
      host.current.addEventListener("mouseleave", () => {
        plus.hidden = true;
      });
      chart.subscribeCrosshairMove((param) => {
        if (param.point && clickRef.current) {
          const price = series.coordinateToPrice(param.point.y);
          if (price !== null && Number.isFinite(price)) {
            plusPrice = price;
            plusY = param.point.y;
            plus.hidden = false;
            plus.style.top = `${param.point.y - 13}px`;
            plus.style.right = `${(chartRef.current?.priceScale("right").width() ?? 56) + 6}px`;
            plus.title = `Order at ${price.toFixed(2)}`;
          }
        }
        const id = typeof param.hoveredObjectId === "string" ? param.hoveredObjectId : "";
        const mark = id ? latest.current.markers.find((entry) => entry.id === id) : undefined;
        if (!mark?.tip || !param.point) {
          tip.hidden = true;
          return;
        }
        tip.textContent = mark.tip;
        tip.hidden = false;
        tip.style.left = `${Math.max(4, param.point.x + 12)}px`;
        tip.style.top = `${Math.max(4, param.point.y - 30)}px`;
      });
      chartRef.current = chart;
      seriesRef.current = series;
      marksRef.current = createSeriesMarkers(series, []);
      barsRef.current = null;
      seriesIdRef.current = null;
      markerSig.current = "";
      manual.current = false;
      paint(series, marksRef.current, chart, lineRef, latest.current, host.current, true, barsRef, seriesIdRef, markerSig, manual, applying);
    });
    return () => {
      dead = true;
      chart?.remove();
      chartRef.current = null;
      seriesRef.current = null;
      vwapRef.current = null;
      ticksRef.current = null;
      tipRef.current?.remove();
      tipRef.current = null;
      levelRef.current = { lines: [], sig: "", series: null };
      marksRef.current = null;
      lineRef.current = null;
      barsRef.current = null;
      seriesIdRef.current = null;
      markerSig.current = "";
    };
  }, [theme]);

  const scaleCb = useRef(onScale);
  scaleCb.current = onScale;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const report = (event: Event) => scaleCb.current?.((event as CustomEvent<number>).detail);
    el.addEventListener("pr-scale", report);
    return () => el.removeEventListener("pr-scale", report);
  }, []);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const down =(event: PointerEvent) => {
      const box = el.getBoundingClientRect();
      if (event.clientX > box.right - 72) {
        manual.current = true;
        chartRef.current?.priceScale("right").setAutoScale(false);
        if (chartRef.current) publish(chartRef.current, latest.current.candles, el, true);
      }
    };
    el.addEventListener("pointerdown", down);
    return () => el.removeEventListener("pointerdown", down);
  }, []);

  useEffect(() => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;
    const switched = seriesIdRef.current !== null && seriesIdRef.current !== seriesId;
    if (switched) manual.current = false;
    let frames = 0;
    let raf = 0;
    let cancelled = false;
    const draw = () => {
      if (cancelled) return;
      const live = seriesRef.current;
      const box = chartRef.current;
      if (!live || !box) return;
      if ((host.current?.clientWidth ?? 0) < 8 && frames < 20) {
        frames += 1;
        raf = window.requestAnimationFrame(draw);
        return;
      }
      paint(live, marksRef.current, box, lineRef, latest.current, host.current, switched, barsRef, seriesIdRef, markerSig, manual, applying);
    };
    draw();
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
    };
  }, [candles, markers, priorClose, seriesId]);

  const costSig = costLines.map((line) => `${line.kind}:${line.price.toFixed(4)}:${line.title ?? ""}`).join("|");
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const bag = costRef.current;
    if (bag.series === series && bag.sig === `${costSig}#${theme}`) return;
    if (bag.series === series) {
      for (const line of bag.lines) {
        try {
          series.removePriceLine(line);
        } catch {
          /* already gone */
        }
      }
    }
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue("--accent").trim() || "#8f3d32";
    bag.lines = costLines.map((line) =>
      series.createPriceLine({
        price: line.price,
        color: accent,
        lineWidth: 2,
        // TQQQ entry is dashed; the SQQQ breakeven level is dotted so the two can't be confused.
        lineStyle: (line.kind === "tqqq" ? 2 : 1) as LineStyle,
        axisLabelVisible: false,
        title: "",
      }),
    );
    bag.series = series;
    bag.sig = `${costSig}#${theme}`;
  });

  // Prior-day and pre-market levels: dashed lines with their tag on the price axis.
  const levelSig = levels.map((level) => `${level.title}:${level.price.toFixed(4)}`).join("|");
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const bag = levelRef.current;
    if (bag.series === series && bag.sig === `${levelSig}#${theme}`) return;
    if (bag.series === series) {
      for (const line of bag.lines) {
        try {
          series.removePriceLine(line);
        } catch {
          /* already gone */
        }
      }
    }
    const css = getComputedStyle(document.documentElement);
    const ink = css.getPropertyValue("--ink-soft").trim() || "#8a8478";
    bag.lines = levels.map((level) =>
      series.createPriceLine({
        price: level.price,
        color: level.tone === "pre" ? "#2f9e8f" : ink,
        lineWidth: 1,
        lineStyle: (level.tone === "pre" ? 3 : 2) as LineStyle,
        axisLabelVisible: true,
        title: level.title,
      }),
    );
    bag.series = series;
    bag.sig = `${levelSig}#${theme}`;
  });

  // VWAP points follow the candles; an empty list hides the line.
  const vwapSig = vwap ? `${vwap.length}:${vwap[vwap.length - 1]?.value.toFixed(4) ?? ""}:${vwap[0]?.time ?? ""}` : "off";
  useEffect(() => {
    const line = vwapRef.current;
    if (!line) return;
    try {
      line.setData((vwap ?? []).map((point) => ({ time: point.time as UTCTimestamp, value: point.value })));
    } catch {
      /* chart is being rebuilt */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vwapSig, theme]);

  // The working chart order: one labeled line, in the buy or sell color, with its price tag on the axis.
  const orderSig = orderLine ? `${orderLine.price.toFixed(4)}:${orderLine.label}:${orderLine.side}` : "";
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const bag = orderRef.current;
    if (bag.series === series && bag.sig === orderSig) return;
    if (bag.series === series && bag.line) {
      try {
        series.removePriceLine(bag.line);
      } catch {
        /* already gone */
      }
    }
    bag.line = orderLine
      ? series.createPriceLine({
          price: orderLine.price,
          color: TRADE_COLORS[orderLine.side],
          lineWidth: 2,
          lineStyle: 0 as LineStyle,
          axisLabelVisible: true,
          // The tag with its name and ✕ is drawn below as HTML, so it can be clicked.
          title: "",
        })
      : null;
    bag.series = series;
    bag.sig = orderSig;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderSig, candles.length > 0]);

  // The ruler: drag from one price to another (anywhere on the chart) to see the change in dollars and percent, and
  // how many candles apart the two points are. With the ruler off, Shift+drag does the same. The last measurement
  // stays until the next one, Esc, or turning the ruler off.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const layer = document.createElement("div");
    layer.className = "pr-ruler";
    el.appendChild(layer);
    let measuring = false;
    let start: { x: number; y: number; price: number; time: number | null } | null = null;
    const clear = () => {
      layer.replaceChildren();
      start = null;
    };
    const point = (event: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const price = seriesRef.current?.coordinateToPrice(y) ?? null;
      // Candle position (works past the last candle too), for how many candles apart the two ends are.
      const time = chartRef.current?.timeScale().coordinateToLogical(x);
      return price === null ? null : { x, y, price, time: typeof time === "number" ? time : null };
    };
    const draw = (end: { x: number; y: number; price: number; time: number | null }) => {
      if (!start) return;
      const change = end.price - start.price;
      const pct = start.price > 0 ? (change / start.price) * 100 : 0;
      const up = change >= 0;
      const left = Math.min(start.x, end.x);
      const top = Math.min(start.y, end.y);
      const width = Math.max(2, Math.abs(end.x - start.x));
      const height = Math.max(2, Math.abs(end.y - start.y));
      const bars = start.time !== null && end.time !== null ? Math.round(Math.abs(end.time - start.time)) : null;
      const box = document.createElement("div");
      box.className = `pr-ruler-box ${up ? "pr-ruler-up" : "pr-ruler-down"}`;
      Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      const label = document.createElement("div");
      label.className = `pr-ruler-label ${up ? "pr-ruler-up" : "pr-ruler-down"}`;
      label.textContent = `${up ? "+" : "−"}$${Math.abs(change).toFixed(2)} · ${up ? "+" : "−"}${Math.abs(pct).toFixed(2)}%${bars ? ` · ${bars} candle${bars === 1 ? "" : "s"}` : ""}`;
      const labelTop = up ? top - 26 : top + height + 4;
      Object.assign(label.style, { left: `${Math.max(4, Math.min(el.clientWidth - 190, end.x - 60))}px`, top: `${Math.max(4, Math.min(el.clientHeight - 26, labelTop))}px` });
      layer.replaceChildren(box, label);
    };
    const down = (event: PointerEvent) => {
      if (!rulerRef.current && !event.shiftKey) {
        clear();
        return;
      }
      const p = point(event);
      if (!p) return;
      event.preventDefault();
      event.stopPropagation();
      measuring = true;
      start = p;
      draw(p);
      const move = (next: PointerEvent) => {
        if (!measuring) return;
        next.preventDefault();
        const q = point(next);
        if (q) draw(q);
      };
      const finish = () => {
        measuring = false;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
      };
      window.addEventListener("pointermove", move, { passive: false });
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") clear();
    };
    el.addEventListener("pointerdown", down, { capture: true });
    window.addEventListener("keydown", key);
    return () => {
      el.removeEventListener("pointerdown", down, { capture: true });
      window.removeEventListener("keydown", key);
      el.removeChild(layer);
    };
  }, []);
  useEffect(() => {
    host.current?.classList.toggle("pr-ruler-on", ruler);
    if (!ruler) host.current?.querySelector(".pr-ruler")?.replaceChildren();
  }, [ruler]);

  // The order's tag, as on Robinhood Legend: its name and a ✕ that cancels it, riding on the line beside the price
  // axis. Kept in place every frame, since the line moves whenever the chart scrolls, zooms or rescales.
  useEffect(() => {
    const el = host.current;
    if (!el || !orderLine) return;
    const tag = document.createElement("div");
    tag.className = `pr-ordertag pr-ordertag-${orderLine.side}`;
    const name = document.createElement("span");
    name.textContent = orderLine.label;
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "✕";
    close.setAttribute("aria-label", `Cancel ${orderLine.label}`);
    close.title = "Cancel order";
    close.addEventListener("pointerdown", (event) => event.stopPropagation());
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      cancelRef.current?.();
    });
    tag.append(name, close);
    el.appendChild(tag);
    let frame = 0;
    const place = () => {
      const series = seriesRef.current;
      const chart = chartRef.current;
      const y = series?.priceToCoordinate(orderLine.price);
      if (y === null || y === undefined || !chart) tag.hidden = true;
      else {
        tag.hidden = false;
        tag.style.top = `${y - tag.offsetHeight / 2}px`;
        tag.style.right = `${chart.priceScale("right").width() + 4}px`;
      }
      frame = window.requestAnimationFrame(place);
    };
    place();
    return () => {
      window.cancelAnimationFrame(frame);
      tag.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderSig]);

  const spanSig = spans.map((span) => `${span.from}:${span.to}:${span.price.toFixed(3)}:${span.label}:${span.exitLabel ?? ""}:${span.exitPrice ?? ""}`).join("|");
  useEffect(() => {
    ticksRef.current?.setSpans(spans);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spanSig, theme]);

  const tickSig = ticks.map((tick) => `${tick.time}:${tick.price.toFixed(3)}:${tick.side}`).join("|");
  useEffect(() => {
    ticksRef.current?.set(ticks);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickSig, theme]);

  return <div ref={host} className="pr-chart" />;
});

function paint(
  series: ISeriesApi<"Candlestick">,
  marks: ISeriesMarkersPluginApi<Time> | null,
  chart: IChartApi,
  line: { current: IPriceLine | null },
  latest: { candles: ChartCandle[]; markers: ChartMark[]; priorClose: number | null; seriesId: string; fromStart?: boolean },
  host: HTMLElement | null,
  switched: boolean,
  previous: { current: ChartCandle[] | null },
  previousId: { current: string | null },
  markerSig: { current: string },
  manual: { current: boolean },
  applying: { current: boolean },
) {
  const { candles, markers, priorClose, seriesId } = latest;
  const replace = seriesNeedsReset(previousId.current, seriesId, previous.current, candles) || !candles.length;
  const sig = markers.map((mark) => `${mark.time}:${mark.side}:${mark.text ?? ""}`).join("|");
  const savedTime: LogicalRange | null = manual.current ? chart.timeScale().getVisibleLogicalRange() : null;
  // Only a price-axis drag turns autoscale off; restore that hand-set price range, never freeze an autoscaled one.
  const savedPrice = manual.current && !chart.priceScale("right").options().autoScale ? chart.priceScale("right").getVisibleRange() : null;
  const markerData = markers.map((mark) => ({
    time: mark.time as UTCTimestamp,
    position: mark.side === "buy" ? ("belowBar" as const) : ("aboveBar" as const),
    shape: mark.side === "buy" ? ("arrowUp" as const) : ("arrowDown" as const),
    color: TRADE_COLORS[mark.side],
    text: mark.text ?? (mark.side === "buy" ? "B" : "S"),
    ...(mark.id ? { id: mark.id } : {}),
    // Small, and always above or below the candle so it never covers the body.
    size: 0.6,
  }));
  if (replace) {
    marks?.setMarkers([]);
    markerSig.current = "";
    if (line.current) {
      series.removePriceLine(line.current);
      line.current = null;
    }
    stopTween(series);
    if (host) axes.delete(host);
    series.setData(candles.map(toBar));
    applyMarkers(marks, markerData, markerSig, sig);
    const window = priceWindow(candles);
    if (priorClose !== null && window && priorClose >= window.from && priorClose <= window.to) {
      const ink = getComputedStyle(document.documentElement).getPropertyValue("--ink-soft").trim();
      line.current = series.createPriceLine({
        price: priorClose,
        color: ink || "#8a8478",
        lineWidth: 1,
        lineStyle: 2 as LineStyle,
        axisLabelVisible: true,
        title: "Prior",
      });
    }
    if (!manual.current || switched) {
      manual.current = false;
      fitNow(chart, candles, host, applying, latest.fromStart);
    } else {
      applying.current = true;
      if (savedTime) chart.timeScale().setVisibleLogicalRange(savedTime);
      if (savedPrice) chart.priceScale("right").setVisibleRange(savedPrice);
      applying.current = false;
      keepLiveCandleInView(chart, candles);
      publish(chart, candles, host, true);
    }
  } else if (candles.length) {
    const bar = toBar(candles[candles.length - 1]);
    try {
      glideTo(series, bar);
    } catch {
      stopTween(series);
      series.setData(candles.map(toBar));
    }
    applyMarkers(marks, markerData, markerSig, sig);
    if (!manual.current) {
      chart.priceScale("right").setAutoScale(true);
      const range = chart.timeScale().getVisibleLogicalRange();
      const last = candles.length - 1;
      if (!range || last > range.to - 1 || last < range.from) {
        holdApply(applying, () => chart.timeScale().setVisibleLogicalRange({ from: last - 14, to: last + 5 }));
      }
    } else {
      keepLiveCandleInView(chart, candles);
    }
    publish(chart, candles, host, manual.current);
  }
  previous.current = candles;
  previousId.current = seriesId;
}
