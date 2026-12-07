"use client";

import { useEffect, useRef, useState } from "react";
import type { IChartApi, IPriceLine, ISeriesApi, ISeriesMarkersPluginApi, SeriesMarker, Time, UTCTimestamp } from "lightweight-charts";
import { clock } from "@/lib/practice-path";

/** `forming`: minutes so far of a candle that hasn't closed yet, out of `of` (drawn hollow). */
export type SlideCandle = { time: number; o: number; h: number; l: number; c: number; v?: number; forming?: number; of?: number };
export type SlideLevel = { price: number; title: string; kind: "level" | "buy" | "sell" | "stop"; /** Working orders: shows a ✕ tag to cancel. */ id?: string };
/** A fill on the chart. With `price` it sits exactly at that price; `other` marks a trade in the other symbol. */
export type SlideMark = { time: number; side: "buy" | "sell"; text: string; price?: number; other?: boolean };
/** `mirror`: drawn on the other symbol's chart and shown here reversed. */
export type DrawnLine = { id: string; t1: number; p1: number; t2: number; p2: number; mirror?: boolean };
export type Tool = "none" | "line" | "ruler" | "mark";
/** A journal mark drawn on the chart: a measured box labeled with what it cost or gained. */
/** A journal mark. `dim` fades it (another habit is singled out); `edit` shows handles to drag its ends or move it. */
export type ChartNote = { id: string; t1: number; p1: number; t2: number; p2: number; effect: "cost" | "gain"; label: string; dim?: boolean; edit?: boolean };
type Span = { t1: number; p1: number; t2: number; p2: number };

type Props = {
  candles: SlideCandle[];
  /** Start time of every candle of the day (revealed or not), so the axis spans the whole day. */
  slots: number[];
  start: number;
  /** Seconds per candle. */
  step: number;
  /** Time of the first candle not shown yet (null when the whole day is shown). */
  futureFrom: number | null;
  levels: SlideLevel[];
  marks: SlideMark[];
  showVolume: boolean;
  lines: DrawnLine[];
  showLines: boolean;
  tool: Tool;
  onLines: (lines: DrawnLine[]) => void;
  onToolDone: () => void;
  /** A plain click on the chart (no drag): the price there and where it was clicked inside the chart box. */
  onPriceClick?: (price: number, x: number, y: number) => void;
  onCancel?: (id: string) => void;
  /** Journal marks to draw, and the callback when a new one is dragged out with the Mark tool. */
  notes?: ChartNote[];
  onMark?: (m: { t1: number; p1: number; t2: number; p2: number }) => void;
  /** A mark was dragged to a new place. */
  onNoteChange?: (id: string, span: Span) => void;
  /** A mark's label was tapped. */
  onNoteSelect?: (id: string) => void;
  /** While marking: an existing mark's label was tapped, meaning "the same move as this one". */
  onNoteLink?: (id: string) => void;
  /** Changes when the view should refit (new day, new timeframe, new symbol). */
  fitKey: string;
  /** When set (reviewing a finished day), open the view around this time instead of on the latest candles. */
  focus?: number | null;
};

type Pt = { t: number; p: number };

