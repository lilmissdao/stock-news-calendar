import assert from "node:assert/strict";
import { badgePoints, chopAt, gradeTrip, openUnix, type Tape } from "./tempo";

// A rising tape with a dip at 20–25s, then a fall from 70s.
const up: number[] = [];
for (let s = 0; s < 300; s += 1) up.push(50 + (s < 20 ? s * 0.01 : s < 26 ? 0.2 - (s - 20) * 0.02 : s < 70 ? 0.08 + (s - 26) * 0.01 : 0.52 - (s - 70) * 0.01));
const tape: Tape = { TQQQ: up, SQQQ: up.map((v) => 100 - v) };

// Bought the dip, sold near the top: good wait, rode it.
let badges = gradeTrip({ ticker: "TQQQ", shares: 100, inAt: 25, inPx: up[25], outAt: 69, outPx: up[69] }, tape);
assert.deepEqual(badges.map((b) => b.tag), ["good", "rode"]);
assert.equal(badgePoints(badges), 20);

// Bought after a 10-second run: chased. Sold with the move still going: left money.
badges = gradeTrip({ ticker: "TQQQ", shares: 100, inAt: 19, inPx: up[19], outAt: 40, outPx: up[40] }, tape);
assert.equal(badges[0].tag, "chased");
assert.equal(badges[1].tag, "left");

// Bought near the top and held the fall for a minute: hoped.
badges = gradeTrip({ ticker: "TQQQ", shares: 100, inAt: 68, inPx: up[68], outAt: 140, outPx: up[140] }, tape);
assert.equal(badges.find((b) => b.kind === "cut")?.tag, "hoped");
// ...but out within 10 seconds is cut fast.
badges = gradeTrip({ ticker: "TQQQ", shares: 100, inAt: 68, inPx: up[68], outAt: 78, outPx: up[78] }, tape);
assert.equal(badges.find((b) => b.kind === "cut")?.tag, "fast");

// Chop: a flat tape for three minutes is chop; the rising tape isn't.
const flat = Array.from({ length: 400 }, (_, s) => 50 + (s % 4) * 0.01);
assert.equal(chopAt(flat, 300), true);
assert.equal(chopAt(up, 60), false);

// 9:30 ET: 13:30 UTC in daylight time, 14:30 in standard time.
assert.equal(new Date(openUnix("2026-10-27") * 1000).toISOString(), "2026-10-27T13:30:00.000Z");
assert.equal(new Date(openUnix("2026-12-01") * 1000).toISOString(), "2026-12-01T14:30:00.000Z");
console.log("tempo ok");
