/*
 * Dustline logic tests. Run:  node tests/logic.test.js
 * Plain node:assert, no dependencies. Exits non-zero on any failure.
 */
'use strict';

const assert = require('node:assert/strict');
const L = require('../js/game-logic.js');

let testCount = 0;
let assertCount = 0;
const failures = [];

function test(name, fn) {
  testCount++;
  try {
    fn();
    console.log('ok   ' + name);
  } catch (err) {
    failures.push({ name, err });
    console.log('FAIL ' + name + '\n     ' + String(err && err.message).split('\n').join('\n     '));
  }
}
// Wrap assert so we can report how many assertions actually ran.
const a = {};
for (const key of Object.keys(assert)) {
  a[key] = (...args) => {
    assertCount++;
    return assert[key](...args);
  };
}

/* ------------------------------------------------------------------ */
/* Synthetic fixture library: all difficulties, types, and eras.       */
/* Deterministic construction (no RNG) so failures reproduce exactly.  */
/* ------------------------------------------------------------------ */

function makeFixture(sizes) {
  // sizes: {1: n, 2: n, 3: n}; types split 40% event / 40% photo / 20% quote.
  const eraRanges = [
    [-2500, -100], // ancient (BCE)
    [-99, 500], // ancient (CE)
    [501, 1500], // medieval
    [1501, 1800], // early modern
    [1801, 1945], // modern
    [1946, 2025] // contemporary
  ];
  const lib = [];
  let n = 0;
  for (const diff of [1, 2, 3]) {
    const total = sizes[diff];
    const counts = {
      event: Math.round(total * 0.4),
      photo: Math.round(total * 0.4)
    };
    counts.quote = total - counts.event - counts.photo;
    for (const type of ['event', 'photo', 'quote']) {
      for (let i = 0; i < counts[type]; i++) {
        const [lo, hi] = eraRanges[n % eraRanges.length];
        let year = lo + ((n * 37) % (hi - lo + 1));
        if (year === 0) year = 1;
        lib.push({
          id: `syn-d${diff}-${type}-${i}`,
          year,
          type,
          difficulty: diff,
          title: `Synthetic ${diff}/${type}/${i}`
        });
        n++;
      }
    }
  }
  return lib;
}

const library = makeFixture({ 1: 120, 2: 120, 3: 60 }); // 300 items

test('fixture covers all difficulties, types, eras', () => {
  a.equal(library.length, 300);
  for (const d of [1, 2, 3]) a.ok(library.some((i) => i.difficulty === d));
  for (const t of ['event', 'photo', 'quote']) a.ok(library.some((i) => i.type === t));
  const eras = new Set(library.map((i) => L.eraForYear(i.year)));
  a.deepEqual([...eras].sort(), ['ancient', 'contemporary', 'early-modern', 'medieval', 'modern']);
  a.ok(library.some((i) => i.year < 0), 'fixture includes BCE items');
});

/* ------------------------------------------------------------------ */
/* Epoch numbering + ET rollover                                       */
/* ------------------------------------------------------------------ */

test('epoch: 2026-12-16 is Daily #1', () => {
  a.equal(L.EPOCH_DATE, '2026-12-16');
  a.equal(L.dailyNumberForDate('2026-12-16'), 1);
  a.equal(L.dailyNumberForDate('2026-12-17'), 2);
  a.equal(L.dailyNumberForDate('2026-12-15'), 0);
  a.equal(L.dailyNumberForDate('2027-12-16'), 366); // exactly 365 days after Daily #1
  a.equal(L.dateStrForDailyNumber(1), '2026-12-16');
  a.equal(L.dateStrForDailyNumber(2), '2026-12-17');
  for (const n of [1, 16, 365, 366, 3650]) {
    a.equal(L.dailyNumberForDate(L.dateStrForDailyNumber(n)), n, 'round-trip #' + n);
  }
  a.throws(() => L.dailyNumberForDate('2026-02-30'), RangeError);
  a.throws(() => L.dailyNumberForDate('12/16/2026'), TypeError);
  a.throws(() => L.dateStrForDailyNumber(1.5), TypeError);
});

