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

## "Dec 2 version"

- **Commit:** `0770f73` on `main` ("Practice: Back & forth 0 adds no movement; save the 'Dec 1 version'"), Dec 2, 2026.
- **What it is:** the movement with two dials, before the "intent" (pressure, levels, carry-over) model was added.
  - **Back & forth** (0–100, default 25, saved as `snc-practice-backforth:v3`): how often the price turns around
    inside a candle. 0 adds nothing: the price goes straight to the candle's real opposite wick, its far extreme and its
    close. Pullbacks are sized to the candle (`swingShare` of its range, never under 2¢). Stops: 0 / 25 / 50 / 75 / 100
    measured 1.5 / 2.3 / 7.2 / 14.2 / 26.6 reversals of 2¢+ a candle (real tape about 12).
  - **Chop** (0–100, default 60, saved as `snc-practice-chop:v3`): the price holds, then steps to where the path has
    got to, at an uneven pace (no added noise, so no bouncing in place). 0 is a smooth glide.
- **Settings in `TAPE` / `CHOP_STOPS`:** see `lib/practice-path.ts` at that commit (`setChop`, `setRough`).
- **To restore:** `git show 0770f73:lib/practice-path.ts` and `git show 0770f73:components/PracticeApp.tsx` (the dials),
  keeping everything else added since.

## "Dec 3 version"

- **Commit:** `cde0fcf` on `main` ("Practice: default Chop to 100, holds capped at about a second"), Dec 3, 2026.
- **What it is:** the dials plus the "intent" model (pushes into new territory run faster; impulse 1.8, staircases,
  dips tied to the Back & forth dial), with a steadier pace at low Back & forth, a minimum pace at 25 and 50, and
  holds capped at about a second.
  - **Back & forth** default 25, **Chop** default 100 (saved as `snc-practice-backforth:v4` / `snc-practice-chop:v4`).
  - Real tape days ignore the dials (fixed 75 / 0 after 10:00, dials greyed out).
  - Measured: reversals of 2¢+ a candle at 0 / 25 / 50 / 75 / 100 = 1.5 / 4.0 / 8.1 / 14.3 / 26.8; longest stop
    per candle about 2–3s typical.
- **Replaced on Dec 3** by the Dec 1 movement with the dials removed (the user asked to go back to the Dec 1 version).
- **To restore:** `git show cde0fcf:lib/practice-path.ts`, `git show cde0fcf:lib/practice-behavior.test.ts` (the
  Back & forth 0 test) and the dial parts of `git show cde0fcf:components/PracticeApp.tsx` (`CHOP_KEY`, `ROUGH_KEY`,
  the `chop` / `rough` state, the `realDay` block before `liveQuote`, and the two sliders), keeping everything else
  added since.

## Current (Dec 3, after the Dec 3 version): "middle"

- The Dec 1 movement, no dials, with less back and forth: `trim: 0.4` (was 0.6) and `earlyWobble: 0.4` (was 0.7).
- Measured: reversals of 2¢+ / 5¢+ / 10¢+ a candle = 4.6 / 2.4 / 1.0 in 9:31–10:00 (Dec 1: 6.7 / 3.4 / 1.1) and
  3.9 / 1.6 / 0.5 after 10:00 (Dec 1: 5.7 / 2.3 / 0.6); longest stop per candle about 2s typical.
- **To go back to the plain Dec 1 version:** set `trim` back to 0.6 and `earlyWobble` back to 0.7.
