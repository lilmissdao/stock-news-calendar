# Practice game: saved versions of the in-candle movement

Named versions of how the price moves inside each simulated candle in the practice game (`lib/practice-path.ts`),
so the game can be put back to one of them on request. Restoring a version means restoring the movement code and
settings in `lib/practice-path.ts` (and the tests that encode them in `lib/practice-behavior.test.ts`) from that
commit, while keeping everything added since (Tempo, the cheat sheet, chart orders and so on).

## "Dec 1 version"

- **Commit:** `170481d` on `main` ("Practice: back and forth again, a little choppier than before"), Dec 2, 2026.
- **What it is:** the movement just before the Back & forth and Chop dials were added. One fixed setting, no dials.
- **Settings in `TAPE`:** `trim: 0.6`, `openingTrim: 0.72`, `minSpeed: 0.006`, `swing: 0.055` (absolute dollars),
  `pullback: [0.02, 0.05, 0.2, 0.5, 0.7]`, `earlyWobble: 0.7`; pullback pieces split with
  `0.12 - Math.log(1 - rng() * 0.999)` weights; pullbacks per stretch planned before the stretch is timed.
- **How it measured (9:30–10:00, simulated days):** reversals per candle of 2¢+ / 5¢+ / 10¢+ = 6.6 / 3.1 / 1.1
  (later candles 5.5 / 2.2 / 0.6); about 1.7 color flips a candle; opposite wick first 89%; about 70% of the real
  tape's speed; no speed bursts; pauses under about a second.
- **To restore:** `git show 170481d:lib/practice-path.ts` for the movement code, and remove the dials from
  `components/PracticeApp.tsx` (Back & forth and Chop sliders) if the dials should go too.