test('ET rollover: midnight America/New_York, EST and EDT', () => {
  // Winter (EST, UTC-5): 04:59:59Z is still Dec 15 in New York.
  a.equal(L.todayET(new Date('2026-12-16T04:59:59Z')), '2026-12-15');
  a.equal(L.todayET(new Date('2026-12-16T05:00:00Z')), '2026-12-16');
  a.equal(L.dailyNumberForInstant(new Date('2026-12-16T05:00:00Z')), 1);
  // Summer (EDT, UTC-4).
  a.equal(L.todayET(new Date('2027-07-01T03:59:59Z')), '2027-06-30');
  a.equal(L.todayET(new Date('2027-07-01T04:00:00Z')), '2027-07-01');
  // A player far ahead of ET (e.g. Tokyo morning) still gets the ET date.
  a.equal(L.todayET(new Date('2026-12-16T15:00:00Z')), '2026-12-16'); // Dec 17 00:00 JST
});

/* ------------------------------------------------------------------ */
/* RNG                                                                 */
/* ------------------------------------------------------------------ */

test('seeded RNG is deterministic and in [0,1)', () => {
  const r1 = L.seededRng('dustline|v1|day1');
  const r2 = L.seededRng('dustline|v1|day1');
  const r3 = L.seededRng('dustline|v1|day2');
  const seq1 = Array.from({ length: 100 }, () => r1());
  const seq2 = Array.from({ length: 100 }, () => r2());
  const seq3 = Array.from({ length: 100 }, () => r3());
  a.deepEqual(seq1, seq2);
  a.notDeepEqual(seq1, seq3);
  a.ok(seq1.every((x) => x >= 0 && x < 1));
  const mean = seq1.reduce((s, x) => s + x, 0) / seq1.length;
  a.ok(mean > 0.35 && mean < 0.65, 'roughly uniform, mean=' + mean);
  const shuffled = L.shuffle([1, 2, 3, 4, 5, 6, 7, 8], L.seededRng('s'));
  a.deepEqual([...shuffled].sort((x, y) => x - y), [1, 2, 3, 4, 5, 6, 7, 8]);
});

/* ------------------------------------------------------------------ */
/* Daily draw: determinism, mix, repeat gap (3650-day simulation)      */
/* ------------------------------------------------------------------ */

test('daily draw determinism: same date, same five, any input order', () => {
  const ids = (items) => items.map((i) => i.id);
  a.deepEqual(ids(L.dailyDraw(library, 1)), ids(L.dailyDraw(library, 1)));
  a.deepEqual(ids(L.dailyDrawForDate(library, '2027-03-04')), ids(L.dailyDraw(library, L.dailyNumberForDate('2027-03-04'))));
  // Reversed library array must not change the draw (pools sort by id).
  const reversed = [...library].reverse();
  a.deepEqual(ids(L.dailyDraw(reversed, 42)), ids(L.dailyDraw(library, 42)));
  // Different days (almost always) differ.
  a.notDeepEqual(ids(L.dailyDraw(library, 1)), ids(L.dailyDraw(library, 2)));
  // Five distinct items, original objects returned.
  const day1 = L.dailyDraw(library, 1);
  a.equal(day1.length, 5);
  a.equal(new Set(ids(day1)).size, 5);
  a.ok(day1.every((item) => library.includes(item)));
  a.throws(() => L.dailyDraw(library, 0), RangeError);
});

