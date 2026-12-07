import assert from "node:assert/strict";
import { journalReport, markShares, markSigned, normalizeJournal, type Journal } from "./slide-journal";

const j1: Journal = {
  notes: "Jumped in early",
  checks: { wait: "no", ride: "yes", patience: "yes" },
  marks: [
    { id: "a", item: "wait", sym: "TQQQ", t1: 0, p1: 50, t2: 60, p2: 49.5, effect: "cost" }, // 1%
    { id: "b", item: "ride", sym: "TQQQ", t1: 0, p1: 50, t2: 60, p2: 50.25, effect: "gain" }, // 0.5%
  ],
};
const j2: Journal = { notes: "", checks: { wait: "no" }, marks: [{ id: "c", item: "wait", sym: "SQQQ", t1: 0, p1: 40, t2: 60, p2: 40.8, effect: "cost" }] }; // 2%
const r = journalReport([
  { date: "d1", startBalance: 30000, journal: j1 },
  { date: "d2", startBalance: 31000, journal: j2 },
  { date: "d3", startBalance: 31000 },
]);
const wait = r.rows.find((x) => x.id === "wait")!;
assert.equal(wait.yes, 0);
assert.equal(wait.no, 2);
assert.equal(wait.followed, 0);
assert.ok(Math.abs(wait.cost - 3) < 1e-9);
assert.ok(Math.abs(wait.costUsd - (300 + 620)) < 1e-6);
const ride = r.rows.find((x) => x.id === "ride")!;
assert.ok(Math.abs(ride.gainUsd - 150) < 1e-6);
assert.equal(r.journaled, 2);
assert.ok(Math.abs(r.netPct - (0.5 - 3)) < 1e-9);
assert.ok(markSigned(j1.marks[0]) < 0);
// Older habits: panic folds into "let candle close", reversal into "cut losers fast"; removed ones wait for a cause.
{
  const old: Journal = {
    notes: "",
    checks: { nopanic: "yes", ride: "no", reversal: "no", size: "no", target: "yes" },
    marks: [
      { id: "p", item: "nopanic", sym: "TQQQ", t1: 0, p1: 50, t2: 60, p2: 50.5, effect: "gain" },
      { id: "q", item: "size", sym: "TQQQ", t1: 0, p1: 50, t2: 60, p2: 49.5, effect: "cost" },
    ],
  };
  const n = normalizeJournal(old);
  assert.deepEqual(n.checks, { ride: "no", stop: "no", target: "yes" });
  assert.equal(n.marks[0].item, "ride");
  assert.equal(n.marks[0].effect, "cost");
  assert.equal(n.marks[1].item, "");
  // The mark with no cause still counts once in the total, and in no habit row.
  const rr = journalReport([{ date: "d", startBalance: 10000, journal: old }]);
  // The panic gain moved under "let candle close", answered No, so it now counts as a cost: −1% −1%.
  assert.ok(Math.abs(rr.netPct - -2) < 1e-9);
  assert.equal(rr.rows.reduce((a, x) => a + x.marks, 0), 1);
}
// Sign follows the answer: a mark on a habit you followed is what it saved, even if drawn as a cost.
{
  const j: Journal = { notes: "", checks: { patience: "yes" }, marks: [{ id: "r", item: "patience", sym: "TQQQ", t1: 0, p1: 50, t2: 60, p2: 49.4, effect: "cost" }] };
  assert.equal(normalizeJournal(j).marks[0].effect, "gain");
  const rr = journalReport([{ date: "d", startBalance: 30000, journal: j }]);
  assert.ok(rr.netPct > 0);
  assert.ok(Math.abs(rr.rows.find((x) => x.id === "patience")!.gainUsd - 360) < 1e-6);
}
// The same drop marked on two habits counts once (the bigger size), split evenly between them.
{
  const j: Journal = {
    notes: "",
    checks: { ride: "no", stop: "no" },
    marks: [
      { id: "x", item: "ride", sym: "TQQQ", t1: 100, p1: 52.2, t2: 200, p2: 51.41, effect: "cost" }, // 1.51%
      { id: "y", item: "stop", sym: "TQQQ", t1: 90, p1: 52.25, t2: 210, p2: 51.42, effect: "cost" }, // 1.59%
      { id: "z", item: "stop", sym: "TQQQ", t1: 900, p1: 52.2, t2: 1000, p2: 51.44, effect: "cost" }, // later, separate
    ],
  };
  const sh = markShares(j.marks);
  assert.ok(Math.abs(sh.get("x")!.pct - sh.get("y")!.pct) < 1e-9);
  assert.deepEqual(sh.get("x")!.shared, ["stop"]);
  assert.equal(sh.get("z")!.shared.length, 0);
  const rr = journalReport([{ date: "d", startBalance: 30000, journal: j }]);
  const big = (1 - 51.42 / 52.25) * 100;
  const z = (1 - 51.44 / 52.2) * 100;
  assert.ok(Math.abs(rr.netPct - -(big + z)) < 1e-9, "the shared move counts once");
  assert.ok(Math.abs(rr.rows.find((x) => x.id === "ride")!.cost - big / 2) < 1e-9);
}
// Followed the habit but it still cost: a flipped mark on a Yes counts as a cost, shown as paid while following.
{
  const j: Journal = { notes: "", checks: { stop: "yes" }, marks: [{ id: "f", item: "stop", sym: "TQQQ", t1: 0, p1: 50, t2: 60, p2: 49.5, effect: "gain", flip: true }] };
  assert.equal(normalizeJournal(j).marks[0].effect, "cost");
  const rr = journalReport([{ date: "d", startBalance: 30000, journal: j }]);
  const row = rr.rows.find((x) => x.id === "stop")!;
  assert.ok(Math.abs(row.costUsd - 300) < 1e-6 && Math.abs(row.paidUsd - 300) < 1e-6);
  assert.equal(row.followed, 100);
  assert.ok(rr.netPct < 0);
}
// Linked by hand: counted once even when drawn apart; "solo" keeps an overlapping mark separate.
{
  const a = { id: "a", item: "ride", sym: "TQQQ" as const, t1: 0, p1: 50, t2: 60, p2: 49.5, effect: "cost" as const }; // 1%
  const b = { id: "b", item: "stop", sym: "TQQQ" as const, t1: 600, p1: 51, t2: 700, p2: 50.745, effect: "cost" as const, same: "a" }; // 0.5%
  const sh = markShares([a, b]);
  assert.ok(Math.abs(sh.get("a")!.pct - -0.5) < 1e-9 && Math.abs(sh.get("b")!.pct - -0.5) < 1e-9);
  const c = { ...a, id: "c", item: "stop", solo: true };
  assert.equal(markShares([a, c]).get("c")!.shared.length, 0);
}
console.log("slide journal ok");
