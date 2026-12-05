"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { CalendarView } from "@/components/CalendarView";
import { ConnectionsView } from "@/components/ConnectionsView";
import { DetailDialog } from "@/components/DetailDialog";
import { EnterpriseView } from "@/components/EnterpriseView";
import { Filters } from "@/components/Filters";
import { ListView } from "@/components/ListView";
import { pharmaPath, PharmaView } from "@/components/PharmaView";
import { StocksView } from "@/components/StocksView";
import { TickerSearch } from "@/components/TickerSearch";
import { TickerView } from "@/components/TickerView";
import { UpcomingPanel } from "@/components/UpcomingPanel";
import type { BinaryItem } from "@/lib/binary";
import { sectionPath, type TrackerCompany } from "@/lib/enterprise";
import { EMPTY_FILTERS, applyFilters, filtersActive } from "@/lib/filter";
import { monthOfISO, parseISODate, todayInNewYork } from "@/lib/format";
import { indexById } from "@/lib/news";
import { STOCK_BY_TICKER } from "@/lib/stocks";
import type { FilterState, NewsItem, PharmaSection, TrackerSection, ViewId } from "@/lib/types";

const VIEWS: { id: ViewId; label: string }[] = [
  { id: "calendar", label: "Calendar" },
  { id: "list", label: "List" },
  { id: "ticker", label: "Ticker" },
  { id: "stocks", label: "Stocks" },
  { id: "connections", label: "Connections" },
  { id: "enterprise", label: "Enterprise AI" },
  { id: "pharma", label: "Pharma/Biotech" },
];