test('3650-day sim: difficulty mix exact, type mix on target, min repeat gap >= 30', () => {
  const seq = L.createDailySequence(library);
  const lastSeen = new Map();
  let minGap = Infinity;
  const minGapByDiff = { 1: Infinity, 2: Infinity, 3: Infinity };
  const typeTotals = { event: 0, photo: 0, quote: 0 };
  let atLeastOneEach = 0;
  let exactTarget = 0;
  const DAYS = 3650;
  for (let day = 1; day <= DAYS; day++) {
    const { dailyNumber, dateStr, items } = seq.next();
    a.equal(dailyNumber, day);
    a.equal(dateStr, L.dateStrForDailyNumber(day));
    a.equal(items.length, 5);
    a.equal(new Set(items.map((i) => i.id)).size, 5, 'no repeats within day ' + day);
    const dc = { 1: 0, 2: 0, 3: 0 };
    const tc = { event: 0, photo: 0, quote: 0 };
    for (const item of items) {
      dc[item.difficulty]++;
      tc[item.type]++;
      if (lastSeen.has(item.id)) {
        const gap = day - lastSeen.get(item.id);
        if (gap < minGap) minGap = gap;
        if (gap < minGapByDiff[item.difficulty]) minGapByDiff[item.difficulty] = gap;
      }
      lastSeen.set(item.id, day);
    }
    a.deepEqual(dc, { 1: 2, 2: 2, 3: 1 }, 'difficulty mix day ' + day);
    for (const t of Object.keys(tc)) typeTotals[t] += tc[t];
    if (tc.event >= 1 && tc.photo >= 1 && tc.quote >= 1) atLeastOneEach++;
    if (tc.event === 2 && tc.photo === 2 && tc.quote === 1) exactTarget++;
  }
  const avg = Object.fromEntries(Object.entries(typeTotals).map(([k, v]) => [k, v / DAYS]));
  console.log(
    `     sim: minGap=${minGap} byDiff=${JSON.stringify(minGapByDiff)} ` +
      `avgTypes=${JSON.stringify(Object.fromEntries(Object.entries(avg).map(([k, v]) => [k, +v.toFixed(3)])))} ` +
      `>=1each=${(100 * atLeastOneEach / DAYS).toFixed(1)}% exact2/2/1=${(100 * exactTarget / DAYS).toFixed(1)}%`
  );
  a.ok(minGap >= 30, 'min repeat gap ' + minGap + ' >= 30 days');
  a.ok(Math.abs(avg.event - 2) < 0.05, 'avg events ~2, got ' + avg.event);
  a.ok(Math.abs(avg.photo - 2) < 0.05, 'avg photos ~2, got ' + avg.photo);
  a.ok(Math.abs(avg.quote - 1) < 0.05, 'avg quotes ~1, got ' + avg.quote);
  a.ok(atLeastOneEach / DAYS > 0.95, 'at least one of each type on >95% of days');
  a.ok(exactTarget / DAYS > 0.45, 'exact 2/2/1 on a large share of days');
});

test('small pools: repeat gap degrades gracefully to near the maximum', () => {
  // Pool 60 @2/day: average cycle 30d, guaranteed min gap 27d.
  // Pool 30 @1/day: average cycle 30d, guaranteed min gap 27d.
  a.equal(L.guaranteedMinRepeatGapDays(120, 2), 30);
  a.equal(L.guaranteedMinRepeatGapDays(67, 2), 30);
  a.equal(L.guaranteedMinRepeatGapDays(60, 2), 27);
  a.equal(L.guaranteedMinRepeatGapDays(34, 1), 30);
  a.equal(L.guaranteedMinRepeatGapDays(30, 1), 27);
  a.equal(L.guaranteedMinRepeatGapDays(20, 2), 9);
  const small = makeFixture({ 1: 60, 2: 60, 3: 30 });
  const seq = L.createDailySequence(small);
  const lastSeen = new Map();
  let minGap = Infinity;
  for (let day = 1; day <= 3650; day++) {
    for (const item of seq.next().items) {
      if (lastSeen.has(item.id)) minGap = Math.min(minGap, day - lastSeen.get(item.id));
      lastSeen.set(item.id, day);
    }
  }
  console.log('     small-pool sim: minGap=' + minGap);
  a.ok(minGap >= 27, 'small-pool min gap ' + minGap + ' >= 27');
});

