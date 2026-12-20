# Dustline

A daily history game. Five cards from the archive — an event, a photograph,
a quotation — and one job: name the year.

Plain HTML/CSS/JS, no build step. Hosted on GitHub Pages.

## How to play

- Each day brings the same five cards for everyone, until midnight Eastern.
- Read the card, then slide along the timeline or type a year (BCE or CE)
  and confirm. One guess per card; confirming locks it. Pinch the
  timeline (or scroll over it, double-click, or use the + button) to
  zoom into a stretch of years — down to a single decade — for fine
  tuning; drag the year labels to pan a zoomed window, Reset to zoom out.
- Closer years earn more — up to 1,000 points a card, 5,000 for the set.
  The reveal tells you the correct year, how far off you were, and the
  story behind the card, with its source.
- Finish the daily to keep your streak. Practice sets are unlimited
  and never affect your streak: pick a play mode (Mixed, Pictures,
  Events, or Quotes) and optionally an era. Practice always leaves
  out today's five daily cards. The daily itself always stays mixed.

Daily #1 is **December 16, 2026**; the set rolls over at midnight
America/New_York. Each daily mixes events, photographs, and quotations
(at least one of each on ~99% of days; average mix ≈2.6 events /
1.2 photos / 1.3 quotes, reflecting the archive's composition) and
2 easy / 2 medium / 1 hard cards. No card repeats within 30 days.

## Scoring

Exact year = 1,000. Points decay exponentially with years missed, but
the decay scale grows with the card's age — being 50 years off on a
1200 BCE card (681 points) is a much better guess than 50 years off on
a year-2000 card (85 points). Harder cards decay slightly slower.
Formula and worked examples: [docs/scoring.md](docs/scoring.md).

## The archive

320 cards: 160 events, 80 photographs, 80 quotations, spanning
3000 BCE to 2024 across Ancient (47), Medieval (41), Early Modern (48),
Modern (102), and Contemporary (82) eras. Every card carries a source
link shown at reveal. Quotations were checked against sourced
references; famous misattributions were excluded where identified, and approximate or
traditional dates are flagged in the card's blurb. Photographs are
public-domain or CC-BY only (some photographs are public domain in the US/Canada; see each card's Commons page for jurisdiction notes), with credit and licence recorded
per card and shown at reveal. Editing `data/library.json` reshuffles
daily draws — freeze it per season.

## Running it locally

Any static file server works:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Opening `index.html` as a `file://` URL will not work — the game fetches
`data/library.json`, which browsers block from local files.

Frontend tests (fake-DOM smoke test against a 12-card fixture):

```sh
node tests/dom-smoke.mjs
node tests/logic.test.js
node tests/validate-library.js
```

## Publishing on GitHub Pages

1. Push this repository to GitHub.
2. In the repo, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to
   **Deploy from a branch**, branch **`main`**, folder **`/ (root)`**.
4. Save. The game appears at `https://<username>.github.io/<repo>/`
   within a minute or two.

The empty `.nojekyll` file at the root tells Pages to serve the files
as-is, with no Jekyll processing.

## A note on streaks

Progress, results, and streaks are stored in your browser's
`localStorage` — there is no account and no server. That means:

- They live on **this device and this browser only**; a new phone or a
  different browser starts fresh.
- Clearing site data erases your streak and history.
- Private/incognito windows may not persist anything between visits.

## Project layout

```
index.html          page shell and screens
css/styles.css      archival catalogue-card styling
js/app.js           frontend: screens, input, persistence
js/game-logic.js    game rules: daily draw, scoring, streaks, share text
data/library.json   the card archive (merged from data/parts/*.json)
docs/frontend-api.md  the contract between frontend and game logic
tests/              fixture library, stub logic, DOM smoke test
```
