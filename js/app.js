/* Dustline — frontend.
   All game rules live in js/game-logic.js (window.DustlineLogic).
   This file owns screens, input, persistence, and presentation only.
   The assumed logic API is documented in docs/frontend-api.md. */
(function () {
  'use strict';

  var MIN_YEAR = -3000;
  var MAX_YEAR = 2026;
  var DEFAULT_GUESS = 1000;
  var SET_SIZE = 5;
  var MAX_SCORE = 5000;

  var LS_STATS = 'dustline.v1.stats';
  var LS_PRACTICE = 'dustline.v1.practice';
  function lsDailyKey(dateStr) { return 'dustline.v1.daily.' + dateStr; }

  /* Non-linear timeline: slider position 0..1000 mapped in segments so
     recent centuries get far more room than deep antiquity.
     [sliderPos, year] breakpoints; must stay in sync with tick labels. */
  var SEGMENTS = [
    [0, -3000],
    [200, -500],
    [400, 0],
    [600, 1500],
    [800, 1900],
    [1000, 2026]
  ];

  function sliderToYear(pos) {
    pos = Math.max(0, Math.min(1000, pos));
    for (var i = 1; i < SEGMENTS.length; i++) {
      if (pos <= SEGMENTS[i][0]) {
        var p0 = SEGMENTS[i - 1][0], y0 = SEGMENTS[i - 1][1];
        var p1 = SEGMENTS[i][0], y1 = SEGMENTS[i][1];
        return clampYear(Math.round(y0 + (y1 - y0) * (pos - p0) / (p1 - p0)));
      }
    }
    return MAX_YEAR;
  }

  function yearToSlider(year) {
    year = clampYear(year);
    for (var i = 1; i < SEGMENTS.length; i++) {
      if (year <= SEGMENTS[i][1]) {
        var p0 = SEGMENTS[i - 1][0], y0 = SEGMENTS[i - 1][1];
        var p1 = SEGMENTS[i][0], y1 = SEGMENTS[i][1];
        return Math.round(p0 + (p1 - p0) * (year - y0) / (y1 - y0));
      }
    }
    return 1000;
  }

  function clampYear(year) {
    year = Math.round(Number(year));
    if (!isFinite(year)) return DEFAULT_GUESS;
    year = Math.max(MIN_YEAR, Math.min(MAX_YEAR, year));
    if (year === 0) year = 1; /* there is no year 0 */
    return year;
  }

  function formatYear(year) {
    year = Math.round(Number(year));
    if (year < 0) return String(-year) + ' BCE';
    return String(year) + ' CE';
  }

  function formatPoints(n) {
    return Number(n).toLocaleString('en-US');
  }

  /* ---------- Logic adapter ----------
     Primary names are the contract in docs/frontend-api.md. A few aliases
     are accepted so a naming drift in game-logic.js degrades gracefully
     instead of breaking the page; the coordinator reconciles to primary. */
  var Logic = (typeof window !== 'undefined' && window.DustlineLogic) || null;

  function pickFn(names) {
    if (!Logic) return null;
    for (var i = 0; i < names.length; i++) {
      if (typeof Logic[names[i]] === 'function') return Logic[names[i]];
    }
    return null;
  }

  function logicTodayET() {
    var fn = pickFn(['todayET', 'getTodayET', 'todayInET']);
    if (fn) return fn();
    /* Date formatting fallback only — not a game rule. */
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date()); /* en-CA yields YYYY-MM-DD */
  }

  /* Daily #1 is the logic epoch (2026-12-16); before that this returns
     <= 0 and the frontend shows a pre-launch state instead of dealing. */
  function logicDailyNumber(dateStr) {
    var fn = pickFn(['dailyNumberForDate', 'dailyNumber', 'getDailyNumber']);
    return fn ? fn(dateStr) : null;
  }

  function logicEpochDate() {
    var fn = pickFn(['dateStrForDailyNumber']);
    if (fn) { try { return fn(1); } catch (e) { /* fall through */ } }
    return (Logic && Logic.EPOCH_DATE) || null;
  }

  function normalizeDraw(result) {
    var items = Array.isArray(result) ? result : (result && result.items);
    if (!Array.isArray(items)) return null;
    return items.filter(isValidItem).slice(0, SET_SIZE);
  }

  function logicDrawDaily(library, dateStr) {
    var fn = pickFn(['dailyDrawForDate', 'drawDaily', 'getDaily', 'dailySet']);
    if (!fn) return null;
    try { return normalizeDraw(fn(library, dateStr)); }
    catch (e) { return null; }
  }

  /* filter = {era: 'all'|<era key>, type: 'all'|'event'|'photo'|'quote'}.
     The logic throws on unknown era/type, so 'all' means omit the key. */
  function logicDrawPractice(library, filter, seed) {
    var fn = pickFn(['practiceDraw', 'drawPractice', 'getPractice', 'practiceSet']);
    if (!fn) return null;
    var options = { count: SET_SIZE, seed: seed };
    try {
      var epoch = logicEpochDate();
      var excludeDate = (epoch && state.today < epoch) ? epoch : state.today;
      var todayItems = logicDrawDaily(library, excludeDate);
      if (todayItems) options.excludeIds = todayItems.map(function (i) { return i.id; });
    } catch (e) { /* pre-launch: nothing to exclude */ }
    if (filter.era && filter.era !== 'all') options.era = filter.era;
    if (filter.type && filter.type !== 'all') options.type = filter.type;
    try { return normalizeDraw(fn(library, options)); }
    catch (e) { return null; }
  }

  /* Returns {points, offBy} or null if scoring is unavailable.
     offBy is the logic's errorYears, which counts correctly across the
     BCE/CE boundary (1 BCE to 1 CE is one year, not two). */
  function logicScore(item, guessYear) {
    var detail = pickFn(['scoreDetail']);
    if (detail) {
      try {
        var r = detail(item.year, guessYear, item.difficulty);
        if (r && typeof r.score === 'number') {
          return { points: r.score, offBy: r.errorYears };
        }
      } catch (e) { return null; }
    }
    var fn = pickFn(['scoreGuess', 'score', 'pointsForGuess']);
    if (!fn) return null;
    try {
      var points = fn(item.year, guessYear, item.difficulty);
      if (typeof points === 'number') {
        return { points: points, offBy: Math.abs(guessYear - item.year) };
      }
    } catch (e) { /* fall through */ }
    return null;
  }

  function logicVerdict(total) {
    var fn = pickFn(['verdictForTotal', 'verdictFor', 'verdict', 'getVerdict']);
    return fn ? fn(total) : null;
  }

  function logicEmoji(points) {
    var fn = pickFn(['emojiForScore', 'emojiFor', 'emoji', 'getEmoji']);
    return fn ? fn(points) : '';
  }

  function logicShareText(payload) {
    var fn = pickFn(['buildShareText', 'shareText', 'getShareText', 'formatShare']);
    if (fn) {
      try {
        var text = fn({
          dailyNumber: payload.dailyNumber,
          totalScore: payload.total,
          itemScores: payload.results.map(function (r) { return r.points; }),
          streak: payload.streak,
          url: payload.url
        });
        if (typeof text === 'string' && text) return text;
      } catch (e) { /* fall through to formatting fallback */ }
    }
    /* Formatting fallback only; scoring already happened in logic. */
    var lines = ['Dustline #' + payload.dailyNumber + ' — ' +
      formatPoints(payload.total) + '/' + formatPoints(MAX_SCORE)];
    payload.results.forEach(function (r) {
      var e = logicEmoji(r.points);
      lines.push((e ? e + ' ' : '') + formatPoints(r.points));
    });
    return lines.join('\n');
  }

  /* ---------- Storage ---------- */

  function lsGet(key) {
    try {
      var raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function lsSet(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode: play on without persistence */ }
  }
  function lsRemove(key) {
    try { window.localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }

  /* Stats shape is owned by game-logic.js (defaultStats/recordCompletion);
     the frontend only persists it. */
  function defaultStats() {
    var fn = pickFn(['defaultStats']);
    if (fn) return fn();
    return {
      lastPlayedDate: null, currentStreak: 0, maxStreak: 0,
      gamesPlayed: 0, totalScore: 0, bestScore: 0
    };
  }

  function shiftDateStr(dateStr, days) {
    var p = dateStr.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + days));
    return d.toISOString().slice(0, 10);
  }

  function displayStreak(stats, todayStr) {
    var fn = pickFn(['effectiveStreak', 'currentStreak', 'getCurrentStreak']);
    if (fn) {
      var v = fn(stats, todayStr);
      if (typeof v === 'number') return v;
    }
    if (!stats.lastPlayedDate) return 0;
    if (stats.lastPlayedDate === todayStr ||
        stats.lastPlayedDate === shiftDateStr(todayStr, -1)) {
      return stats.currentStreak || 0;
    }
    return 0;
  }

  /* Record a completed daily exactly once (guarded by session.counted;
     the logic helper is also idempotent for a repeated date). Logic owns
     streak AND counters — the frontend must not increment anything when
     the helper is present, or games would double-count. */
  function recordDailyCompletion(stats, dateStr, total) {
    var fn = pickFn(['recordCompletion', 'recordDailyCompletion', 'updateStreak']);
    if (fn) {
      var returned = fn(Object.assign({}, stats), dateStr, total);
      if (returned && typeof returned === 'object') return returned;
    }
    /* Fallback bookkeeping if logic ships no stats helper. */
    var next = Object.assign({}, stats);
    if (next.lastPlayedDate === dateStr) return next;
    next.gamesPlayed = (next.gamesPlayed || 0) + 1;
    next.totalScore = (next.totalScore || 0) + total;
    next.bestScore = Math.max(next.bestScore || 0, total);
    next.currentStreak = next.lastPlayedDate === shiftDateStr(dateStr, -1)
      ? (next.currentStreak || 0) + 1 : 1;
    next.maxStreak = Math.max(next.maxStreak || 0, next.currentStreak);
    next.lastPlayedDate = dateStr;
    return next;
  }

  /* ---------- Countdown to midnight ET ---------- */

  function etOffsetMs(date) {
    var parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(date);
    var m = {};
    parts.forEach(function (p) { m[p.type] = Number(p.value); });
    var asUTC = Date.UTC(m.year, m.month - 1, m.day, m.hour % 24, m.minute, m.second);
    return asUTC - Math.floor(date.getTime() / 1000) * 1000;
  }

  function msUntilMidnightET(now) {
    now = now || new Date();
    var todayStr = logicTodayET();
    var p = todayStr.split('-').map(Number);
    var target = Date.UTC(p[0], p[1] - 1, p[2] + 1);
    /* Two passes settle the offset across DST transitions. */
    var guess = target - etOffsetMs(now);
    guess = target - etOffsetMs(new Date(guess));
    return Math.max(0, guess - now.getTime());
  }

  function formatCountdown(ms) {
    var s = Math.floor(ms / 1000);
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return h + ':' + pad(m) + ':' + pad(sec);
  }

  /* ---------- Items ---------- */

  function isValidItem(item) {
    return !!item && typeof item.id !== 'undefined' &&
      typeof item.prompt === 'string' && item.prompt.length > 0 &&
      Number.isInteger(item.year) && item.year !== 0 &&
      (item.type === 'event' || item.type === 'photo' || item.type === 'quote') &&
      (item.difficulty === 1 || item.difficulty === 2 || item.difficulty === 3);
  }


  /* Dataset quotes may carry their own quote marks and attributions a
     leading dash; the design adds both, so strip duplicates for display. */
  function cleanQuote(text) {
    return String(text).trim().replace(/^[\u201C\u201D"']+/, '').replace(/[\u201C\u201D"']+$/, '').trim();
  }
  function cleanAttribution(text) {
    return String(text).trim().replace(/^[\u2014\u2013-]\s*/, '');
  }

  function typeLabel(type) {
    if (type === 'photo') return 'Photograph';
    if (type === 'quote') return 'Quotation';
    return 'Event';
  }

  /* ---------- DOM ---------- */

  var el = {};
  var IDS = [
    'meta-daily', 'meta-date', 'meta-streak', 'banner', 'banner-text', 'banner-retry',
    'loading', 'screen-home', 'screen-game', 'screen-results',
    'home-heading', 'game-heading', 'results-heading',
    'btn-play-daily', 'daily-state-note', 'stats-line',
    'practice-era', 'mode-all', 'mode-photo', 'mode-event', 'mode-quote',
    'btn-play-practice', 'practice-note',
    'timeline', 'timeline-ticks', 'btn-zoom-in', 'btn-zoom-out',
    'btn-zoom-reset', 'zoom-label',
    'progress-label', 'progress-track', 'progress-score',
    'item-type', 'item-era', 'item-media', 'item-image', 'item-image-fallback', 'item-credit',
    'item-quote', 'item-quote-text', 'item-prompt', 'item-attribution',
    'guess-panel', 'guess-display', 'guess-slider', 'guess-year', 'guess-era',
    'btn-confirm', 'reveal-panel', 'reveal-points', 'reveal-heading',
    'reveal-offby', 'reveal-blurb', 'reveal-attribution', 'reveal-credit',
    'reveal-source', 'btn-next', 'btn-quit-game',
    'results-kicker', 'results-total', 'results-verdict', 'results-rows',
    'btn-share', 'share-note', 'results-countdown',
    'btn-results-practice', 'btn-results-home', 'announcer'
  ];

  var state = {
    library: [],
    byId: {},
    today: null,
    dailyNumber: null,
    stats: defaultStats(),
    session: null,       /* active or just-finished set */
    guessYear: DEFAULT_GUESS,
    practiceMode: 'all', /* 'all' | 'photo' | 'event' | 'quote' */
    zoomWindow: null,    /* null = full overview; else {lo, hi} coords */
    bannerAction: null,
    countdownTimer: null
  };

  function announce(msg) { el['announcer'].textContent = msg; }

  function showBanner(msg, actionLabel, action) {
    el['banner-text'].textContent = msg;
    state.bannerAction = action || null;
    if (actionLabel && action) {
      el['banner-retry'].textContent = actionLabel;
      el['banner-retry'].hidden = false;
    } else {
      el['banner-retry'].hidden = true;
    }
    el['banner'].hidden = false;
  }
  function hideBanner() { el['banner'].hidden = true; state.bannerAction = null; }

  function showScreen(name, focusHeading) {
    ['home', 'game', 'results'].forEach(function (n) {
      el['screen-' + n].hidden = n !== name;
    });
    el['loading'].hidden = true;
    if (focusHeading) el[name + '-heading'].focus();
  }

  function renderHeader() {
    el['meta-daily'].textContent =
      state.dailyNumber != null && state.dailyNumber >= 1
        ? 'Daily #' + state.dailyNumber
        : 'Daily #1 soon';
    var p = state.today.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    el['meta-date'].textContent = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric'
    }).format(d);
    el['meta-streak'].textContent =
      'Streak ' + displayStreak(state.stats, state.today);
  }

  function renderStatsLine() {
    var s = state.stats;
    if (!s.gamesPlayed) { el['stats-line'].textContent = ''; return; }
    el['stats-line'].textContent =
      'Played ' + s.gamesPlayed +
      ' · Best ' + formatPoints(s.bestScore || 0) +
      ' · Longest streak ' + (s.maxStreak || 0);
  }

  /* ---------- Session persistence ---------- */

  function serializeSession(session) {
    return {
      mode: session.mode,
      date: session.date,
      dailyNumber: session.dailyNumber,
      filter: session.filter || null,
      itemIds: session.items.map(function (i) { return i.id; }),
      guesses: session.guesses,
      index: session.index,
      phase: session.phase,
      counted: !!session.counted
    };
  }

  function saveSession() {
    var s = state.session;
    if (!s) return;
    if (s.mode === 'daily') lsSet(lsDailyKey(s.date), serializeSession(s));
    else lsSet(LS_PRACTICE, serializeSession(s));
  }

  function restoreSession(raw) {
    if (!raw || !Array.isArray(raw.itemIds)) return null;
    var items = raw.itemIds.map(function (id) { return state.byId[id]; });
    if (items.some(function (i) { return !i; })) return null;
    return {
      mode: raw.mode,
      date: raw.date,
      dailyNumber: raw.dailyNumber,
      filter: raw.filter || null,
      items: items,
      guesses: Array.isArray(raw.guesses) ? raw.guesses : [],
      index: Math.min(raw.index || 0, items.length - 1),
      phase: raw.phase || 'guess',
      counted: !!raw.counted
    };
  }

  function storedDaily() {
    return restoreSession(lsGet(lsDailyKey(state.today)));
  }
  function storedPractice() {
    var s = restoreSession(lsGet(LS_PRACTICE));
    if (!s || s.phase === 'complete') return null;
    /* A practice set from another day could contain today's daily cards. */
    if (s.date !== state.today) return null;
    return s;
  }

  function sessionTotal(session) {
    return session.guesses.reduce(function (sum, g) { return sum + (g.points || 0); }, 0);
  }

  /* ---------- Home ---------- */

  function renderHome() {
    renderHeader();
    renderStatsLine();
    var daily = storedDaily();
    if (state.dailyNumber != null && state.dailyNumber < 1) {
      var epoch = logicEpochDate();
      el['btn-play-daily'].disabled = true;
      el['btn-play-daily'].textContent = 'Daily #1 has not arrived yet';
      el['daily-state-note'].textContent = epoch
        ? 'The first daily set opens ' + epoch + ' (Eastern). Practice sets are open now.'
        : 'The first daily set opens soon. Practice sets are open now.';
    } else if (daily && daily.phase === 'complete') {
      el['btn-play-daily'].textContent = 'See today’s result';
      el['daily-state-note'].textContent =
        'Finished for today: ' + formatPoints(sessionTotal(daily)) +
        ' of ' + formatPoints(MAX_SCORE) + '. One set a day — the next arrives at midnight Eastern.';
    } else if (daily && daily.guesses.length > 0) {
      el['btn-play-daily'].textContent =
        'Resume today’s set — card ' + (daily.index + 1) + ' of ' + daily.items.length;
      el['daily-state-note'].textContent = 'Your confirmed guesses are saved on this device.';
    } else {
      el['btn-play-daily'].textContent = 'Play today’s five';
      el['daily-state-note'].textContent = '';
    }

    var practice = storedPractice();
    if (practice) {
      el['btn-play-practice'].textContent =
        'Resume practice — card ' + (practice.index + 1) + ' of ' + practice.items.length;
      el['practice-note'].textContent = 'A practice set is in progress. Finish or abandon it to deal a new one.';
    } else {
      el['btn-play-practice'].textContent = 'Deal a practice set';
      if (!el['practice-note'].dataset.keep) el['practice-note'].textContent = '';
    }
    delete el['practice-note'].dataset.keep;
  }

  /* Practice era filter uses the logic's era keys (derived from year),
     so the filter and the draw can never disagree about an item's era. */
  function populateEras() {
    var eras = (Logic && Array.isArray(Logic.ERAS)) ? Logic.ERAS : null;
    if (eras) {
      eras.forEach(function (era) {
        var opt = document.createElement('option');
        opt.value = era.key;
        opt.textContent = era.label;
        el['practice-era'].appendChild(opt);
      });
      return;
    }
    var seen = {};
    state.library.forEach(function (item) {
      if (item.era && !seen[item.era]) {
        seen[item.era] = true;
        var opt = document.createElement('option');
        opt.value = item.era;
        opt.textContent = item.era;
        el['practice-era'].appendChild(opt);
      }
    });
  }

  function eraHintLabel(item) {
    if (item.era) return item.era;
    var fn = pickFn(['eraForYear']);
    if (fn && Logic && Array.isArray(Logic.ERAS)) {
      try {
        var key = fn(item.year);
        for (var i = 0; i < Logic.ERAS.length; i++) {
          if (Logic.ERAS[i].key === key) return Logic.ERAS[i].label;
        }
      } catch (e) { /* no hint */ }
    }
    return null;
  }

  /* ---------- Game flow ---------- */

  function startDaily() {
    if (state.dailyNumber != null && state.dailyNumber < 1) return;
    el['btn-play-daily'].disabled = false;
    var existing = storedDaily();
    if (existing) {
      state.session = existing;
      if (existing.phase === 'complete') { renderResults(); return; }
      enterGame();
      return;
    }
    var items = logicDrawDaily(state.library, state.today);
    if (!items || items.length < SET_SIZE) {
      showBanner('Today’s set could not be dealt from the archive. Try again in a moment.',
        'Try again', function () { hideBanner(); startDaily(); });
      return;
    }
    state.session = {
      mode: 'daily', date: state.today, dailyNumber: state.dailyNumber,
      filter: null, items: items, guesses: [], index: 0, phase: 'guess', counted: false
    };
    saveSession();
    enterGame();
  }

  var PRACTICE_MODES = ['all', 'photo', 'event', 'quote'];
  var MODE_LABELS = {
    all: 'Mixed', photo: 'Pictures only', event: 'Events only', quote: 'Quotes only'
  };

  function setPracticeMode(mode) {
    if (PRACTICE_MODES.indexOf(mode) === -1) mode = 'all';
    state.practiceMode = mode;
    PRACTICE_MODES.forEach(function (m) {
      var btn = el['mode-' + m];
      if (!btn) return;
      var active = m === mode;
      btn.className = 'mode-btn' + (active ? ' is-active' : '');
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    lsSet('dustline.v1.practiceMode', mode);
  }

  function startPractice(filter) {
    var existing = storedPractice();
    if (existing && !filter) {
      state.session = existing;
      enterGame();
      return;
    }
    filter = filter || {
      era: el['practice-era'].value,
      type: state.practiceMode
    };
    var seed = Math.floor(Math.random() * 2147483647);
    var items = logicDrawPractice(state.library, filter, seed);
    if (!items || items.length < SET_SIZE) {
      el['practice-note'].textContent =
        'That shelf holds fewer than five cards (' +
        (MODE_LABELS[filter.type] || 'Mixed') +
        (filter.era && filter.era !== 'all' ? ', that era' : '') +
        '). Widen the era or pick another mode and deal again.';
      el['practice-note'].dataset.keep = '1';
      renderHome();
      return;
    }
    el['practice-note'].textContent = '';
    state.session = {
      mode: 'practice', date: state.today, dailyNumber: null,
      filter: filter, items: items, guesses: [], index: 0, phase: 'guess', counted: false
    };
    saveSession();
    enterGame();
  }

  function enterGame() {
    hideBanner();
    showScreen('game', true);
    renderCard();
  }

  function currentItem() {
    return state.session.items[state.session.index];
  }

  function renderCard() {
    var s = state.session;
    var item = currentItem();

    el['progress-label'].textContent =
      (s.mode === 'practice'
        ? 'Practice' + (s.filter && s.filter.type && s.filter.type !== 'all'
            ? ' · ' + MODE_LABELS[s.filter.type] : '') + ' · '
        : '') +
      'Card ' + (s.index + 1) + ' of ' + s.items.length;
    el['progress-score'].textContent =
      s.guesses.length ? formatPoints(sessionTotal(s)) + ' pts' : '';

    var track = el['progress-track'];
    track.replaceChildren();
    s.items.forEach(function (_, i) {
      var li = document.createElement('li');
      if (i < s.guesses.length) li.className = 'is-done';
      else if (i === s.index) li.className = 'is-current';
      track.appendChild(li);
    });

    el['item-type'].textContent = typeLabel(item.type);
    /* Era is a practice-only hint; the daily stays pure. */
    var eraHint = s.mode === 'practice' ? eraHintLabel(item) : null;
    if (eraHint) {
      el['item-era'].textContent = eraHint;
      el['item-era'].hidden = false;
    } else {
      el['item-era'].hidden = true;
    }

    var isPhoto = item.type === 'photo' && item.imageUrl;
    el['item-media'].hidden = !isPhoto;
    if (isPhoto) {
      el['item-image-fallback'].hidden = true;
      el['item-image'].hidden = false;
      el['item-image'].alt = item.alt || item.imageAlt || item.prompt || '';
      el['item-credit'].textContent = (item.credit ? 'Photograph: ' + item.credit : '') + (item.license ? ' · ' + item.license : '');
      el['item-image'].onerror = function () {
        el['item-image'].hidden = true;
        el['item-image-fallback'].hidden = false;
      };
      el['item-image'].src = item.imageUrl;
    }

    var isQuote = item.type === 'quote';
    el['item-quote'].hidden = !isQuote;
    el['item-prompt'].hidden = isQuote;
    if (isQuote) el['item-quote-text'].textContent = cleanQuote(item.prompt);
    else el['item-prompt'].textContent = item.prompt;

    /* Attribution is shown up front only when the card allows it;
       otherwise it waits for the reveal. */
    if (isQuote && item.attribution && item.showAttribution) {
      el['item-attribution'].textContent = '— ' + cleanAttribution(item.attribution);
      el['item-attribution'].hidden = false;
    } else {
      el['item-attribution'].hidden = true;
    }

    el['btn-quit-game'].textContent =
      s.mode === 'daily' ? 'Save and leave' : 'Abandon this practice set';

    if (s.phase === 'reveal') {
      renderReveal(s.guesses[s.guesses.length - 1]);
    } else {
      el['reveal-panel'].hidden = true;
      el['guess-panel'].hidden = false;
      state.zoomWindow = null; /* every card starts on the full timeline */
      setGuess(DEFAULT_GUESS);
    }
    announce('Card ' + (s.index + 1) + ' of ' + s.items.length + ': ' + typeLabel(item.type) + '.');
  }

  /* ---------- Guess input & timeline zoom ----------
     Two levels: overview (non-linear SEGMENTS scale, full range) and a
     linear zoom window {lo, hi} in astronomical coords, owned by the
     pure math in game-logic.js. Gestures: pinch (touch), scroll wheel
     and double-click (desktop), +/- buttons, keyboard +/-, drag the
     tick strip to pan a zoomed window. The selected year is always
     kept inside the window. */

  function zoomFns() {
    if (!Logic || typeof Logic.zoomWindowBy !== 'function') return null;
    return Logic;
  }

  function sliderPosForYear(year) {
    if (state.zoomWindow && zoomFns()) {
      return Math.round(1000 * Logic.windowFractionForYear(state.zoomWindow, year));
    }
    return yearToSlider(year);
  }

  function yearForSliderPos(pos) {
    if (state.zoomWindow && zoomFns()) {
      return Logic.windowYearAt(state.zoomWindow, pos / 1000);
    }
    return sliderToYear(pos);
  }

  function renderZoom() {
    var w = state.zoomWindow;
    var zoomed = !!w;
    el['timeline'].className = 'timeline' + (zoomed ? ' is-zoomed' : '');
    el['btn-zoom-out'].disabled = !zoomed;
    el['btn-zoom-in'].disabled =
      zoomed && (w.hi - w.lo) <= (Logic.TIMELINE_MIN_SPAN || 10) + 0.5;
    el['btn-zoom-reset'].hidden = !zoomed;
    if (!zoomed) {
      el['zoom-label'].textContent = 'Full timeline · pinch or scroll to zoom in';
    } else {
      el['zoom-label'].textContent =
        formatYear(Logic.coordToYear(w.lo)) + ' – ' + formatYear(Logic.coordToYear(w.hi)) +
        ' · drag labels to pan';
    }
    renderTicks();
  }

  function renderTicks() {
    var ticks = el['timeline-ticks'];
    ticks.replaceChildren();
    var labels = [];
    if (!state.zoomWindow) {
      labels = [
        { left: 0, text: '3000 BCE' },
        { left: 40, text: '1 CE' },
        { left: 60, text: '1500' },
        { left: 100, text: '2026' }
      ];
    } else if (zoomFns()) {
      var w = state.zoomWindow;
      var step = Logic.tickStepForSpan(w.hi - w.lo);
      var first = Math.ceil(w.lo / step) * step;
      for (var c = first; c <= w.hi; c += step) {
        var year = Logic.coordToYear(c);
        labels.push({
          left: 100 * Logic.windowFractionForYear(w, year),
          text: formatYear(year).replace(' CE', '')
        });
      }
      /* Always label both window bounds. */
      var loYear = Logic.coordToYear(w.lo);
      var hiYear = Logic.coordToYear(w.hi);
      if (!labels.length || labels[0].left > 4) {
        labels.unshift({ left: 0, text: formatYear(loYear).replace(' CE', '') });
      }
      if (labels[labels.length - 1].left < 96) {
        labels.push({ left: 100, text: formatYear(hiYear).replace(' CE', '') });
      }
    }
    labels.forEach(function (label) {
      var span = document.createElement('span');
      span.style.left = label.left + '%';
      span.textContent = label.text;
      ticks.appendChild(span);
    });
  }

  function setZoomWindow(window) {
    state.zoomWindow = window;
    if (window && zoomFns() && !Logic.windowContainsYear(window, state.guessYear)) {
      state.zoomWindow = Logic.ensureYearVisible(window, state.guessYear);
    }
    renderZoom();
    /* Reposition the thumb for the (unchanged) selected year. */
    el['guess-slider'].value = sliderPosForYear(state.guessYear);
  }

  function zoomStep(direction) {
    if (!zoomFns()) return;
    var span = state.zoomWindow
      ? state.zoomWindow.hi - state.zoomWindow.lo
      : Logic.TIMELINE_FULL_SPAN;
    var next = Logic.steppedZoomSpan(span, direction);
    if (next === null) { setZoomWindow(null); return; }
    setZoomWindow(Logic.zoomWindow(state.guessYear, next));
  }

  function zoomBy(factor, anchorYear) {
    if (!zoomFns()) return;
    var next = Logic.zoomWindowBy(state.zoomWindow, anchorYear, factor);
    if (next.hi - next.lo >= Logic.TIMELINE_FULL_SPAN - 0.5) next = null;
    setZoomWindow(next);
  }

  function setGuess(year, source) {
    state.guessYear = clampYear(year);
    var y = state.guessYear;
    /* Typing a year outside the zoom window slides the window to it. */
    if (state.zoomWindow && zoomFns() &&
        !Logic.windowContainsYear(state.zoomWindow, y)) {
      state.zoomWindow = Logic.ensureYearVisible(state.zoomWindow, y);
    }
    el['guess-display'].textContent = formatYear(y);
    el['guess-slider'].value = sliderPosForYear(y);
    el['guess-slider'].setAttribute('aria-valuetext', formatYear(y));
    if (source !== 'number') el['guess-year'].value = Math.abs(y);
    el['guess-era'].value = y < 0 ? 'BCE' : 'CE';
    el['guess-year'].max = y < 0 ? -MIN_YEAR : MAX_YEAR;
    renderZoom();
  }

  function onSlider() {
    setGuess(yearForSliderPos(Number(el['guess-slider'].value)), 'slider');
  }

  function onYearInput() {
    var raw = el['guess-year'].value;
    var magnitude = Math.floor(Math.abs(Number(raw)));
    if (!raw || !isFinite(magnitude) || magnitude < 1) return;
    var sign = el['guess-era'].value === 'BCE' ? -1 : 1;
    setGuess(sign * magnitude, 'number');
  }

  function onYearCommit() {
    setGuess(state.guessYear); /* normalizes the typed value */
  }

  function onEraChange() {
    var magnitude = Math.abs(state.guessYear);
    setGuess(el['guess-era'].value === 'BCE' ? -magnitude : magnitude);
  }

  /* ---------- Confirm & reveal ---------- */

  function confirmGuess() {
    var s = state.session;
    if (!s || s.phase !== 'guess') return;
    var item = currentItem();
    var scored = logicScore(item, state.guessYear);
    if (!scored) {
      showBanner('Scoring is unavailable — the game logic did not load. Reload the page to try again.',
        'Reload', function () { window.location.reload(); });
      return;
    }
    s.guesses.push({
      itemId: item.id,
      guessYear: state.guessYear,
      correctYear: item.year,
      points: scored.points,
      offBy: scored.offBy
    });
    s.phase = 'reveal';
    saveSession();
    renderCard();
    el['reveal-heading'].focus();
  }

  function renderReveal(guess) {
    var s = state.session;
    var item = currentItem();
    el['guess-panel'].hidden = true;
    el['reveal-panel'].hidden = false;

    var offBy = typeof guess.offBy === 'number'
      ? guess.offBy : Math.abs(guess.guessYear - item.year);
    el['reveal-points'].textContent = '+' + formatPoints(guess.points);
    el['reveal-heading'].textContent = formatYear(item.year);
    if (offBy === 0) {
      el['reveal-offby'].textContent = 'Exact year. The archive salutes you.';
    } else {
      el['reveal-offby'].textContent =
        'You said ' + formatYear(guess.guessYear) + ' — ' +
        formatPoints(offBy) + (offBy === 1 ? ' year' : ' years') +
        (guess.guessYear > item.year ? ' too late.' : ' too early.');
    }
    el['reveal-blurb'].textContent = item.blurb || '';

    if (item.type === 'quote' && item.attribution) {
      el['reveal-attribution'].textContent = 'Words of ' + cleanAttribution(item.attribution) + '.';
      el['reveal-attribution'].hidden = false;
    } else {
      el['reveal-attribution'].hidden = true;
    }

    var creditBits = [];
    if (item.credit) creditBits.push('Photograph: ' + item.credit);
    if (item.license) creditBits.push(item.license);
    if (creditBits.length) {
      el['reveal-credit'].textContent = creditBits.join(' · ');
      el['reveal-credit'].hidden = false;
    } else {
      el['reveal-credit'].hidden = true;
    }

    var sourceEl = el['reveal-source'];
    sourceEl.replaceChildren();
    if (item.source && item.source.name) {
      sourceEl.appendChild(document.createTextNode('Source: '));
      if (item.source.url && /^https?:\/\//.test(item.source.url)) {
        var a = document.createElement('a');
        a.href = item.source.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = item.source.name;
        sourceEl.appendChild(a);
      } else {
        sourceEl.appendChild(document.createTextNode(item.source.name));
      }
      sourceEl.hidden = false;
    } else {
      sourceEl.hidden = true;
    }

    el['btn-next'].textContent =
      s.index + 1 >= s.items.length ? 'See your result' : 'Next card';
    announce(formatYear(item.year) + '. ' + formatPoints(guess.points) + ' points.');
  }

  function nextCard() {
    var s = state.session;
    if (!s || s.phase !== 'reveal') return;
    if (s.index + 1 >= s.items.length) {
      completeSession();
      return;
    }
    s.index += 1;
    s.phase = 'guess';
    saveSession();
    renderCard();
  }

  function completeSession() {
    var s = state.session;
    s.phase = 'complete';
    if (s.mode === 'daily' && !s.counted) {
      state.stats = recordDailyCompletion(state.stats, s.date, sessionTotal(s));
      lsSet(LS_STATS, state.stats);
      s.counted = true;
    }
    saveSession();
    renderHeader();
    renderResults();
  }

  /* ---------- Results ---------- */

  function renderResults() {
    var s = state.session;
    var total = sessionTotal(s);
    showScreen('results', true);

    el['results-kicker'].textContent = s.mode === 'daily'
      ? 'Daily #' + (s.dailyNumber != null ? s.dailyNumber : '—') + ' · final tally'
      : 'Practice set · final tally';
    el['results-total'].textContent = formatPoints(total);

    var verdict = logicVerdict(total);
    if (verdict) {
      el['results-verdict'].textContent = verdict;
      el['results-verdict'].hidden = false;
    } else {
      el['results-verdict'].hidden = true;
    }

    var rows = el['results-rows'];
    rows.replaceChildren();
    s.guesses.forEach(function (g, i) {
      var item = s.items[i];
      var li = document.createElement('li');

      var emoji = document.createElement('span');
      emoji.className = 'row-emoji';
      emoji.textContent = logicEmoji(g.points) || '·';
      li.appendChild(emoji);

      var main = document.createElement('span');
      main.className = 'row-main';
      var prompt = document.createElement('span');
      prompt.className = 'row-prompt';
      prompt.textContent = item ? (item.type === 'quote' ? cleanQuote(item.prompt) : item.prompt) : '';
      prompt.title = item ? item.prompt : '';
      main.appendChild(prompt);
      var years = document.createElement('span');
      years.className = 'row-years';
      years.textContent =
        'You ' + formatYear(g.guessYear) + ' · Answer ' + formatYear(g.correctYear);
      main.appendChild(years);
      li.appendChild(main);

      var pts = document.createElement('span');
      pts.className = 'row-points';
      pts.textContent = formatPoints(g.points);
      li.appendChild(pts);

      rows.appendChild(li);
    });

    el['btn-share'].hidden = s.mode !== 'daily';
    el['share-note'].textContent = '';
    el['btn-results-practice'].textContent =
      s.mode === 'daily' ? 'Practice a set' : 'Practice another set';

    updateCountdown();
    announce('Set complete. ' + formatPoints(total) + ' of ' + formatPoints(MAX_SCORE) + '.');
  }

  function updateCountdown() {
    var s = state.session;
    if (!s || s.mode !== 'daily' || s.phase !== 'complete' ||
        el['screen-results'].hidden) {
      el['results-countdown'].textContent = '';
      return;
    }
    if (logicTodayET() !== state.today) {
      el['results-countdown'].textContent = 'A new daily set has arrived — refresh the page to play it.';
      return;
    }
    el['results-countdown'].textContent =
      'Next set at midnight Eastern, in ' + formatCountdown(msUntilMidnightET()) + '.';
  }

  function shareResult() {
    var s = state.session;
    var payload = {
      dailyNumber: s.dailyNumber,
      date: s.date,
      total: sessionTotal(s),
      maxScore: MAX_SCORE,
      verdict: logicVerdict(sessionTotal(s)),
      streak: displayStreak(state.stats, state.today),
      url: (window.location.href || '').split(/[?#]/)[0] || undefined,
      results: s.guesses.map(function (g, i) {
        return {
          item: s.items[i],
          guessYear: g.guessYear,
          correctYear: g.correctYear,
          points: g.points
        };
      })
    };
    var text = logicShareText(payload);
    function done(ok) {
      el['share-note'].textContent = ok
        ? 'Copied. Paste it wherever you keep score with friends.'
        : 'Copy did not work in this browser. Your tally above is the record.';
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); },
        function () { done(copyFallback(text)); });
    } else {
      done(copyFallback(text));
    }
  }

  function copyFallback(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'absolute';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand && document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }

  /* ---------- Timeline gestures ----------
     Pointer events on the timeline container. One pointer on the
     slider itself is the native range drag (untouched). Two pointers
     = pinch zoom around the midpoint year. One pointer dragging the
     tick strip (below the slider) pans a zoomed window. Wheel zooms
     around the year under the cursor. All handlers preventDefault
     only on the timeline, so the rest of the page scrolls normally. */

  function timelineFraction(event) {
    var rect = el['timeline'].getBoundingClientRect
      ? el['timeline'].getBoundingClientRect() : null;
    if (!rect || !rect.width) return 0.5;
    var f = (event.clientX - rect.left) / rect.width;
    return Math.max(0, Math.min(1, f));
  }

  function yearAtFraction(fraction) {
    return yearForSliderPos(fraction * 1000);
  }

  function wireTimelineGestures() {
    var timeline = el['timeline'];
    var pointers = {}; /* pointerId -> {x, y} */
    var pinch = null;  /* {startDist, startWindow, anchorYear, startMidX} */
    var pan = null;    /* {startX, startWindow} */

    function pointerList() {
      return Object.keys(pointers).map(function (k) { return pointers[k]; });
    }

    timeline.addEventListener('pointerdown', function (event) {
      pointers[event.pointerId] = { x: event.clientX, y: event.clientY };
      var list = pointerList();
      if (list.length === 2) {
        var dx = list[0].x - list[1].x;
        var dy = list[0].y - list[1].y;
        pinch = {
          startDist: Math.max(1, Math.sqrt(dx * dx + dy * dy)),
          startWindow: state.zoomWindow,
          anchorYear: yearAtFraction(timelineFraction(event)),
          startGuess: state.guessYear
        };
        pan = null;
        if (event.preventDefault) event.preventDefault();
      } else if (list.length === 1 && state.zoomWindow &&
                 event.target === el['timeline-ticks']) {
        pan = { startX: event.clientX, startWindow: state.zoomWindow };
      }
    });

    timeline.addEventListener('pointermove', function (event) {
      if (!pointers[event.pointerId]) return;
      pointers[event.pointerId] = { x: event.clientX, y: event.clientY };
      var list = pointerList();
      if (pinch && list.length === 2) {
        if (event.preventDefault) event.preventDefault();
        var dx = list[0].x - list[1].x;
        var dy = list[0].y - list[1].y;
        var dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
        /* Zoom from the pinch-start window each move: no accumulation
           error, no jumpiness. Selected year itself does not move. */
        var next = Logic.zoomWindowBy(
          pinch.startWindow, pinch.anchorYear, dist / pinch.startDist);
        if (next.hi - next.lo >= Logic.TIMELINE_FULL_SPAN - 0.5) next = null;
        state.guessYear = pinch.startGuess;
        setZoomWindow(next);
        el['guess-display'].textContent = formatYear(state.guessYear);
        el['guess-year'].value = Math.abs(state.guessYear);
        el['guess-era'].value = state.guessYear < 0 ? 'BCE' : 'CE';
      } else if (pan && list.length === 1) {
        if (event.preventDefault) event.preventDefault();
        var rect = timeline.getBoundingClientRect
          ? timeline.getBoundingClientRect() : null;
        if (!rect || !rect.width) return;
        var span = pan.startWindow.hi - pan.startWindow.lo;
        var deltaYears = -(event.clientX - pan.startX) / rect.width * span;
        setZoomWindow(Logic.panWindow(pan.startWindow, deltaYears));
      }
    });

    function endPointer(event) {
      delete pointers[event.pointerId];
      if (pointerList().length < 2) pinch = null;
      if (pointerList().length === 0) pan = null;
    }
    timeline.addEventListener('pointerup', endPointer);
    timeline.addEventListener('pointercancel', endPointer);

    timeline.addEventListener('wheel', function (event) {
      if (!zoomFns()) return;
      if (event.preventDefault) event.preventDefault();
      var factor = Math.exp(-(event.deltaY || 0) * 0.0016);
      zoomBy(factor, yearAtFraction(timelineFraction(event)));
    }, { passive: false });

    timeline.addEventListener('dblclick', function (event) {
      if (event.preventDefault) event.preventDefault();
      zoomStep(1);
    });

    el['guess-slider'].addEventListener('keydown', function (event) {
      if (event.key === '+' || event.key === '=') {
        event.preventDefault(); zoomStep(1);
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault(); zoomStep(-1);
      } else if (event.key === '0') {
        event.preventDefault(); setZoomWindow(null);
      }
    });
  }

  /* ---------- Wiring & boot ---------- */

  function wire() {
    el['banner-retry'].addEventListener('click', function () {
      if (state.bannerAction) state.bannerAction();
    });
    el['btn-play-daily'].addEventListener('click', startDaily);
    PRACTICE_MODES.forEach(function (mode) {
      el['mode-' + mode].addEventListener('click', function () {
        setPracticeMode(mode);
      });
    });
    el['btn-play-practice'].addEventListener('click', function () { startPractice(null); });
    el['btn-zoom-in'].addEventListener('click', function () { zoomStep(1); });
    el['btn-zoom-out'].addEventListener('click', function () { zoomStep(-1); });
    el['btn-zoom-reset'].addEventListener('click', function () { setZoomWindow(null); });
    wireTimelineGestures();
    el['guess-slider'].addEventListener('input', onSlider);
    el['guess-year'].addEventListener('input', onYearInput);
    el['guess-year'].addEventListener('change', onYearCommit);
    el['guess-era'].addEventListener('change', onEraChange);
    el['btn-confirm'].addEventListener('click', confirmGuess);
    el['btn-next'].addEventListener('click', nextCard);
    el['btn-quit-game'].addEventListener('click', function () {
      var s = state.session;
      if (s && s.mode === 'practice') {
        lsRemove(LS_PRACTICE);
        state.session = null;
      }
      renderHome();
      showScreen('home', true);
    });
    el['btn-share'].addEventListener('click', shareResult);
    el['btn-results-practice'].addEventListener('click', function () {
      var lastFilter = state.session && state.session.filter;
      lsRemove(LS_PRACTICE);
      startPractice(lastFilter || { era: 'all', type: 'all' });
    });
    el['btn-results-home'].addEventListener('click', function () {
      renderHome();
      showScreen('home', true);
    });
  }

  function loadLibrary() {
    el['loading'].hidden = false;
    el['loading'].textContent = 'Opening the archive…';
    return fetch('data/library.json', { cache: 'no-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        var items = Array.isArray(data) ? data : data.items;
        if (!Array.isArray(items)) throw new Error('unexpected shape');
        state.library = items.filter(isValidItem);
        state.byId = {};
        state.library.forEach(function (item) { state.byId[item.id] = item; });
        if (state.library.length < SET_SIZE) throw new Error('too few cards');
      });
  }

  var wired = false;
  var erasPopulated = false;

  function boot() {
    IDS.forEach(function (id) { el[id] = document.getElementById(id); });
    if (!wired) { wire(); wired = true; }
    setPracticeMode(lsGet('dustline.v1.practiceMode') || 'all');

    if (!Logic) {
      el['loading'].hidden = true;
      showBanner('The game logic (js/game-logic.js) did not load, so no set can be dealt. Reload the page; if it persists, the file is missing from the site.',
        'Reload', function () { window.location.reload(); });
      return;
    }

    state.today = logicTodayET();
    state.dailyNumber = logicDailyNumber(state.today);
    var storedStats = lsGet(LS_STATS) || {};
    /* Tolerate the pre-reconciliation key names, just in case. */
    if (!storedStats.lastPlayedDate && storedStats.lastCompletedDate) {
      storedStats.lastPlayedDate = storedStats.lastCompletedDate;
    }
    if (storedStats.maxStreak === undefined && storedStats.longestStreak !== undefined) {
      storedStats.maxStreak = storedStats.longestStreak;
    }
    if (storedStats.bestScore === undefined && storedStats.bestTotal !== undefined) {
      storedStats.bestScore = storedStats.bestTotal;
    }
    if (storedStats.totalScore === undefined && storedStats.totalPoints !== undefined) {
      storedStats.totalScore = storedStats.totalPoints;
    }
    state.stats = Object.assign(defaultStats(), storedStats);
    renderHeader();

    loadLibrary().then(function () {
      hideBanner();
      if (!erasPopulated) { populateEras(); erasPopulated = true; }
      renderHome();
      var daily = storedDaily();
      if (daily && daily.phase === 'complete') {
        state.session = daily;
        renderResults();
      } else {
        showScreen('home', false);
      }
      if (state.countdownTimer) clearInterval(state.countdownTimer);
      state.countdownTimer = setInterval(updateCountdown, 1000);
    }).catch(function () {
      el['loading'].hidden = true;
      showBanner('The archive could not be opened — data/library.json did not load. Check your connection and try again.',
        'Try again', function () { hideBanner(); boot(); });
    });
  }

  /* Exposed for tests and debugging; not part of the game API. */
  window.DustlineApp = {
    formatYear: formatYear,
    sliderToYear: sliderToYear,
    yearToSlider: yearToSlider,
    clampYear: clampYear,
    msUntilMidnightET: msUntilMidnightET,
    setPracticeMode: setPracticeMode,
    setGuess: setGuess,
    zoomStep: zoomStep,
    setZoomWindow: setZoomWindow,
    _state: state
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