test('daily draw validation and degenerate libraries', () => {
  a.throws(() => L.dailyDraw([], 1), TypeError);
  a.throws(() => L.dailyDraw([{ id: 'x', year: 1900, type: 'event', difficulty: 1 }], 1), /difficulty-1|difficulty-2/);
  const dup = [...library.slice(0, 10), library[0]];
  a.throws(() => L.createDailySequence(dup), /duplicate/);
  a.throws(
    () => L.createDailySequence([{ id: 'a', year: 0, type: 'event', difficulty: 1 }]),
    /non-zero/
  );
  // A library with only events still draws (type target just can't be met).
  const eventsOnly = makeFixture({ 1: 30, 2: 30, 3: 15 }).map((i) => ({ ...i, type: 'event' }));
  const items = L.dailyDraw(eventsOnly, 7);
  a.equal(items.length, 5);
  a.ok(items.every((i) => i.type === 'event'));
  // Aliases: diff / image / quotation.
  const aliased = makeFixture({ 1: 30, 2: 30, 3: 15 }).map((i) => ({
    id: i.id,
    year: i.year,
    type: i.type === 'photo' ? 'image' : i.type === 'quote' ? 'quotation' : 'event',
    diff: i.difficulty
  }));
  a.equal(L.dailyDraw(aliased, 3).length, 5);
});

/* ------------------------------------------------------------------ */
/* Practice draw                                                       */
/* ------------------------------------------------------------------ */

test('era boundaries', () => {
  a.equal(L.eraForYear(-1200), 'ancient');
  a.equal(L.eraForYear(500), 'ancient');
  a.equal(L.eraForYear(501), 'medieval');
  a.equal(L.eraForYear(1500), 'medieval');
  a.equal(L.eraForYear(1501), 'early-modern');
  a.equal(L.eraForYear(1800), 'early-modern');
  a.equal(L.eraForYear(1801), 'modern');
  a.equal(L.eraForYear(1945), 'modern');
  a.equal(L.eraForYear(1946), 'contemporary');
  a.throws(() => L.eraForYear(0), RangeError);
});

test('practice draw: era/type filters, seeded reproducibility', () => {
  const ancient = L.practiceDraw(library, { era: 'ancient', seed: 'round-1' });
  a.equal(ancient.length, 5);
  a.ok(ancient.every((i) => i.year <= 500));
  a.equal(new Set(ancient.map((i) => i.id)).size, 5, 'no repeats in a practice set');

  const quotes = L.practiceDraw(library, { type: 'quote', seed: 'round-1' });
  a.ok(quotes.every((i) => i.type === 'quote'));

  const medievalPhotos = L.practiceDraw(library, { era: 'Medieval', type: 'photo', seed: 42 });
  a.ok(medievalPhotos.every((i) => i.year >= 501 && i.year <= 1500 && i.type === 'photo'));

  // Same seed -> same set; different seed -> (almost certainly) different set.
  const again = L.practiceDraw(library, { era: 'ancient', seed: 'round-1' });
  a.deepEqual(again.map((i) => i.id), ancient.map((i) => i.id));
  const other = L.practiceDraw(library, { era: 'ancient', seed: 'round-2' });
  a.notDeepEqual(other.map((i) => i.id), ancient.map((i) => i.id));

  // Count + excludeIds.
  const ten = L.practiceDraw(library, { count: 10, seed: 'x' });
  a.equal(ten.length, 10);
  const excluded = L.practiceDraw(library, { seed: 'x', excludeIds: ten.map((i) => i.id) });
  a.ok(excluded.every((i) => !ten.some((t) => t.id === i.id)));

  // Filter smaller than count: return the whole filtered pool, no padding.
  const tiny = [
    { id: 'a', year: -44, type: 'event', difficulty: 1 },
    { id: 'b', year: 100, type: 'event', difficulty: 2 },
    { id: 'c', year: 2000, type: 'event', difficulty: 1 }
  ];
  const short = L.practiceDraw(tiny, { era: 'ancient', seed: 's' });
  a.equal(short.length, 2);
  a.ok(short.every((i) => i.year <= 500));

  // 'all' means no filter (the frontend's filter vocabulary).
  a.equal(L.practiceDraw(library, { era: 'all', type: 'all', seed: 's' }).length, 5);
  // A dataset's own era strings match verbatim as a fallback.
  const labeled = library.map((i) => ({ ...i, era: i.year <= 500 ? 'Ancient world' : 'Later' }));
  const ancientWorld = L.practiceDraw(labeled, { era: 'Ancient world', seed: 's' });
  a.equal(ancientWorld.length, 5);
  a.ok(ancientWorld.every((i) => i.era === 'Ancient world'));
  // An era matching nothing yields an empty set, not a crash.
  a.deepEqual(L.practiceDraw(library, { era: 'jurassic', seed: 's' }), []);
  a.throws(() => L.practiceDraw(library, { type: 'song', seed: 's' }), RangeError);
});