export function App({
  items,
  today: initialToday,
  companies,
  binaryItems,
  initialView = "calendar",
  initialSection = "deal",
  initialPharma = "news",
}: {
  items: NewsItem[];
  today: string;
  companies: TrackerCompany[];
  binaryItems: BinaryItem[];
  initialView?: ViewId;
  initialSection?: TrackerSection;
  initialPharma?: PharmaSection;
}) {
  const pathname = usePathname();
  const [view, setView] = useState<ViewId>(initialView);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [month, setMonth] = useState(() => monthOfISO(initialToday));
  const [selectedDay, setSelectedDay] = useState(initialToday);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [ticker, setTicker] = useState("NVDA");
  const [stock, setStock] = useState("NVDA");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [upcomingOpen, setUpcomingOpen] = useState(false);
  const [today, setToday] = useState(initialToday);
  const themeReady = useRef(false);
  const alignedToday = useRef(false);

  useLayoutEffect(() => {
    const stored = localStorage.getItem("snc-theme");
    const initial =
      stored === "dark" || stored === "light"
        ? stored
        : window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    setTheme(initial);
  }, []);

  useLayoutEffect(() => {
    if (!themeReady.current) {
      themeReady.current = true;
      return;
    }
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("snc-theme", theme);
  }, [theme]);

  useLayoutEffect(() => {
    if (alignedToday.current) return;
    alignedToday.current = true;
    const iso = todayInNewYork();
    if (iso === initialToday) return;
    setToday(iso);
    setSelectedDay(iso);
    setMonth(monthOfISO(iso));
  }, [initialToday]);

  useEffect(() => {
    function fromHash() {
      const match = window.location.hash.match(/^#stocks\/([A-Za-z0-9.-]+)$/i);
      if (!match) return;
      const symbol = match[1].toUpperCase();
      if (!STOCK_BY_TICKER.has(symbol)) return;
      setStock(symbol);
      setTicker(symbol);
      setView("stocks");
    }
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  useEffect(() => {
    if (view === "stocks") {
      const next = `#stocks/${stock}`;
      if (window.location.hash !== next) window.history.replaceState(null, "", next);
      return;
    }
    if (window.location.hash.toLowerCase().startsWith("#stocks/")) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }, [view, stock]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setSelectedId(null);
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) return;
      if (view !== "calendar" || selectedId) return;
      if (event.key === "ArrowLeft") {
        const date = new Date(month.year, month.month - 1, 1);
        setMonth({ year: date.getFullYear(), month: date.getMonth() });
      }
      if (event.key === "ArrowRight") {
        const date = new Date(month.year, month.month + 1, 1);
        setMonth({ year: date.getFullYear(), month: date.getMonth() });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [month, selectedId, view]);

  const filtered = useMemo(() => applyFilters(items, filters), [items, filters]);
  const byId = useMemo(() => indexById(items), [items]);
  const visibleIds = useMemo(() => new Set(filtered.map((item) => item.id)), [filtered]);
  const selected = selectedId ? byId.get(selectedId) ?? null : null;

  function openItem(id: string) {
    const item = byId.get(id);
    setSelectedId(id);
    if (!item) return;
    const date = parseISODate(item.date);
    setMonth({ year: date.getFullYear(), month: date.getMonth() });
    setSelectedDay(item.date);
  }

  function openTicker(symbol: string) {
    setTicker(symbol);
    setView("ticker");
    setSelectedId(null);
  }

  function openStock(symbol: string) {
    const next = symbol.toUpperCase();
    if (STOCK_BY_TICKER.has(next)) {
      setStock(next);
      setTicker(next);
      setView("stocks");
      setSelectedId(null);
      return;
    }
    openTicker(next);
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <p className="kicker">For Dao</p>
          <h1>Stock News Calendar</h1>
        </div>
        <TickerSearch items={items} onPick={openStock} />
        <div className="top-actions">
          <div className="view-switch" role="tablist" aria-label="Views">
            {VIEWS.map((entry) => {
              const selected = view === entry.id;
              const onTracker =
                pathname.startsWith("/enterprise-ai") || pathname.startsWith("/pharma") || pathname.startsWith("/binary-bets");
              const href =
                entry.id === "enterprise"
                  ? sectionPath(initialSection)
                  : entry.id === "pharma"
                    ? pharmaPath(initialPharma)
                    : onTracker
                      ? entry.id === "calendar"
                        ? "/"
                        : `/?view=${entry.id}`
                      : null;
              if (href && !(selected && entry.id !== "enterprise" && entry.id !== "pharma")) {
                return (
                  <a key={entry.id} href={href} role="tab" id={`tab-${entry.id}`} aria-selected={selected} aria-controls="view-panel">
                    {entry.label}
                  </a>
                );
              }
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  id={`tab-${entry.id}`}
                  aria-selected={selected}
                  aria-controls="view-panel"
                  onClick={() => setView(entry.id)}
                >
                  {entry.label}
                </button>
              );
            })}
            <a href="/simulator" role="tab" aria-selected={false}>
              Simulator
            </a>
            <a href="/practice" role="tab" aria-selected={false}>
              Practice
            </a>
            <a href="/tempo" role="tab" aria-selected={false}>
              Tempo
            </a>
            <a href="/slide" role="tab" aria-selected={false}>
              Slide
            </a>
            <a href="/cheat-sheet" role="tab" aria-selected={false}>
              Cheat sheet
            </a>
          </div>
          <button
            type="button"
            className="eai-toggle"
            aria-pressed={filters.enterpriseOnly}
            onClick={() =>
              setFilters((current) => ({
                ...current,
                enterpriseOnly: !current.enterpriseOnly,
                binaryOnly: current.enterpriseOnly ? current.binaryOnly : false,
              }))
            }
          >
            Enterprise AI{filters.enterpriseOnly ? " · on" : ""}
          </button>
          <button
            type="button"
            className="binary-toggle"
            aria-pressed={filters.binaryOnly}
            onClick={() =>
              setFilters((current) => ({
                ...current,
                binaryOnly: !current.binaryOnly,
                enterpriseOnly: current.binaryOnly ? current.enterpriseOnly : false,
              }))
            }
          >
            Binary Bets{filters.binaryOnly ? " · on" : ""}
          </button>
          <button
            type="button"
            className="warn-toggle"
            aria-pressed={filters.earlyWarningOnly}
            onClick={() => setFilters((current) => ({ ...current, earlyWarningOnly: !current.earlyWarningOnly }))}
          >
            Early warning{filters.earlyWarningOnly ? " · on" : ""}
          </button>
          <button type="button" className="filter-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}>
            Filters{filtersActive(filters) ? " · on" : ""}
          </button>
          <button
            type="button"
            className="theme"
            aria-pressed={theme === "dark"}
            onClick={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
          >
            {theme === "dark" ? "Dark mode" : "Light mode"}
          </button>
        </div>
      </header>
      <p className="tally">
        {filtered.length} of {items.length} items
        {filtersActive(filters) ? " match the filters" : ""}. Figures are only the ones written in the news file.
      </p>
      <Filters
        items={items}
        value={filters}
        onChange={setFilters}
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
      />
      <div className="body">
        <main id="view-panel" role="tabpanel" aria-labelledby={`tab-${view}`}>
          {view === "calendar" ? (
            <CalendarView
              items={filtered}
              year={month.year}
              month={month.month}
              today={today}
              selectedDay={selectedDay}
              onSelectDay={setSelectedDay}
              onMonth={(year, next) => setMonth({ year, month: next })}
              onOpen={openItem}
            />
          ) : null}
          {view === "list" ? <ListView items={filtered} onOpen={openItem} /> : null}
          {view === "ticker" ? (
            <TickerView
              items={items}
              filtered={filtered}
              ticker={ticker}
              onTicker={setTicker}
              onOpen={openItem}
              onStory={STOCK_BY_TICKER.has(ticker) ? () => openStock(ticker) : undefined}
            />
          ) : null}
          {view === "stocks" ? (
            <StocksView
              items={items}
              stock={stock}
              today={today}
              onStock={openStock}
              onOpen={openItem}
              onChart={openTicker}
            />
          ) : null}
          {view === "connections" ? (
            <ConnectionsView items={filtered} byId={byId} selectedId={selectedId} onOpen={openItem} />
          ) : null}
          {view === "enterprise" ? (
            <EnterpriseView
              items={filtered}
              companies={companies}
              section={initialSection}
              today={today}
              onOpen={openItem}
            />
          ) : null}
          {view === "pharma" ? (
            <PharmaView
              section={initialPharma}
              items={items}
              filtered={filtered}
              binaryItems={binaryItems}
              byId={byId}
              selectedId={selectedId}
              today={today}
              onOpen={openItem}
            />
          ) : null}
        </main>
        <UpcomingPanel
          items={filtered}
          today={today}
          open={upcomingOpen}
          onToggle={() => setUpcomingOpen((open) => !open)}
          onOpen={openItem}
        />
      </div>
      <DetailDialog
        item={selected}
        byId={byId}
        visibleIds={visibleIds}
        onClose={() => setSelectedId(null)}
        onOpen={openItem}
        onTicker={openTicker}
      />
    </div>
  );
}