/** "#rrggbb" (or "#rgb") with transparency, as rgba(): the chart library can't read color-mix(). */
function fade(hex: string, alpha: number): string {
  let h = hex.trim().replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = Number.parseInt(h.slice(0, 6), 16);
  if (!Number.isFinite(n)) return `rgba(128, 128, 128, ${alpha})`;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function SlideChart(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const markRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const priceLines = useRef<IPriceLine[]>([]);
  const [ready, setReady] = useState(false);
  const [, setFrame] = useState(0);
  const latest = useRef(props);
  latest.current = props;

  // Drawing state.
  const [pending, setPending] = useState<Pt | null>(null);
  const [hover, setHover] = useState<Pt | null>(null);
  const [ruler, setRuler] = useState<{ a: Pt; b: Pt; live: boolean } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // Dragging a line: the whole line, or one end ("a" = first point, "b" = second).
  const drag = useRef<{ id: string; from: Pt; orig: DrawnLine; part?: "a" | "b" } | null>(null);
  const noteDrag = useRef<{ id: string; part: "a" | "b" | "move"; from: Pt; orig: Span } | null>(null);
  const [noteLive, setNoteLive] = useState<({ id: string } & Span) | null>(null);
  /** Where a plain press started, to tell a click (opens the order ticket) from a drag (pans the chart). */
  const press = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let chart: IChartApi | null = null;
    let disposed = false;
    let raf = 0;
    void import("lightweight-charts").then(({ CandlestickSeries, HistogramSeries, ColorType, createChart, createSeriesMarkers }) => {
      if (disposed || !host.current) return;
      const css = getComputedStyle(document.documentElement);
      const pick = (name: string) => css.getPropertyValue(name).trim() || "#888";
      chart = createChart(host.current, {
        autoSize: true,
        layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: pick("--ink-soft"), fontSize: 12, attributionLogo: false },
        grid: { vertLines: { color: pick("--line") }, horzLines: { color: pick("--line") } },
        rightPriceScale: { borderColor: pick("--line") },
        timeScale: { borderColor: pick("--line"), timeVisible: true, secondsVisible: false, tickMarkFormatter: (time: Time) => clock(time as number), rightOffset: 2 },
        localization: { timeFormatter: (time: Time) => clock(time as number) },
        crosshair: { mode: 0 },
      });
      const series = chart.addSeries(CandlestickSeries, {
        upColor: pick("--up"),
        downColor: pick("--down"),
        // Borders in the body colour, so a forming candle can be drawn hollow (outline only).
        borderVisible: true,
        borderUpColor: pick("--up"),
        borderDownColor: pick("--down"),
        wickUpColor: pick("--up"),
        wickDownColor: pick("--down"),
        priceFormat: { type: "price", precision: 2, minMove: 0.01 },
      });
      const vol = chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
      chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      chartRef.current = chart;
      candleRef.current = series;
      volRef.current = vol;
      markRef.current = createSeriesMarkers(series, []);
      setReady(true);
      // Keep the overlay (lines, ruler, hidden area) glued to the chart as it pans, zooms and rescales.
      let sig = "";
      const loop = () => {
        raf = requestAnimationFrame(loop);
        const c = chartRef.current;
        const s = candleRef.current;
        if (!c || !s) return;
        const range = c.timeScale().getVisibleLogicalRange();
        const next = `${range?.from}:${range?.to}:${s.priceToCoordinate(100)}:${s.priceToCoordinate(50)}:${c.timeScale().width()}:${host.current?.clientHeight}`;
        if (next !== sig) {
          sig = next;
          setFrame((f) => f + 1);
        }
      };
      loop();
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      chart?.remove();
      chartRef.current = null;
      candleRef.current = null;
    };
  }, []);

  // Candles, the empty rest of the day, and volume.
  useEffect(() => {
    const series = candleRef.current;
    const vol = volRef.current;
    if (!ready || !series || !vol) return;
    const shown = new Set(props.candles.map((c) => c.time));
    const css = getComputedStyle(document.documentElement);
    const up = css.getPropertyValue("--up").trim();
    const down = css.getPropertyValue("--down").trim();
    const data = [
      ...props.candles.map((c) => {
        const bar = { time: c.time as UTCTimestamp, open: c.o, high: c.h, low: c.l, close: c.c };
        // Not closed yet: hollow, faded body so it doesn't read as a finished candle.
        return c.forming ? { ...bar, color: fade(c.c >= c.o ? up : down, 0.15) } : bar;
      }),
      ...props.slots.filter((t) => !shown.has(t)).map((t) => ({ time: t as UTCTimestamp })),
    ].sort((a, b) => (a.time as number) - (b.time as number));
    series.setData(data);
    vol.setData(props.candles.map((c) => ({ time: c.time as UTCTimestamp, value: c.v ?? 0, color: fade(c.c >= c.o ? up : down, c.forming ? 0.15 : 0.35) })));
  }, [ready, props.candles, props.slots]);

  useEffect(() => {
    volRef.current?.applyOptions({ visible: props.showVolume });
  }, [ready, props.showVolume]);

  // Bars about 12px wide, like a trading app, instead of squeezing the whole day in. On a new day, timeframe or
  // symbol the view opens on the latest candles with some empty room to the right for what comes next.
  const BAR_PX = 12;
  const AHEAD = 10;
  const fitTo = (shown: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const bars = Math.max(20, chart.timeScale().width() / BAR_PX);
    const to = Math.max(shown + AHEAD, bars - 2);
    chart.timeScale().setVisibleLogicalRange({ from: to - bars, to });
    chart.priceScale("right").applyOptions({ autoScale: true });
  };
  useEffect(() => {
    if (!ready) return;
    const chart = chartRef.current;
    if (chart && props.focus != null) {
      const bars = Math.max(20, chart.timeScale().width() / BAR_PX);
      const at = (props.focus - props.start) / props.step;
      chart.timeScale().setVisibleLogicalRange({ from: at - bars * 0.3, to: at + bars * 0.7 });
      chart.priceScale("right").applyOptions({ autoScale: true });
      return;
    }
    fitTo(props.candles.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, props.fitKey]);
  // As the slider reveals more, keep the newest candle on screen (scrolling, not squeezing); sliding back leaves
  // the view where it is unless the newest candle is off to the left.
  useEffect(() => {
    const chart = chartRef.current;
    // Reviewing a finished day: stay where the review opened (on the first trade).
    if (!ready || !chart || props.focus != null) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const last = props.candles.length - 1;
    const width = range.to - range.from;
    if (last > range.to - 3 || last < range.from) {
      const to = Math.max(last + AHEAD, width - 2);
      chart.timeScale().setVisibleLogicalRange({ from: to - width, to });
    }
  }, [ready, props.candles.length]);

  // Price lines: reference levels (faint) and working orders.
  useEffect(() => {
    const series = candleRef.current;
    if (!ready || !series) return;
    for (const line of priceLines.current) series.removePriceLine(line);
    const css = getComputedStyle(document.documentElement);
    const soft = css.getPropertyValue("--ink-soft").trim();
    const colors = { buy: "#3d8bd9", sell: css.getPropertyValue("--up").trim(), stop: css.getPropertyValue("--down").trim() };
    priceLines.current = props.levels.map((lv) =>
      lv.kind === "level"
        ? series.createPriceLine({ price: lv.price, color: fade(soft, 0.7), lineWidth: 1, lineStyle: 1, axisLabelVisible: false, title: "" })
        : series.createPriceLine({ price: lv.price, color: colors[lv.kind], lineWidth: 2, lineStyle: 2, axisLabelVisible: true, title: lv.id ? "" : lv.title }),
    );
  }, [ready, props.levels]);

  useEffect(() => {
    if (!ready || !markRef.current) return;
    const markers: SeriesMarker<Time>[] = props.marks
      .map((m): SeriesMarker<Time> => {
        const color = m.other ? (m.side === "buy" ? "#8a6fe0" : "#c9a227") : m.side === "buy" ? "#3d8bd9" : "#e3a33a";
        if (m.other) return { time: m.time as UTCTimestamp, position: m.side === "buy" ? "belowBar" : "aboveBar", shape: "circle", color, text: m.text };
        if (m.price !== undefined)
          return { time: m.time as UTCTimestamp, position: m.side === "buy" ? "atPriceBottom" : "atPriceTop", price: m.price, shape: m.side === "buy" ? "arrowUp" : "arrowDown", color, text: m.text };
        return { time: m.time as UTCTimestamp, position: m.side === "buy" ? "belowBar" : "aboveBar", shape: m.side === "buy" ? "arrowUp" : "arrowDown", color, text: m.text };
      })
      .sort((a, b) => (a.time as number) - (b.time as number));
    markRef.current.setMarkers(markers);
  }, [ready, props.marks]);

  // Esc cancels drawing; Delete removes the selected line.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) return;
      if (e.key === "Escape") {
        setPending(null);
        setRuler(null);
        setSelected(null);
        if (latest.current.tool !== "none") latest.current.onToolDone();
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selected) {
        e.preventDefault();
        latest.current.onLines(latest.current.lines.filter((l) => l.id !== selected));
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  useEffect(() => {
    if (props.tool === "none") setPending(null);
    if (props.tool !== "ruler" && ruler?.live) setRuler(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.tool]);

  // Conversions between the chart's time/price and pixels.
  const chart = chartRef.current;
  const series = candleRef.current;
  // logicalToCoordinate only handles whole bars, so positions between bars are interpolated.
  const toX = (t: number) => {
    if (!chart) return null;
    const ts = chart.timeScale();
    const logical = (t - props.start) / props.step;
    const i = Math.floor(logical);
    const a = ts.logicalToCoordinate(i as never);
    const b = ts.logicalToCoordinate((i + 1) as never);
    return a === null || b === null ? null : a + (logical - i) * (b - a);
  };
  const toY = (p: number) => (series ? series.priceToCoordinate(p) : null);
  const fromXY = (x: number, y: number): Pt | null => {
    if (!chart || !series) return null;
    const logical = chart.timeScale().coordinateToLogical(x);
    const p = series.coordinateToPrice(y);
    if (logical === null || p === null) return null;
    return { t: props.start + (logical as number) * props.step, p: p as number };
  };
  const local = (e: { clientX: number; clientY: number }) => {
    const box = wrap.current?.getBoundingClientRect();
    return box ? { x: e.clientX - box.left, y: e.clientY - box.top } : { x: 0, y: 0 };
  };
  const paneW = chart ? chart.timeScale().width() : 0;
  const paneH = chart && host.current ? host.current.clientHeight - chart.timeScale().height() : 0;

  // Where a mark's label sits (also used to tap it while marking).
  const noteTag = (m: ChartNote) => {
    const x1 = toX(m.t1);
    const x2 = toX(m.t2);
    const y1 = toY(m.p1);
    const y2 = toY(m.p2);
    if (x1 === null || x2 === null || y1 === null || y2 === null) return null;
    const pct = Math.abs(m.p2 / m.p1 - 1) * 100;
    const text = `${m.label} ${m.effect === "cost" ? "−" : "+"}${pct.toFixed(2)}%${m.edit ? "  ✥" : ""}`;
    const w = text.length * 6.4 + 14;
    return { x: Math.min(Math.max(x1, 4), paneW - w - 4), y: Math.max(4, Math.min(y1, y2) - 22), w, text };
  };

  // Pointer handling. Captured on the wrapper so Shift+drag measures instead of panning the chart.
  const onDown = (e: React.PointerEvent) => {
    const { x, y } = local(e);
    if (x > paneW || y > paneH) return;
    const at = fromXY(x, y);
    if (!at) return;
    // An end handle of the selected line: drag that end (handled here, before anything deselects the line).
    const end = (e.target as Element).closest?.("[data-line-end]");
    if (end && props.tool === "none") {
      const id = end.getAttribute("data-line-id");
      const line = props.lines.find((l) => l.id === id);
      if (line) {
        e.stopPropagation();
        e.preventDefault();
        press.current = null;
        drag.current = { id: line.id, from: at, orig: line, part: end.getAttribute("data-line-end") as "a" | "b" };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        return;
      }
    }
    if (props.tool === "mark" && props.onNoteLink) {
      const hit = (props.notes ?? []).find((m) => {
        const tag = noteTag(m);
        return tag && x >= tag.x && x <= tag.x + tag.w && y >= tag.y && y <= tag.y + 18;
      });
      if (hit) {
        e.stopPropagation();
        e.preventDefault();
        props.onNoteLink(hit.id);
        props.onToolDone();
        return;
      }
    }
    if (e.shiftKey || props.tool === "ruler" || props.tool === "mark") {
      e.stopPropagation();
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      setRuler({ a: at, b: at, live: true });
      return;
    }
    if (props.tool === "line") {
      e.stopPropagation();
      e.preventDefault();
      if (!pending) setPending(at);
      else {
        const line = { id: `l${Date.now()}`, t1: pending.t, p1: pending.p, t2: at.t, p2: at.p };
        props.onLines([...props.lines, line]);
        setPending(null);
        setSelected(line.id);
        props.onToolDone();
      }
      return;
    }
    if (ruler && !ruler.live) setRuler(null);
    press.current = { x, y };
    // Clicking off a line deselects it (a click on a line selects it again right after this).
    setSelected(null);
  };
  const onMove = (e: React.PointerEvent) => {
    const { x, y } = local(e);
    const at = fromXY(x, y);
    if (!at) return;
    if (ruler?.live) setRuler({ ...ruler, b: at });
    if (pending) setHover(at);
    if (noteDrag.current) {
      const d = noteDrag.current;
      const o = d.orig;
      const dt = at.t - d.from.t;
      const dp = at.p - d.from.p;
      const span =
        d.part === "a" ? { ...o, t1: at.t, p1: at.p } : d.part === "b" ? { ...o, t2: at.t, p2: at.p } : { t1: o.t1 + dt, p1: o.p1 + dp, t2: o.t2 + dt, p2: o.p2 + dp };
      setNoteLive({ id: d.id, ...span });
    }
    if (drag.current) {
      const d = drag.current;
      const dt = at.t - d.from.t;
      const dp = at.p - d.from.p;
      const moved = (l: DrawnLine): DrawnLine =>
        d.part === "a" ? { ...l, t1: at.t, p1: at.p } : d.part === "b" ? { ...l, t2: at.t, p2: at.p } : { ...l, t1: d.orig.t1 + dt, t2: d.orig.t2 + dt, p1: d.orig.p1 + dp, p2: d.orig.p2 + dp };
      props.onLines(props.lines.map((l) => (l.id === d.id ? moved(l) : l)));
    }
  };
  const onUp = (e: React.PointerEvent) => {
    const start = press.current;
    press.current = null;
    if (start && !drag.current && props.onPriceClick) {
      const { x, y } = local(e);
      if (Math.hypot(x - start.x, y - start.y) < 5) {
        const at = fromXY(x, y);
        if (at) props.onPriceClick(Math.round(at.p * 100) / 100, x, y);
      }
    }
    if (ruler?.live && props.tool === "mark") {
      // The Mark tool saves the measured span to the journal instead of leaving a ruler on screen.
      if (ruler.a.p !== ruler.b.p) props.onMark?.({ t1: ruler.a.t, p1: ruler.a.p, t2: ruler.b.t, p2: ruler.b.p });
      setRuler(null);
      props.onToolDone();
    } else if (ruler?.live) {
      setRuler({ ...ruler, live: false });
      if (props.tool === "ruler") props.onToolDone();
    }
    if (noteDrag.current) {
      if (noteLive && noteLive.id === noteDrag.current.id && noteLive.p1 !== noteLive.p2) {
        const { id, ...span } = noteLive;
        props.onNoteChange?.(id, span);
      }
      noteDrag.current = null;
      setNoteLive(null);
    }
    drag.current = null;
  };

  const capture = props.tool !== "none" || Boolean(ruler?.live) || Boolean(drag.current) || Boolean(noteDrag.current);
  // Starts dragging part of a mark (an end, or the whole mark by its label).
  const grabNote = (e: React.PointerEvent, m: ChartNote, part: "a" | "b" | "move") => {
    if (props.tool !== "none" || e.shiftKey) return;
    press.current = null;
    e.stopPropagation();
    e.preventDefault();
    if (part === "move") props.onNoteSelect?.(m.id);
    if (!m.edit && part === "move") return;
    const { x, y } = local(e);
    const at = fromXY(x, y);
    if (!at) return;
    noteDrag.current = { id: m.id, part, from: at, orig: { t1: m.t1, p1: m.p1, t2: m.t2, p2: m.p2 } };
    wrap.current?.setPointerCapture(e.pointerId);
  };
  const futureX = props.futureFrom === null ? null : toX(props.futureFrom - props.step / 2);
  const rulerView = (() => {
    if (!ruler) return null;
    const ax = toX(ruler.a.t);
    const bx = toX(ruler.b.t);
    const ay = toY(ruler.a.p);
    const by = toY(ruler.b.p);
    if (ax === null || bx === null || ay === null || by === null) return null;
    const dp = ruler.b.p - ruler.a.p;
    const pct = (dp / ruler.a.p) * 100;
    const bars = Math.round(Math.abs(ruler.b.t - ruler.a.t) / props.step);
    return { ax, bx, ay, by, up: dp >= 0, text: `${dp >= 0 ? "+" : "−"}$${Math.abs(dp).toFixed(2)}  ${pct >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(2)}%  ${bars} bar${bars === 1 ? "" : "s"}` };
  })();

  return (
    <div
      ref={wrap}
      className={`sl-chartwrap${capture ? " sl-drawing" : ""}`}
      onPointerDownCapture={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <div ref={host} className="sl-chart" />
      <svg className="sl-overlay" width={paneW} height={Math.max(0, paneH)} style={{ pointerEvents: "none" }}>
        {futureX !== null && futureX < paneW ? (
          <g>
            <rect x={Math.max(0, futureX)} y={0} width={Math.max(0, paneW - Math.max(0, futureX))} height={Math.max(0, paneH)} className="sl-future" />
            {paneW - futureX > 120 ? (
              <text x={Math.max(0, futureX) + (paneW - Math.max(0, futureX)) / 2} y={Math.max(0, paneH) / 2} className="sl-futuretext" textAnchor="middle">
                not shown yet
              </text>
            ) : null}
          </g>
        ) : null}
        {props.showLines
          ? props.lines.map((l) => {
              const x1 = toX(l.t1);
              const x2 = toX(l.t2);
              const y1 = toY(l.p1);
              const y2 = toY(l.p2);
              if (x1 === null || x2 === null || y1 === null || y2 === null) return null;
              const on = selected === l.id;
              return (
                <g key={l.id}>
                  <line x1={x1} y1={y1} x2={x2} y2={y2} className={`sl-line${on ? " sl-line-on" : ""}${l.mirror ? " sl-line-mirror" : ""}`} />
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    className="sl-linehit"
                    style={{ pointerEvents: props.tool === "none" ? "stroke" : "none" }}
                    onPointerDown={(e) => {
                      if (e.shiftKey) return;
                      press.current = null;
                      e.stopPropagation();
                      e.preventDefault();
                      const { x, y } = local(e);
                      const at = fromXY(x, y);
                      setSelected(l.id);
                      if (at) {
                        drag.current = { id: l.id, from: at, orig: l };
                        wrap.current?.setPointerCapture(e.pointerId);
                      }
                    }}
                  />
                  {on
                    ? ([
                        ["a", x1, y1],
                        ["b", x2, y2],
                      ] as const).map(([part, x, y]) => (
                        <circle
                          key={part}
                          className="sl-notehandle"
                          cx={x}
                          cy={y}
                          r={7}
                          data-line-id={l.id}
                          data-line-end={part}
                          style={{ pointerEvents: props.tool === "none" ? "all" : "none" }}
                        />
                      ))
                    : null}
                  {on ? (
                    <g
                      className="sl-linex"
                      style={{ pointerEvents: "all" }}
                      transform={`translate(${(x1 + x2) / 2 + 12}, ${(y1 + y2) / 2 - 12})`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        props.onLines(props.lines.filter((x) => x.id !== l.id));
                        setSelected(null);
                      }}
                    >
                      <circle r={10} />
                      <text textAnchor="middle" dy="4">
                        ✕
                      </text>
                    </g>
                  ) : null}
                </g>
              );
            })
          : null}
        {pending && hover
          ? (() => {
              const x1 = toX(pending.t);
              const x2 = toX(hover.t);
              const y1 = toY(pending.p);
              const y2 = toY(hover.p);
              return x1 !== null && x2 !== null && y1 !== null && y2 !== null ? <line x1={x1} y1={y1} x2={x2} y2={y2} className="sl-line sl-line-on" strokeDasharray="4 4" /> : null;
            })()
          : null}
        {(() => {
          // Label over a candle that hasn't closed yet, e.g. "3/5 min".
          const last = props.candles[props.candles.length - 1];
          if (!last?.forming || !last.of) return null;
          const x = toX(last.time);
          const y = toY(last.h);
          if (x === null || y === null) return null;
          return (
            <text className="sl-levtext" x={x} y={Math.max(12, y - 8)} textAnchor="middle">
              {last.forming}/{last.of} min
            </text>
          );
        })()}
        {(() => {
          // Reference levels: a small label on each line, or an arrow at the edge when it's off the visible range.
          const refs = props.levels.filter((lv) => lv.kind === "level");
          const above: SlideLevel[] = [];
          const below: SlideLevel[] = [];
          const inView: { lv: SlideLevel; y: number }[] = [];
          for (const lv of refs) {
            const y = toY(lv.price);
            if (y === null) continue;
            if (y < 6) above.push(lv);
            else if (y > paneH - 6) below.push(lv);
            else inView.push({ lv, y });
          }
          const edge = (list: SlideLevel[], top: boolean) =>
            list
              .sort((a, b) => (top ? a.price - b.price : b.price - a.price))
              .map((lv, i) => (
                <text key={`e${lv.title}`} className="sl-levtext sl-levedge" x={8} y={top ? 14 + i * 14 : paneH - 8 - i * 14}>
                  {top ? "▲" : "▼"} {lv.title} {lv.price.toFixed(2)}
                </text>
              ));
          return (
            <g>
              {inView.map(({ lv, y }) => (
                <text key={lv.title} className="sl-levtext" x={8} y={y - 3}>
                  {lv.title} {lv.price.toFixed(2)}
                </text>
              ))}
              {edge(above, true)}
              {edge(below, false)}
            </g>
          );
        })()}
        {props.levels
          .filter((lv) => lv.id && props.onCancel)
          .map((lv) => {
            const y = toY(lv.price);
            if (y === null || y < 0 || y > paneH) return null;
            const label = `${lv.title} ${lv.price.toFixed(2)}`;
            const w = label.length * 6.6 + 34;
            return (
              <g key={lv.id} transform={`translate(${paneW - w - 6}, ${y - 11})`} className={`sl-otag sl-otag-${lv.kind}`}>
                <rect width={w} height={22} rx={5} />
                <text x={8} y={15}>
                  {label}
                </text>
                <g
                  className="sl-otagx"
                  style={{ pointerEvents: "all" }}
                  transform={`translate(${w - 13}, 11)`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    press.current = null;
                    props.onCancel?.(lv.id as string);
                  }}
                >
                  <circle r={9} />
                  <text textAnchor="middle" dy="4">
                    ✕
                  </text>
                </g>
              </g>
            );
          })}
        {(props.notes ?? []).map((note) => {
          const m = noteLive && noteLive.id === note.id ? { ...note, ...noteLive } : note;
          const x1 = toX(m.t1);
          const x2 = toX(m.t2);
          const y1 = toY(m.p1);
          const y2 = toY(m.p2);
          if (x1 === null || x2 === null || y1 === null || y2 === null) return null;
          const tag = noteTag(m);
          if (!tag) return null;
          const { text, w } = tag;
          return (
            <g key={m.id} className={`sl-note sl-note-${m.effect}${m.dim ? " sl-note-dim" : ""}${m.edit ? " sl-note-edit" : ""}`}>
              <rect x={Math.min(x1, x2)} y={Math.min(y1, y2)} width={Math.max(2, Math.abs(x2 - x1))} height={Math.max(2, Math.abs(y2 - y1))} />
              <line x1={x1} y1={y1} x2={x2} y2={y2} />
              <g
                transform={`translate(${tag.x}, ${tag.y})`}
                style={{ pointerEvents: props.tool === "none" && !m.dim ? "all" : "none", cursor: m.edit ? "move" : "pointer" }}
                onPointerDown={(e) => grabNote(e, m, "move")}
              >
                <rect className="sl-notetag" width={w} height={18} rx={4} />
                <text x={7} y={13}>
                  {text}
                </text>
              </g>
              {m.edit
                ? ([
                    ["a", x1, y1],
                    ["b", x2, y2],
                  ] as const).map(([part, x, y]) => (
                    <circle
                      key={part}
                      className="sl-notehandle"
                      cx={x}
                      cy={y}
                      r={7}
                      style={{ pointerEvents: props.tool === "none" ? "all" : "none" }}
                      onPointerDown={(e) => grabNote(e, m, part)}
                    />
                  ))
                : null}
            </g>
          );
        })}
        {rulerView ? (
          <g>
            <rect
              x={Math.min(rulerView.ax, rulerView.bx)}
              y={Math.min(rulerView.ay, rulerView.by)}
              width={Math.abs(rulerView.bx - rulerView.ax)}
              height={Math.abs(rulerView.by - rulerView.ay)}
              className={rulerView.up ? "sl-ruler sl-ruler-up" : "sl-ruler sl-ruler-down"}
            />
            <line x1={rulerView.ax} y1={rulerView.ay} x2={rulerView.bx} y2={rulerView.by} className="sl-rulerline" />
            <g transform={`translate(${Math.min(Math.max(rulerView.bx, 80), paneW - 80)}, ${Math.max(18, rulerView.by + (rulerView.up ? -14 : 24))})`}>
              <rect x={-78} y={-14} width={156} height={22} rx={6} className="sl-rulertag" />
              <text textAnchor="middle" dy="2" className="sl-rulertext">
                {rulerView.text}
              </text>
            </g>
          </g>
        ) : null}
      </svg>
    </div>
  );
}