/* ------------------------------------------------------------------ */
/* Scoring                                                             */
/* ------------------------------------------------------------------ */

test('scoring: exact year is 1000 in every era, capped at 1000', () => {
  for (const y of [-2500, -1200, -44, -1, 1, 500, 800, 1500, 1900, 2000, 2026]) {
    a.equal(L.scoreGuess(y, y), 1000, 'exact ' + y);
    a.equal(L.scoreGuess(y, y, 1), 1000);
    a.equal(L.scoreGuess(y, y, 3), 1000);
  }
});

test('scoring: monotonic decay with error, never negative', () => {
  for (const y of [-1200, 800, 1500, 1900, 2000]) {
    let prev = Infinity;
    for (const err of [0, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 3000]) {
      const guess = y < 0 ? y - err : y + err;
      const s = L.scoreGuess(y, guess);
      a.ok(s < prev || (err > 0 && s === prev && s === 0), `strictly decreasing until floor (${y}, err ${err}: ${s} after ${prev})`);
      a.ok(s >= 0 && s <= 1000);
      prev = s;
    }
  }
});

test('scoring: era fairness — same error scores more for older items', () => {
  // The headline property: off by 50 in 1200 BCE >> off by 50 in 1960-ish.
  a.ok(L.scoreGuess(-1200, -1150) > L.scoreGuess(1900, 1950) + 300);
  a.ok(L.scoreGuess(-1200, -1150) > 550, 'off-by-50 in 1200 BCE is a good guess');
  a.ok(L.scoreGuess(2000, 2050) < 50, 'off-by-50 in 2000 is a poor guess');
  // Tolerance strictly widens with age (until the cap).
  a.ok(L.toleranceYears(-1200) > L.toleranceYears(800));
  a.ok(L.toleranceYears(800) > L.toleranceYears(1500));
  a.ok(L.toleranceYears(1500) > L.toleranceYears(1900));
  a.ok(L.toleranceYears(1900) > L.toleranceYears(2000));
  // For a fixed error, score is non-decreasing as the item gets older.
  const years = [2020, 2000, 1950, 1900, 1800, 1500, 1000, 500, -500, -1200, -2500];
  let prev = -1;
  for (const y of years) {
    const s = L.scoreGuess(y, y < 0 ? y - 25 : y + 25);
    a.ok(s >= prev, `older scores >= newer at err 25 (${y}: ${s} >= ${prev})`);
    prev = s;
  }
});

test('scoring: worked-example values (locked to docs/scoring.md)', () => {
  // Difficulty 2 (baseline). Rows: item year; errors 1/5/10/25/50/100/500.
  const table = {
    '-1200': [971, 910, 865, 751, 593, 371, 9],
    800: [966, 886, 819, 654, 451, 214, 1],
    1500: [960, 855, 762, 547, 315, 104, 0],
    1900: [942, 777, 629, 338, 120, 15, 0],
    2000: [911, 654, 445, 143, 21, 0, 0]
  };
  const errors = [1, 5, 10, 25, 50, 100, 500];
  for (const [yearStr, expected] of Object.entries(table)) {
    const y = Number(yearStr);
    errors.forEach((err, i) => {
      const guess = y < 0 ? y - err : y + err;
      a.equal(L.scoreGuess(y, guess), expected[i], `year ${y} off by ${err}`);
    });
  }
});

