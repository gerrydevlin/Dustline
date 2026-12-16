# Frontend ↔ game-logic API

The frontend (`index.html`, `css/styles.css`, `js/app.js`) was built in
parallel with `js/game-logic.js`, then reconciled against the landed file.
This document records the contract as implemented. `app.js` keeps a thin
adapter with a few alias fallbacks, but the primary names below are what
it calls on `window.DustlineLogic`.

## Data

`app.js` fetches `data/library.json` (`cache: 'no-cache'`). Accepted shapes:
a bare array of items, or `{ "items": [...] }` (the array is what gets
passed to the logic, which requires a non-empty array). Items failing
frontend validation — missing `id`, empty `prompt`, non-integer or zero
`year`, unknown `type`, `difficulty` outside 1–3 — are dropped before any
draw, because the logic throws on those; fewer than 5 valid items shows
the graceful error banner. A missing/unreachable file also shows that
banner with a retry button — the page never blanks.

Item schema as consumed:

```json
{
  "id": "unique-id",
  "type": "event | photo | quote",
  "prompt": "Event description, photo caption, or the quoted words",
  "year": -44,
  "era": "Ancient",
  "difficulty": 2,
  "blurb": "Shown on the reveal.",
  "source": { "name": "Wikipedia", "url": "https://…" },
  "imageUrl": "photo only",
  "license": "photo only, shown on reveal",
  "credit": "photo only, shown on reveal",
  "attribution": "quote only",
  "showAttribution": "quote only, boolean"
}
```

Conventions the frontend relies on:

- **Negative year = BCE** (`-44` displays as "44 BCE"); positive = CE.
  Year 0 does not exist: guesses skip it, and the dataset must not use it.
- Guessable range is **−3000 … 2026**. Items outside it can never be
  guessed exactly.
- `showAttribution: true` shows the quote's attribution during guessing
  (a deliberate hint); `false`/absent hides it until the reveal. The
  attribution is always shown on the reveal.
- `era` (dataset label) is displayed during guessing **only in practice**;
  the daily never shows it before the reveal. The practice era *filter*
  uses the logic's era keys (`ancient`, `medieval`, `early-modern`,
  `modern`, `contemporary`, derived from year), not dataset strings, so
  filter and draw cannot disagree. Dataset era labels should stay aligned
  with the logic labels (Ancient / Medieval / Early Modern / Modern /
  Contemporary) so the practice hint matches the filter the player picked.
- `difficulty` is not displayed anywhere (it would hint at obscurity),
  but it is passed to scoring.
- Optional `alt` / `imageAlt` on photos is used as the image alt text.
  Without it the alt is empty and the caption carries the clue — dataset
  authors should add real alt text when they can.
- `source.url` must start with `http://` or `https://` to render as a
  link; otherwise only the source name is shown. A photo that fails to
  load is replaced with a note to guess from the caption.

## Logic functions called

```js
window.DustlineLogic = {
  todayET(),                        // -> "YYYY-MM-DD" in America/New_York
  dailyNumberForDate(dateStr),      // -> integer; Daily #1 = 2026-12-16,
                                    //    <= 0 before launch (see below)
  dateStrForDailyNumber(1),         // -> epoch date, for pre-launch copy
  ERAS,                             // [{key, label, minYear, maxYear}, ...]
  eraForYear(year),                 // -> era key (practice hint fallback)
  dailyDrawForDate(library, dateStr), // -> array of 5 items; throws if the
                                    //    difficulty pools are too small
  practiceDraw(library, options),   // options: {era?, type?, count: 5, seed}
                                    //    era/type keys omitted for "all"
                                    //    (logic throws on unknown values);
                                    //    returns < 5 if the filtered pool
                                    //    is smaller — frontend explains
  scoreDetail(actualYear, guessYear, difficulty),
                                    // -> {score, errorYears, exact, emoji}
  emojiForScore(points),            // -> string, e.g. "🎯"
  verdictForTotal(total),           // -> string, e.g. "Master Chronologist"
  defaultStats(),                   // -> fresh stats object (shape below)
  recordCompletion(stats, dateStr, total),
                                    // -> NEW stats; owns streak + counters;
                                    //    idempotent for a repeated date
  effectiveStreak(stats, todayStr), // -> streak to display today
  buildShareText({dailyNumber, totalScore, itemScores, streak, url})
                                    // -> spoiler-free share string
};
```

