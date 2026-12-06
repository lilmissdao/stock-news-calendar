import assert from "node:assert/strict";
import { journalReport, markSigned, type Journal } from "./slide-journal";

const j1: Journal = {
  notes: "Jumped in early",
  checks: { wait: "no", ride: "yes", patience: "yes" },
  marks: [
    { id: "a", item: "wait", sym: "TQQQ", t1: 0, p1: 50, t2: 60, p2: 49.5, effect: "cost" }, // 1%
    { id: "b", item: "ride", sym: "TQQQ", t1: 0, p1: 50, t2: 60, p2: 50.25, effect: "gain" }, // 0.5%
  ],
};
const j2: Journal = { notes: "", checks: { wait: "yes" }, marks: [{ id: "c", item: "wait", sym: "SQQQ", t1: 0, p1: 40, t2: 60, p2: 40.8, effect: "cost" }] }; // 2%
const r = journalReport([
  { date: "d1", startBalance: 30000, journal: j1 },
  { date: "d2", startBalance: 31000, journal: j2 },
  { date: "d3", startBalance: 31000 },
]);
const wait = r.rows.find((x) => x.id === "wait")!;
assert.equal(wait.yes, 1);
assert.equal(wait.no, 1);
assert.equal(wait.followed, 50);
assert.ok(Math.abs(wait.cost - 3) < 1e-9);
assert.ok(Math.abs(wait.costUsd - (300 + 620)) < 1e-6);
const ride = r.rows.find((x) => x.id === "ride")!;
assert.ok(Math.abs(ride.gainUsd - 150) < 1e-6);
assert.equal(r.journaled, 2);
assert.ok(Math.abs(r.netPct - (0.5 - 3)) < 1e-9);
assert.ok(markSigned(j1.marks[0]) < 0);
console.log("slide journal ok");