test('scoring: difficulty widens tolerance; bullseye bonus decays fast', () => {
  a.ok(L.scoreGuess(1900, 1925, 3) > L.scoreGuess(1900, 1925, 2));
  a.ok(L.scoreGuess(1900, 1925, 2) > L.scoreGuess(1900, 1925, 1));
  // Off-by-one still scores in bullseye territory for a modern item,
  // and the exact-year jump over off-by-one is meaningful but not huge.
  const offOne = L.scoreGuess(2000, 2001);
  a.ok(offOne >= 900 && offOne < 1000);
  a.ok(1000 - offOne >= 50 && 1000 - offOne <= 150);
});

test('BCE handling: no year 0, slider-through-zero, formatting', () => {
  a.equal(L.scoreDetail(-44, -44).errorYears, 0);
  a.equal(L.scoreDetail(-1, 1).errorYears, 1, '1 BCE to 1 CE is one year');
  a.equal(L.scoreDetail(-44, 44).errorYears, 87, '44 BCE to 44 CE is 87 years');
  // Guess of 0 = midpoint between 1 BCE and 1 CE: half a year from both.
  a.equal(L.scoreDetail(1, 0).errorYears, 0.5);
  a.equal(L.scoreDetail(-1, 0).errorYears, 0.5);
  a.ok(L.scoreGuess(1, 0) < 1000, 'year 0 guess is never exact');
  a.ok(L.scoreGuess(1, 0) > L.scoreGuess(1, 2), 'but closer than a full year off');
  a.throws(() => L.scoreGuess(0, 100), RangeError, 'dataset year 0 is invalid');
  a.equal(L.formatYear(-44), '44 BCE');
  a.equal(L.formatYear(800), '800 CE');
  a.throws(() => L.formatYear(0), RangeError);
});

test('emoji bands and verdict bands', () => {
  a.equal(L.emojiForScore(1000), '🎯');
  a.equal(L.emojiForScore(900), '🎯');
  a.equal(L.emojiForScore(899), '🟩');
  a.equal(L.emojiForScore(700), '🟩');
  a.equal(L.emojiForScore(699), '🟨');
  a.equal(L.emojiForScore(450), '🟨');
  a.equal(L.emojiForScore(449), '🟧');
  a.equal(L.emojiForScore(225), '🟧');
  a.equal(L.emojiForScore(224), '🟥');
  a.equal(L.emojiForScore(75), '🟥');
  a.equal(L.emojiForScore(74), '⬛');
  a.equal(L.emojiForScore(0), '⬛');

  a.equal(L.verdictForTotal(5000), 'Master Chronologist');
  a.equal(L.verdictForTotal(4500), 'Master Chronologist');
  a.equal(L.verdictForTotal(4499), 'Historian');
  a.equal(L.verdictForTotal(4000), 'Historian');
  a.equal(L.verdictForTotal(3200), 'Archivist');
  a.equal(L.verdictForTotal(2400), 'Time Tourist');
  a.equal(L.verdictForTotal(1500), 'Casual Guesser');
  a.equal(L.verdictForTotal(750), 'Lost in Time');
  a.equal(L.verdictForTotal(749), 'Before the Calendar');
  a.equal(L.verdictForTotal(0), 'Before the Calendar');
});

/* ------------------------------------------------------------------ */
/* Streak / stats                                                      */
/* ------------------------------------------------------------------ */

