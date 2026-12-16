/* TEST STUB ONLY — not loaded by index.html, not the real game logic.
   Mirrors the landed js/game-logic.js API surface (docs/frontend-api.md)
   just well enough for tests/dom-smoke.mjs to exercise the frontend.
   Two deliberate differences from the real logic:
   - Epoch defaults to today (ET) so Daily #1 is playable in tests on any
     date; set window.__DUSTLINE_STUB_EPOCH__ = 'YYYY-MM-DD' before
     loading to test the pre-launch state. Real epoch: 2026-12-16.
   - Scoring/draw are simplified. Must not ship as rules. */
(function () {
  'use strict';

  var ERAS = [
    { key: 'ancient', label: 'Ancient', minYear: null, maxYear: 500 },
    { key: 'medieval', label: 'Medieval', minYear: 501, maxYear: 1500 },
    { key: 'early-modern', label: 'Early Modern', minYear: 1501, maxYear: 1800 },
    { key: 'modern', label: 'Modern', minYear: 1801, maxYear: 1945 },
    { key: 'contemporary', label: 'Contemporary', minYear: 1946, maxYear: null }
  ];

  function hash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function todayET() {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
  }

  var EPOCH = window.__DUSTLINE_STUB_EPOCH__ || todayET();

  function shift(dateStr, days) {
    var p = dateStr.split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2] + days)).toISOString().slice(0, 10);
  }
  function daysBetween(a, b) {
    return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
  }

  function eraForYear(year) {
    for (var i = 0; i < ERAS.length; i++) {
      if ((ERAS[i].minYear === null || year >= ERAS[i].minYear) &&
          (ERAS[i].maxYear === null || year <= ERAS[i].maxYear)) return ERAS[i].key;
    }
    throw new RangeError('no era for ' + year);
  }

  function draw(library, seedKey, options) {
    options = options || {};
    var pool = library.filter(function (item) {
      if (options.era && eraForYear(item.year) !== options.era) return false;
      if (options.type && item.type !== options.type) return false;
      return true;
    });
    return pool.slice().sort(function (a, b) {
      return hash(seedKey + ':' + a.id) - hash(seedKey + ':' + b.id);
    }).slice(0, options.count || 5);
  }

  function yearCoord(y) { return y > 0 ? y : y + 1; }

  function scoreDetail(actualYear, guessYear) {
    var errorYears = Math.abs(yearCoord(guessYear) - yearCoord(actualYear));
    return {
      score: Math.max(0, 1000 - errorYears * 10),
      errorYears: errorYears,
      exact: errorYears === 0,
      emoji: emojiForScore(Math.max(0, 1000 - errorYears * 10))
    };
  }

  function emojiForScore(score) {
    if (score >= 900) return '🎯';
    if (score >= 700) return '🟩';
    if (score >= 450) return '🟨';
    if (score >= 225) return '🟧';
    if (score >= 75) return '🟥';
    return '⬛';
  }

  function defaultStats() {
    return {
      lastPlayedDate: null, currentStreak: 0, maxStreak: 0,
      gamesPlayed: 0, totalScore: 0, bestScore: 0
    };
  }

  window.DustlineLogic = {
    EPOCH_DATE: EPOCH,
    ERAS: ERAS,
    todayET: todayET,
    dailyNumberForDate: function (dateStr) { return daysBetween(EPOCH, dateStr) + 1; },
    dateStrForDailyNumber: function (n) { return shift(EPOCH, n - 1); },
    eraForYear: eraForYear,
    dailyDrawForDate: function (library, dateStr) {
      var n = daysBetween(EPOCH, dateStr) + 1;
      if (n < 1) throw new RangeError('dailyNumber must be a positive integer');
      return draw(library, 'daily:' + dateStr, {});
    },
    practiceDraw: function (library, options) {
      options = options || {};
      return draw(library, 'practice:' + options.seed, options);
    },
    scoreDetail: scoreDetail,
    scoreGuess: function (actualYear, guessYear, difficulty) {
      return scoreDetail(actualYear, guessYear, difficulty).score;
    },
    emojiForScore: emojiForScore,
    verdictForTotal: function (total) {
      if (total >= 4500) return 'Master Chronologist';
      if (total >= 3200) return 'Archivist';
      return 'Lost in Time';
    },
    defaultStats: defaultStats,
    recordCompletion: function (state, dateStr, totalScore) {
      var s = Object.assign(defaultStats(), state || {});
      if (s.lastPlayedDate === dateStr) return s;
      var next = Object.assign({}, s);
      next.gamesPlayed = s.gamesPlayed + 1;
      next.totalScore = s.totalScore + totalScore;
      next.bestScore = Math.max(s.bestScore, totalScore);
      next.currentStreak = s.lastPlayedDate === shift(dateStr, -1)
        ? s.currentStreak + 1 : 1;
      next.maxStreak = Math.max(s.maxStreak, next.currentStreak);
      next.lastPlayedDate = dateStr;
      return next;
    },
    effectiveStreak: function (state, todayStr) {
      var s = Object.assign(defaultStats(), state || {});
      if (!s.lastPlayedDate) return 0;
      var gap = daysBetween(s.lastPlayedDate, todayStr || todayET());
      return gap === 0 || gap === 1 ? s.currentStreak : 0;
    },
    buildShareText: function (options) {
      var lines = [
        '📜 Dustline #' + options.dailyNumber + ' — ' +
          options.totalScore.toLocaleString('en-US') + '/5,000',
        options.itemScores.map(emojiForScore).join('')
      ];
      if (options.streak > 0) lines.push('🔥 Streak: ' + options.streak);
      if (options.url) lines.push(options.url);
      return lines.join('\n');
    }
  };
})();
