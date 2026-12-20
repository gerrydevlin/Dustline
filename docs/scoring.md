# Dustline — Scoring

Each of the five items is worth **1,000 points**, for a daily maximum of
**5,000**. The curve is *era-aware*: being 50 years off on a Bronze Age
item is a genuinely good guess, while being 50 years off on a 1960 photo
is not — so the same absolute error earns very different scores depending
on how old the item is.

## Formula

For an item with actual year `actual`, a guess `guess`, and difficulty
`d` (1–3):

```
coord(y)  = y        if y > 0        (CE)
            y + 1    if y < 0        (BCE: -44 = 44 BCE → coord -43)
            0.5      if y = 0        (guess only; see "Year zero" below)

err       = |coord(guess) − coord(actual)|          (error in years)
age       = max(25, 2026 − coord(actual))           (item age, floored)
T         = min(170, 8 + 2.5 × √age) × factor(d)    (tolerance, in years)
factor(d) = 0.85 (difficulty 1) · 1.00 (difficulty 2) · 1.20 (difficulty 3)

score     = min(1000, round( 950 × e^(−err/T)  +  50 × e^(−err/5) ))
```

Implemented as `scoreGuess(actualYear, guessYear, difficulty)` /
`scoreDetail(...)` in `js/game-logic.js`. The reference year is fixed at
2026 (the game's epoch year) so a score never drifts as the calendar
moves — a Daily #1 score means the same thing forever.

## Rationale

- **Exponential decay in error.** Score falls smoothly with no cliffs:
  every additional year of error costs a little less than the previous
  one. There is no "close enough" threshold to game.
- **Tolerance grows with √age.** Doubling an item's age widens the
  tolerance `T` by about 41%. That matches how historical knowledge
  actually works: we date recent events to the year, medieval ones to
  the decade, ancient ones to the century. `T` is the error at which
  the base term falls to ~37% of its maximum.
- **Age floor (25 years) and tolerance cap (170 years).** Very recent
  items aren't impossibly strict (a 2024 item is scored like a 2001
  item), and deep-antiquity items don't become free points.
- **Difficulty factor.** An easy item should be pinpointed, so its
  tolerance narrows by 15%; a hard item gets 20% more slack. Example:
  guessing 1925 for a 1900 item scores **421 / 475 / 533** at
  difficulty 1 / 2 / 3.
- **Bullseye bonus.** The second term is worth up to +50 points,
  decaying over a 5-year scale (+50 exact, +41 off by one, +34 off by
  two, +18 off by five). It makes the exact year — and near-exact
  guesses — feel special without creating a cliff: exact is always
  1,000, and off-by-one on a modern item still scores in the low 900s.

Playtesting found modern near-misses too harsh, so the curve was
softened twice: tolerance went from `4 + 1.8√age` (cap 150, bullseye
scale 2 years) to `8 + 2.5√age` (cap 170, bullseye scale 5 years).
Off by 10 on a 2000 item went 445 → 593; off by 25 went 143 → 285
(right-era credit). Exact remains 1,000 and a wild guess still
scores ~0 (off by 500 on a 1000 BCE item: 31).

## Worked examples

Scores at difficulty 2 (the baseline), by item year and error in years.
These values are generated from the code and locked in by
`tests/logic.test.js`.

| Item year | Tolerance T | Off by 1 | 5 | 10 | 25 | 50 | 100 | 500 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1200 BCE | 150.0 | 985 | 937 | 895 | 804 | 681 | 488 | 34 |
| 800 CE | 95.5 | 981 | 920 | 862 | 732 | 563 | 334 | 5 |
| 1500 CE | 65.3 | 977 | 898 | 822 | 648 | 442 | 206 | 0 |
| 1900 CE | 36.1 | 965 | 845 | 727 | 475 | 237 | 59 | 0 |
| 2000 CE | 20.7 | 946 | 765 | 593 | 285 | 85 | 8 | 0 |

Reading the table: off by 50 earns 681 for a 1200 BCE item but only 85
for a 2000 item. Off by 10 is a strong guess in any era (593–895).
Pinpointing an ancient item within a century (488) beats missing a
modern one by 25 years (285) — which is the point.

## Emoji bands (per item)

Used in the spoiler-free share text. 🎯 is era-aware like everything
else: off by 1 in 2000 (946) and off by 5 in 1200 BCE (937) both earn
it; an exact year always does.

| Score | Emoji | Meaning |
|---:|:---:|---|
| 900–1000 | 🎯 | Bullseye (exact or near-exact for the era) |
| 700–899 | 🟩 | Close |
| 450–699 | 🟨 | In the neighborhood |
| 225–449 | 🟧 | Right era, wrong spot |
| 75–224 | 🟥 | Far off |
| 0–74 | ⬛ | Wrong millennium energy |

## Verdict bands (daily total, out of 5,000)

| Total | Verdict |
|---:|---|
| 4500–5000 | Master Chronologist |
| 4000–4499 | Historian |
| 3200–3999 | Archivist |
| 2400–3199 | Time Tourist |
| 1500–2399 | Casual Guesser |
| 750–1499 | Lost in Time |
| 0–749 | Before the Calendar |

## Year zero and BCE

Years are signed integers: negative means BCE (`-44` is 44 BCE). There
is no year 0 in the historical calendar — 1 BCE is followed directly by
1 CE — and the dataset must never contain year 0 (`scoreGuess` throws
if it does). Internally, years are mapped onto a continuous timeline
(astronomical numbering: 1 BCE → 0, 44 BCE → −43) before errors are
computed, so the gap between 1 BCE and 1 CE is exactly one year, and
44 BCE to 44 CE is 87 years, not 88.

A guessing slider may pass through 0; the frontend should ideally skip
it (step from −1 straight to 1). If a guess of 0 is submitted anyway,
the logic treats it as the midpoint between 1 BCE and 1 CE — half a
year from each, never exact — rather than crashing or silently
pretending year 0 exists.