test('streak transitions: start, consecutive, same-day, missed day', () => {
  let s = L.defaultStats();
  a.equal(s.currentStreak, 0);
  s = L.recordCompletion(s, '2026-12-16', 3000);
  a.equal(s.currentStreak, 1);
  a.equal(s.maxStreak, 1);
  a.equal(s.gamesPlayed, 1);
  a.equal(s.bestScore, 3000);

  const s2 = L.recordCompletion(s, '2026-12-17', 4200);
  a.equal(s2.currentStreak, 2);
  a.equal(s2.gamesPlayed, 2);
  a.equal(s2.totalScore, 7200);
  a.equal(s2.bestScore, 4200);
  a.equal(s.currentStreak, 1, 'input state not mutated');

  // Same day again: idempotent.
  const s2b = L.recordCompletion(s2, '2026-12-17', 5000);
  a.deepEqual(s2b, s2);

  // Missed a day (Dec 18 skipped): streak resets, max preserved.
  const s3 = L.recordCompletion(s2, '2026-12-19', 1000);
  a.equal(s3.currentStreak, 1);
  a.equal(s3.maxStreak, 2);
  a.equal(s3.gamesPlayed, 3);

  // Archive backfill before lastPlayedDate: counts, streak untouched.
  const s4 = L.recordCompletion(s3, '2026-12-16', 2500);
  a.equal(s4.gamesPlayed, 4);
  a.equal(s4.currentStreak, 1);
  a.equal(s4.lastPlayedDate, '2026-12-19');

  a.throws(() => L.recordCompletion(s, '2026-12-16', 5001), RangeError);
  a.throws(() => L.recordCompletion(s, 'not-a-date', 100), TypeError);
});

test('effective streak: stale streak displays as 0', () => {
  let s = L.defaultStats();
  s = L.recordCompletion(s, '2026-12-16', 3000);
  s = L.recordCompletion(s, '2026-12-17', 3000);
  a.equal(L.effectiveStreak(s, '2026-12-17'), 2, 'played today');
  a.equal(L.effectiveStreak(s, '2026-12-18'), 2, 'played yesterday, still alive');
  a.equal(L.effectiveStreak(s, '2026-12-19'), 0, 'missed yesterday: stale');
  a.equal(L.effectiveStreak(L.defaultStats(), '2026-12-19'), 0);
  const summary = L.statsSummary(s, '2026-12-18');
  a.equal(summary.averageScore, 3000);
  a.equal(summary.currentStreak, 2);
  a.equal(summary.maxStreak, 2);
});

/* ------------------------------------------------------------------ */
/* Share text                                                          */
/* ------------------------------------------------------------------ */

test('share text format is spoiler-free', () => {
  const text = L.buildShareText({
    dailyNumber: 12,
    totalScore: 3420,
    itemScores: [1000, 820, 610, 300, 40],
    streak: 4
  });
  a.equal(text, '🏺 Dustline #12 — 3,420/5,000\n🎯🟩🟨🟧⬛\n🔥 Streak: 4');

  const noStreak = L.buildShareText({ dailyNumber: 1, totalScore: 5000, itemScores: [1000, 1000, 1000, 1000, 1000] });
  a.equal(noStreak, '🏺 Dustline #1 — 5,000/5,000\n🎯🎯🎯🎯🎯');

  const withUrl = L.buildShareText({
    dailyNumber: 3,
    totalScore: 900,
    emojis: ['🟥', '⬛', '🟨', '⬛', '🟥'],
    streak: 1,
    url: 'https://example.com/dustline'
  });
  a.equal(withUrl.split('\n').length, 4);
  a.ok(withUrl.endsWith('https://example.com/dustline'));

  a.equal(L.formatNumber(0), '0');
  a.equal(L.formatNumber(999), '999');
  a.equal(L.formatNumber(1000), '1,000');
  a.equal(L.formatNumber(1234567), '1,234,567');
  a.throws(() => L.buildShareText({ dailyNumber: 0, totalScore: 1, itemScores: [1] }), RangeError);
  a.throws(() => L.buildShareText({ dailyNumber: 1, totalScore: 1 }), TypeError);
});

/* ------------------------------------------------------------------ */

console.log(`\n${testCount} tests, ${assertCount} assertions, ${failures.length} failure(s)`);
if (failures.length > 0) process.exit(1);
