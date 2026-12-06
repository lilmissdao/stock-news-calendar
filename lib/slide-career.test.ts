import assert from "node:assert/strict";
import { currentWeek, dealWeek, swapDay, finishDay, monthSummaries, newCareer, playing, skipDay, startDay, weekDone, weekSummary } from "./slide-career";

const dates = Array.from({ length: 30 }, (_, i) => `2026-01-${String(i + 1).padStart(2, "0")}`);
let seed = 1;
const rng = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

let c = dealWeek(newCareer(), dates, rng);
assert.equal(c.balance, 30000);
assert.equal(currentWeek(c)?.days.length, 5);
assert.equal(new Set(currentWeek(c)?.days.map((d) => d.date)).size, 5);

// Play day 3 first, skip day 1, then play the rest: the balance carries over.
c = startDay(c, 0, 2);
assert.deepEqual(playing(c), { week: 0, slot: 2 });
c = finishDay(c, 0, 2, 30300, 2);
assert.equal(c.balance, 30300);
c = skipDay(c, 0, 0);
c = startDay(c, 0, 1);
assert.equal(currentWeek(c)?.days[1].startBalance, 30300);
c = finishDay(c, 0, 1, 30000, 1);
c = startDay(c, 0, 3);
c = finishDay(c, 0, 3, 30600, 3);
assert.equal(weekDone(currentWeek(c)!), false);
c = skipDay(c, 0, 4);
assert.equal(weekDone(currentWeek(c)!), true);
const w = weekSummary(currentWeek(c)!);
assert.equal(w.pl, 600);
assert.equal(w.played, 3);
assert.equal(w.skipped, 2);
assert.equal(w.wins, 2);
assert.equal(w.goalDays, 2);
assert.equal(w.trades, 6);
assert.equal(w.best?.endBalance, 30600);

// New weeks deal unplayed days and start from the carried balance; 4 weeks make a month.
for (let k = 1; k < 4; k += 1) {
  c = dealWeek(c, dates, rng);
  assert.equal(currentWeek(c)?.startBalance, c.balance);
  for (let s = 0; s < 5; s += 1) c = skipDay(c, k, s);
}
const used = c.weeks.flatMap((x) => x.days.map((d) => d.date));
assert.equal(new Set(used).size, 20);
const months = monthSummaries(c);
assert.equal(months.length, 1);
assert.ok(months[0].complete);
assert.equal(months[0].endBalance, 30600);
assert.equal(months[0].pl, 600);
// Swapping a day gives one not dealt before, ready to play.
{
  const before = new Set(c.weeks.flatMap((x) => x.days.map((d) => d.date)));
  let d = dealWeek(c, dates, rng);
  const k = d.weeks.length - 1;
  d = startDay(d, k, 2);
  const old = d.weeks[k].days[2].date;
  d = swapDay(d, k, 2, dates, rng);
  const now = d.weeks[k].days[2];
  assert.notEqual(now.date, old);
  assert.equal(now.status, "new");
  assert.ok(!before.has(now.date));
  assert.equal(new Set(d.weeks[k].days.map((x) => x.date)).size, 5);
}
console.log("slide career ok");