Draw/score calls are wrapped in try/catch: a throw becomes the frontend's
error state, never a blank page. The share `url` is the page URL with
query/hash stripped.

### Pre-launch

Daily #1 is 2026-12-16 (logic epoch). Before that,
`dailyNumberForDate(today)` is ≤ 0 and `dailyDrawForDate` would throw, so
the frontend disables the daily button, names the opening date, and leaves
practice open. No frontend change is needed at launch.

### Ownership split

- **Logic owns**: daily/practice draws, scoring, verdict, emoji, share
  text, era definitions, and all stats arithmetic.
- **Frontend owns**: screens, input, and persistence. It stores the stats
  object verbatim and **never increments counters itself** when
  `recordCompletion` is present (that would double-count).
  `recordCompletion` is called exactly once per completed daily, guarded
  by a persisted `counted` flag; its same-date idempotence is a second
  safety net.
- Fallbacks exist only so a missing/renamed helper degrades gracefully
  (equivalent streak bookkeeping, omitted verdict/emoji, plain share
  formatting, ET date formatting). Missing draw/score functions, or a
  missing `window.DustlineLogic` entirely, show a named error banner
  instead of invented rules.

## Persistence (localStorage, frontend-owned)

| Key | Contents |
| --- | --- |
| `dustline.v1.daily.<YYYY-MM-DD>` | `{mode, date, dailyNumber, itemIds, guesses:[{itemId, guessYear, correctYear, points, offBy}], index, phase: guess\|reveal\|complete, counted}` |
| `dustline.v1.practice` | same shape for the in-progress practice set |
| `dustline.v1.stats` | logic stats verbatim: `{lastPlayedDate, currentStreak, maxStreak, gamesPlayed, totalScore, bestScore}` |

Behavior: mid-game reload resumes at the current card (a confirmed guess
stays locked; resuming mid-reveal re-shows the reveal). A completed daily
reopens straight to its results — one attempt per day. Sessions store item
**ids** and re-resolve them against the loaded library, so a dataset edit
that removes an id invalidates that stored session rather than corrupting
it. Practice never writes stats. All storage access is try/catch-wrapped;
with storage unavailable the game still plays, it just doesn't persist.

## Guess input

- Slider position 0–1000 maps non-linearly to −3000…2026 in segments
  (0→−3000, 200→−500, 400→0, 600→1500, 800→1900, 1000→2026), giving recent
  centuries far more travel. Tick labels in `index.html` match these
  breakpoints.
- Numeric input + BCE/CE select stay in sync with the slider; year 0 is
  skipped. Each card starts at 1000 CE.
- Reveal "off by" uses the logic's `errorYears`, which counts correctly
  across the BCE/CE boundary (1 BCE → 1 CE is one year).
- `window.DustlineApp` exposes `formatYear`, `sliderToYear`,
  `yearToSlider`, `clampYear`, `msUntilMidnightET` for tests/debugging.

## Tests

- `tests/fixture-library.json` — 12 hand-checked items (4 per type, incl.
  BCE, canonical era labels) for frontend testing only.
- `tests/stub-logic.js` — test-only mirror of the logic API with simplified
  scoring and an epoch of *today* so Daily #1 is playable in tests on any
  date (override via `window.__DUSTLINE_STUB_EPOCH__` for pre-launch).
  **Not loaded by `index.html`**; do not ship it as the real logic.
- `node tests/dom-smoke.mjs` — fake-DOM smoke test (27 checks): full daily
  against the stub, sync/BCE input, share copy, reload-to-results,
  mid-game resume, practice start/abandon, narrow-filter, missing-file and
  missing-logic errors, pre-launch state, and a full exact practice set
  against the **real** `js/game-logic.js`.
