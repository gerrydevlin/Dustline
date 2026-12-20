/*
 * Dustline — pure game logic.
 *
 * Works in the browser (global `DustlineLogic`) and in Node
 * (`module.exports`). No DOM, no storage, no network: every function is
 * deterministic given its inputs, so the frontend owns persistence and
 * rendering while this file owns the rules.
 *
 * ITEM CONTRACT (what the dataset must provide):
 *   {
 *     id:         unique string/number id (required, must be stable),
 *     year:       signed integer year; negative = BCE (-44 means 44 BCE).
 *                 Year 0 does not exist and must not appear in the dataset.
 *     type:       'event' | 'photo' | 'quote'
 *                 ('image'/'picture' are accepted as aliases for 'photo',
 *                  'quotation' for 'quote'),
 *     difficulty: 1 | 2 | 3   ('diff' is accepted as an alias),
 *     ...any other fields (title, prompt, image URL, ...) are passed
 *        through untouched; draws return the original item objects.
 *   }
 *
 * DAILY DRAW ALGORITHM (summary; see createDailySequence for detail):
 *   - Daily #1 is 2026-12-16, rolling over at midnight America/New_York.
 *   - Items are split into three pools by difficulty. Each day draws
 *     exactly 2 x difficulty-1, 2 x difficulty-2, 1 x difficulty-3.
 *   - Each pool is consumed in "blocks": a block is a permutation of the
 *     whole pool, so an item cannot repeat until its pool has cycled.
 *     Block permutations after the first are constrained so an item's
 *     next appearance is at least G slots after its previous one, where
 *     G = min(30 * slotsPerDay, floor(0.9 * poolSize)) (with a small-pool
 *     floor). That guarantees a minimum repeat gap of floor(G /
 *     slotsPerDay) days — a full 30 days whenever the pool is large
 *     enough (difficulty 1/2 pools >= 67 items, difficulty 3 >= 34),
 *     and close to the theoretical maximum (poolSize / slotsPerDay)
 *     when it is not. See guaranteedMinRepeatGapDays().
 *   - Within those constraints, each slot pick is type-aware. The day
 *     gets a seeded type target: one of each type, plus two extra slots
 *     assigned with probabilities proportional to each type's long-run
 *     daily supply from the pools (supply = sum over pools of
 *     slotsPerDay x type share). With a library that is 40% events /
 *     40% photos / 20% quotes within each difficulty pool, supply is
 *     exactly 2/2/1 and the target averages 2 events / 2 photos /
 *     1 quote (50% exactly 2/2/1, 25% 3/1/1, 25% 1/3/1). If the
 *     library's composition cannot sustain 2/2/1 in the long run — no
 *     draw algorithm can beat pool composition while using every item
 *     equally — the target adapts to the achievable supply instead of
 *     draining a scarce type early and leaving later days without it.
 *     Picks prefer, in order: types not yet represented today (the
 *     variety minimum, escalating to a hard override on the last slot),
 *     types still needed to reach today's target, and types that are
 *     behind their pool-share "pace" within the current block (so a
 *     scarce type is spread evenly rather than spent early in a block).
 *     The result is at least one of each type on the overwhelming
 *     majority of days (measured in tests/logic.test.js) whenever the
 *     pools actually contain all three types in sustainable numbers.
 *   - Everything is seeded from strings like
 *     "dustline|v1|diff2|block3", so the same date yields the same
 *     five items for every player, on every device, with no server.
 *     Computing day N simulates days 1..N from the epoch (the type-aware
 *     picks depend on earlier days in the same blocks); even a decade
 *     of days is a few thousand tiny steps.
 *   - IMPORTANT: because draws depend on pool composition, editing the
 *     library (adding/removing/reclassifying items) changes past and
 *     future daily draws. Freeze the library for a season, or bump
 *     options.version and accept that the archive reshuffles.
 *
 * SCORING (summary; full rationale + worked examples in docs/scoring.md):
 *   err   = |coord(guess) - coord(actual)|   (coord handles BCE / no year 0)
 *   age   = max(25, 2026 - coord(actual))
 *   T     = min(170, 8 + 2.5 * sqrt(age)) * difficultyFactor
 *   score = min(1000, round(950 * exp(-err / T) + 50 * exp(-err / 5)))
 *   The second term is the bullseye bonus: up to +50 for an exact year,
 *   decaying over a 5-year scale. Exact = 1000, per-item max 1000,
 *   daily max 5000.
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Constants                                                           */
  /* ------------------------------------------------------------------ */

  var EPOCH_DATE = '2026-12-16'; // Daily #1
  var TIME_ZONE = 'America/New_York';
  var REFERENCE_YEAR = 2026; // fixed so scores never drift with the calendar
  var DEFAULT_VERSION = 'v1'; // seed namespace; bump only with a new library
  var TYPES = ['event', 'photo', 'quote'];
  var DIFFICULTY_SLOTS = [1, 1, 2, 2, 3]; // per-day difficulty mix
  var ITEMS_PER_DAY = 5;
  var MAX_ITEM_SCORE = 1000;
  var MAX_TOTAL_SCORE = 5000;
  var TARGET_REPEAT_GAP_DAYS = 30;

  // Era boundaries (inclusive). Ancient covers everything <= 500 CE,
  // including all BCE years.
  var ERAS = [
    { key: 'ancient', label: 'Ancient', minYear: null, maxYear: 500 },
    { key: 'medieval', label: 'Medieval', minYear: 501, maxYear: 1500 },
    { key: 'early-modern', label: 'Early Modern', minYear: 1501, maxYear: 1800 },
    { key: 'modern', label: 'Modern', minYear: 1801, maxYear: 1945 },
    { key: 'contemporary', label: 'Contemporary', minYear: 1946, maxYear: null }
  ];

  // Emoji bands by per-item score. 🎯 is "bullseye": exact, or close
  // enough that the era-aware curve scores it >= 900 (e.g. off by 1 in
  // 2000, off by ~5 in 1200 BCE).
  var EMOJI_BANDS = [
    { minScore: 900, emoji: '🎯' },
    { minScore: 700, emoji: '🟩' },
    { minScore: 450, emoji: '🟨' },
    { minScore: 225, emoji: '🟧' },
    { minScore: 75, emoji: '🟥' },
    { minScore: 0, emoji: '⬛' }
  ];

  var VERDICT_BANDS = [
    { minScore: 4500, label: 'Master Chronologist' },
    { minScore: 4000, label: 'Historian' },
    { minScore: 3200, label: 'Archivist' },
    { minScore: 2400, label: 'Time Tourist' },
    { minScore: 1500, label: 'Casual Guesser' },
    { minScore: 750, label: 'Lost in Time' },
    { minScore: 0, label: 'Before the Calendar' }
  ];

  // Difficulty widens/narrows the scoring tolerance a little: an easy
  // item should be pinpointed, a hard one gets some slack.
  var DIFFICULTY_TOLERANCE_FACTOR = { 1: 0.85, 2: 1.0, 3: 1.2 };

  /* ------------------------------------------------------------------ */
  /* Seeded RNG: string hash (FNV-1a + finalizer) feeding mulberry32.   */
  /* Uses only Math.imul / unsigned shifts, so results are identical    */
  /* in every JS engine.                                                 */
  /* ------------------------------------------------------------------ */

  function hashSeed(seed) {
    var str = String(seed);
    var h = 0x811c9dc5; // FNV offset basis
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193); // FNV prime
    }
    // Finalizer so similar seeds ("block3" vs "block4") decorrelate.
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  function mulberry32(state) {
    var a = state >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // seededRng(seed) -> function returning floats in [0, 1).
  function seededRng(seed) {
    return mulberry32(hashSeed(seed));
  }

  // Fisher-Yates shuffle of a copy; input array is not mutated.
  function shuffle(array, rng) {
    var out = array.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Dates: epoch numbering + America/New_York "today".                  */
  /* Date strings are 'YYYY-MM-DD'. Day arithmetic is done in UTC so    */
  /* DST never shifts a calendar date.                                   */
  /* ------------------------------------------------------------------ */

  function parseDateStr(dateStr) {
    if (typeof dateStr !== 'string') {
      throw new TypeError('date must be a YYYY-MM-DD string, got: ' + dateStr);
    }
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    if (!m) throw new TypeError('date must be YYYY-MM-DD, got: ' + dateStr);
    var year = Number(m[1]);
    var month = Number(m[2]);
    var day = Number(m[3]);
    var ms = Date.UTC(year, month - 1, day);
    var d = new Date(ms);
    if (
      d.getUTCFullYear() !== year ||
      d.getUTCMonth() !== month - 1 ||
      d.getUTCDate() !== day
    ) {
      throw new RangeError('not a real calendar date: ' + dateStr);
    }
    return { year: year, month: month, day: day, utcMs: ms };
  }

  function formatDateStr(utcMs) {
    var d = new Date(utcMs);
    function pad(n) {
      return (n < 10 ? '0' : '') + n;
    }
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }

  function addDays(dateStr, days) {
    return formatDateStr(parseDateStr(dateStr).utcMs + days * 86400000);
  }

  // Signed whole days from a to b (b - a).
  function daysBetween(a, b) {
    return Math.round((parseDateStr(b).utcMs - parseDateStr(a).utcMs) / 86400000);
  }

  // Today's calendar date in America/New_York for an instant `now`
  // (Date or ms timestamp; defaults to the current time). This is the
  // rollover rule: a new daily appears at midnight ET for everyone,
  // regardless of the player's own timezone.
  function todayET(now) {
    var instant = now === undefined ? new Date() : new Date(now);
    if (isNaN(instant.getTime())) throw new TypeError('todayET: invalid date: ' + now);
    var parts = new Intl.DateTimeFormat('en-US', {
      timeZone: TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(instant);
    var got = {};
    for (var i = 0; i < parts.length; i++) got[parts[i].type] = parts[i].value;
    return got.year + '-' + got.month + '-' + got.day;
  }

  // Daily number for an ET calendar date. 2026-12-16 -> 1. Dates before
  // the epoch return <= 0 (useful for countdowns); dailyDraw rejects them.
  function dailyNumberForDate(dateStr) {
    return daysBetween(EPOCH_DATE, dateStr) + 1;
  }

  function dailyNumberForInstant(now) {
    return dailyNumberForDate(todayET(now));
  }

  function dateStrForDailyNumber(dailyNumber) {
    if (!Number.isInteger(dailyNumber)) {
      throw new TypeError('dailyNumber must be an integer, got: ' + dailyNumber);
    }
    return addDays(EPOCH_DATE, dailyNumber - 1);
  }

  /* ------------------------------------------------------------------ */
  /* Years, eras, item normalization                                     */
  /* ------------------------------------------------------------------ */

  // Map a signed historical year onto a continuous timeline coordinate
  // (astronomical year numbering): 1 CE -> 1, 1 BCE (-1) -> 0,
  // 44 BCE (-44) -> -43. This makes the gap between 1 BCE and 1 CE
  // exactly 1 year, as it should be — there is no year 0.
  // A guess of 0 (a slider may pass through it; the frontend should
  // ideally skip 0) maps to 0.5, the midpoint between 1 BCE and 1 CE,
  // so it is never exact and is half a year from both neighbours.
  function yearCoord(year) {
    if (year > 0) return year;
    if (year < 0) return year + 1;
    return 0.5;
  }

  function formatYear(year) {
    if (!Number.isInteger(year) || year === 0) {
      throw new RangeError('formatYear: year must be a non-zero integer, got: ' + year);
    }
    return year < 0 ? -year + ' BCE' : year + ' CE';
  }

  function eraForYear(year) {
    if (!Number.isInteger(year) || year === 0) {
      throw new RangeError('eraForYear: year must be a non-zero integer, got: ' + year);
    }
    for (var i = 0; i < ERAS.length; i++) {
      var era = ERAS[i];
      if (
        (era.minYear === null || year >= era.minYear) &&
        (era.maxYear === null || year <= era.maxYear)
      ) {
        return era.key;
      }
    }
    throw new RangeError('eraForYear: no era for year ' + year); // unreachable
  }

  // Returns the canonical era key for a key/label input ('early-modern',
  // 'Early Modern', ...), or null if it matches neither. Callers may
  // then fall back to matching a dataset's own era strings verbatim.
  function normalizeEraKey(era) {
    if (era === undefined || era === null) return null;
    var squashed = String(era).toLowerCase().replace(/[\s_-]+/g, '');
    for (var i = 0; i < ERAS.length; i++) {
      if (ERAS[i].key.replace(/-/g, '') === squashed) return ERAS[i].key;
      if (ERAS[i].label.toLowerCase().replace(/\s+/g, '') === squashed) return ERAS[i].key;
    }
    return null;
  }

  function normalizeType(type) {
    var t = String(type).toLowerCase();
    if (t === 'event') return 'event';
    if (t === 'photo' || t === 'image' || t === 'picture') return 'photo';
    if (t === 'quote' || t === 'quotation') return 'quote';
    return null;
  }

  function normalizeDifficulty(item) {
    var d = item.difficulty !== undefined ? item.difficulty : item.diff;
    return d === 1 || d === 2 || d === 3 ? d : null;
  }

  // Validate the library once and return metadata records wrapping the
  // original items. Throws with a specific message on bad data so a
  // dataset mistake fails loudly in development instead of silently
  // skewing draws.
  function normalizeLibrary(library) {
    if (!Array.isArray(library) || library.length === 0) {
      throw new TypeError('library must be a non-empty array of items');
    }
    var seen = {};
    return library.map(function (item, index) {
      if (!item || typeof item !== 'object') {
        throw new TypeError('library[' + index + '] is not an object');
      }
      if (item.id === undefined || item.id === null || item.id === '') {
        throw new TypeError('library[' + index + '] is missing an id');
      }
      var idKey = String(item.id);
      if (seen[idKey]) throw new Error('duplicate item id in library: ' + idKey);
      seen[idKey] = true;
      if (!Number.isInteger(item.year) || item.year === 0) {
        throw new RangeError(
          'item ' + idKey + ': year must be a non-zero integer (negative = BCE), got: ' + item.year
        );
      }
      var type = normalizeType(item.type);
      if (!type) {
        throw new RangeError(
          'item ' + idKey + ': type must be event|photo|quote, got: ' + item.type
        );
      }
      var difficulty = normalizeDifficulty(item);
      if (!difficulty) {
        throw new RangeError(
          'item ' + idKey + ': difficulty must be 1|2|3, got: ' +
            (item.difficulty !== undefined ? item.difficulty : item.diff)
        );
      }
      return {
        item: item,
        id: idKey,
        year: item.year,
        type: type,
        difficulty: difficulty,
        era: eraForYear(item.year),
        // Dataset's own era string, if any (e.g. 'Ancient world'); used
        // only as a practice-filter fallback. The canonical era above
        // is always derived from the year.
        eraLabel: typeof item.era === 'string' ? item.era : null
      };
    });
  }

  // Code-unit comparison (NOT localeCompare, which can vary by locale
  // and would make draws device-dependent).
  function compareIds(a, b) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  /* ------------------------------------------------------------------ */
  /* Daily draw                                                          */
  /* ------------------------------------------------------------------ */

  // Minimum slot separation enforced between consecutive appearances of
  // the same item within a difficulty pool. A "slot" is one draw from
  // that pool; pools are drawn slotsPerDay times per day.
  function minSlotGap(poolSize, slotsPerDay) {
    if (poolSize <= slotsPerDay) return poolSize;
    var gap = Math.min(
      TARGET_REPEAT_GAP_DAYS * slotsPerDay,
      Math.floor(0.9 * poolSize)
    );
    // Small-pool floor: at least enough separation that the same item
    // cannot appear twice in one day (slots within a day are consecutive).
    return Math.max(gap, Math.min(poolSize - 1, slotsPerDay + 1));
  }

  // Guaranteed minimum days between two appearances of the same item
  // from a pool of this size drawn slotsPerDay times a day. Examples:
  // pool 120 @2/day -> 30; pool 60 @2/day -> 27; pool 60 @1/day -> 30;
  // pool 20 @2/day -> 9 (average cycle is 10 days, so 9 is near-maximal).
  function guaranteedMinRepeatGapDays(poolSize, slotsPerDay) {
    return Math.floor(minSlotGap(poolSize, slotsPerDay) / slotsPerDay);
  }

  function createPool(metas, difficulty, slotsPerDay, version) {
    var items = metas.slice().sort(compareIds);
    var poolTypeCounts = { event: 0, photo: 0, quote: 0 };
    items.forEach(function (m) {
      poolTypeCounts[m.type]++;
    });
    return {
      difficulty: difficulty,
      slotsPerDay: slotsPerDay,
      version: version,
      items: items,
      size: items.length,
      poolTypeCounts: poolTypeCounts,
      blockIndex: -1,
      posInBlock: 0,
      prevPos: null, // Map id -> position in previous block
      curPos: null, // Map id -> position in current block
      eligible: [], // items that may be picked at the current position
      pending: [], // items not yet eligible (sorted by prevPos)
      pendingIdx: 0,
      slack: 0, // S = poolSize - minSlotGap; eligibility threshold offset
      remainingTypeCounts: { event: 0, photo: 0, quote: 0 },
      rng: null
    };
  }

  function startBlock(pool) {
    pool.blockIndex++;
    pool.posInBlock = 0;
    pool.curPos = new Map();
    pool.remainingTypeCounts = {
      event: pool.poolTypeCounts.event,
      photo: pool.poolTypeCounts.photo,
      quote: pool.poolTypeCounts.quote
    };
    pool.rng = seededRng(
      'dustline|' + pool.version + '|diff' + pool.difficulty + '|block' + pool.blockIndex
    );
    if (pool.blockIndex === 0 || !pool.prevPos) {
      // First block: no previous appearance to separate from.
      pool.eligible = pool.items.slice();
      pool.pending = [];
      pool.pendingIdx = 0;
      pool.slack = pool.size;
    } else {
      // Item with previous position q becomes eligible at position p
      // when q <= p + slack, i.e. p >= q - slack. Its slot separation
      // is then size + p - q >= size - slack = minSlotGap. Any eligible
      // pick keeps the rest of the block feasible: the not-yet-eligible
      // items always fit into the remaining slots (there are at most
      // slack more remaining slots than not-yet-eligible items), so
      // type-aware picking can never paint itself into a corner.
      pool.slack = pool.size - minSlotGap(pool.size, pool.slotsPerDay);
      pool.pending = pool.items.slice().sort(function (a, b) {
        return pool.prevPos.get(a.id) - pool.prevPos.get(b.id);
      });
      pool.pendingIdx = 0;
      pool.eligible = [];
      advanceEligible(pool);
    }
  }

  function advanceEligible(pool) {
    while (
      pool.pendingIdx < pool.pending.length &&
      pool.prevPos.get(pool.pending[pool.pendingIdx].id) <= pool.posInBlock + pool.slack
    ) {
      pool.eligible.push(pool.pending[pool.pendingIdx]);
      pool.pendingIdx++;
    }
  }

  // Pick the next item from a pool. `day` = { target, picked, slotsLeft }
  // describes today's type target, types already picked today (across
  // all pools), and slots remaining today including this one.
  function pickFromPool(pool, day) {
    if (pool.posInBlock >= pool.size) startBlock(pool);
    advanceEligible(pool);
    if (pool.eligible.length === 0) {
      // Should be unreachable given the feasibility argument above.
      throw new Error('internal error: no eligible items in difficulty ' + pool.difficulty + ' pool');
    }

    // Group eligible indices by type.
    var indicesByType = { event: [], photo: [], quote: [] };
    for (var i = 0; i < pool.eligible.length; i++) {
      indicesByType[pool.eligible[i].type].push(i);
    }

    var remainingSlots = pool.size - pool.posInBlock;
    var bestType = null;
    var bestScore = -Infinity;
    for (var t = 0; t < TYPES.length; t++) {
      var type = TYPES[t];
      if (indicesByType[type].length === 0) continue;
      var need = day.target[type] - day.picked[type];
      var score = 0;
      if (day.picked[type] === 0) {
        // Variety minimum: the first item of each type today matters
        // more than hitting the exact target counts, especially when a
        // type is scarce in the pools (its long-run daily average may
        // be barely above 1, so chasing a target of 2 would drain it
        // and leave later days with none). Escalate as slots run out;
        // on the last slot this is a hard override when available.
        score += 6;
        if (day.slotsLeft === 1) score += 100;
        else if (day.slotsLeft === 2) score += 4;
      } else if (need > 0) {
        // Daily target: prefer types still needed today.
        score += 3;
        if (need >= day.slotsLeft) score += 2;
      } else {
        // Over target today; deeper over is worse.
        score += -3 + need; // need <= 0 here
      }
      // Pacing: if this type's share of the block's remaining items is
      // above its share of the whole pool, it is behind pace (under-used
      // so far in the block) and should be preferred; if below, it has
      // been spent early and should be conserved. This stops scarce
      // types (quotes) being exhausted early in a block.
      var remainingShare = pool.remainingTypeCounts[type] / remainingSlots;
      var poolShare = pool.poolTypeCounts[type] / pool.size;
      score += 30 * (remainingShare - poolShare);
      // Small seeded jitter so type order is not rigidly patterned.
      score += pool.rng() * 0.3;
      if (score > bestScore) {
        bestScore = score;
        bestType = type;
      }
    }

    var candidates = indicesByType[bestType];
    var chosenIdx = candidates[Math.floor(pool.rng() * candidates.length)];
    var chosen = pool.eligible[chosenIdx];
    // Swap-pop removal (eligible order carries no meaning).
    pool.eligible[chosenIdx] = pool.eligible[pool.eligible.length - 1];
    pool.eligible.pop();

    pool.curPos.set(chosen.id, pool.posInBlock);
    pool.posInBlock++;
    pool.remainingTypeCounts[chosen.type]--;
    if (pool.posInBlock >= pool.size) {
      pool.prevPos = pool.curPos; // positions for the next block's constraint
    }
    return chosen;
  }

  // Probabilities for assigning the two "extra" target slots beyond one
  // of each type, derived from each type's long-run daily supply (see
  // header). With supply 2/2/1 this yields {event:.5, photo:.5, quote:0}
  // and targets averaging exactly 2/2/1.
  function extraSlotProbabilities(pools) {
    var supply = { event: 0, photo: 0, quote: 0 };
    [1, 2, 3].forEach(function (d) {
      var pool = pools[d];
      TYPES.forEach(function (t) {
        supply[t] += pool.slotsPerDay * (pool.poolTypeCounts[t] / pool.size);
      });
    });
    var extra = {};
    var total = 0;
    TYPES.forEach(function (t) {
      extra[t] = Math.max(0, supply[t] - 1);
      total += extra[t];
    });
    if (total === 0) return { event: 1 / 3, photo: 1 / 3, quote: 1 / 3 };
    TYPES.forEach(function (t) {
      extra[t] /= total;
    });
    return extra;
  }

  // Seeded daily type target: one of each type plus two extra slots
  // drawn (with replacement) from the extra-slot probabilities. Every
  // target includes at least one of each type, and the average target
  // equals the pools' long-run supply whenever every type's supply is
  // at least 1/day.
  function typeTargetForDay(rng, extraProb) {
    var target = { event: 1, photo: 1, quote: 1 };
    for (var i = 0; i < ITEMS_PER_DAY - TYPES.length; i++) {
      var r = rng();
      var cumulative = 0;
      for (var t = 0; t < TYPES.length; t++) {
        cumulative += extraProb[TYPES[t]];
        if (r < cumulative || t === TYPES.length - 1) {
          target[TYPES[t]]++;
          break;
        }
      }
    }
    return target;
  }

  /*
   * createDailySequence(library, options?) -> { next() }
   * Each next() returns { dailyNumber, dateStr, items } for successive
   * days starting at Daily #1. Use this for simulations / archive
   * precomputation; use dailyDraw() for a single day.
   * options.version: seed namespace string (default 'v1').
   */
  function createDailySequence(library, options) {
    var opts = options || {};
    var version = opts.version === undefined ? DEFAULT_VERSION : String(opts.version);
    var metas = normalizeLibrary(library);
    var slotsByDifficulty = { 1: 0, 2: 0, 3: 0 };
    DIFFICULTY_SLOTS.forEach(function (d) {
      slotsByDifficulty[d]++;
    });
    var pools = {};
    [1, 2, 3].forEach(function (d) {
      var poolMetas = metas.filter(function (m) {
        return m.difficulty === d;
      });
      if (poolMetas.length < slotsByDifficulty[d]) {
        throw new Error(
          'daily draw needs at least ' + slotsByDifficulty[d] +
            ' difficulty-' + d + ' items, library has ' + poolMetas.length
        );
      }
      pools[d] = createPool(poolMetas, d, slotsByDifficulty[d], version);
      startBlock(pools[d]);
    });

    var extraProb = extraSlotProbabilities(pools);
    var dailyNumber = 0;
    return {
      next: function () {
        dailyNumber++;
        var dayRng = seededRng('dustline|' + version + '|day' + dailyNumber);
        var target = typeTargetForDay(dayRng, extraProb);
        // Seeded slot order so no difficulty always picks first/last
        // (which would bias which pool supplies the quote, etc.).
        var slotOrder = shuffle(DIFFICULTY_SLOTS, dayRng);
        var picked = { event: 0, photo: 0, quote: 0 };
        var items = [];
        for (var i = 0; i < slotOrder.length; i++) {
          var meta = pickFromPool(pools[slotOrder[i]], {
            target: target,
            picked: picked,
            slotsLeft: slotOrder.length - i
          });
          picked[meta.type]++;
          items.push(meta.item);
        }
        return {
          dailyNumber: dailyNumber,
          dateStr: dateStrForDailyNumber(dailyNumber),
          items: items
        };
      }
    };
  }

  // The five items for a daily number. Simulates from the epoch, so
  // cost grows linearly with dailyNumber (trivial for any real date).
  function dailyDraw(library, dailyNumber, options) {
    if (!Number.isInteger(dailyNumber) || dailyNumber < 1) {
      throw new RangeError('dailyNumber must be a positive integer, got: ' + dailyNumber);
    }
    var seq = createDailySequence(library, options);
    var result = null;
    for (var n = 0; n < dailyNumber; n++) result = seq.next();
    return result.items;
  }

  function dailyDrawForDate(library, dateStr, options) {
    return dailyDraw(library, dailyNumberForDate(dateStr), options);
  }

  // Today's five items (ET rollover), optionally for instant `now`.
  function todaysDraw(library, now, options) {
    return dailyDraw(library, dailyNumberForInstant(now), options);
  }

  /* ------------------------------------------------------------------ */
  /* Practice draw                                                       */
  /* ------------------------------------------------------------------ */

  /*
   * practiceDraw(library, options?) -> items[]
   * options: {
   *   era:        era key/label filter (e.g. 'ancient', 'Early Modern');
   *               a string matching neither is matched verbatim
   *               (case-insensitive) against items' own `era` field, so
   *               dataset era vocabularies like 'Ancient world' work.
   *               'all'/omitted means no era filter. An era matching
   *               nothing yields an empty result.
   *   type:       'event' | 'photo' | 'quote' filter ('all' = no filter),
   *   difficulty: 1 | 2 | 3 filter (optional extra),
   *   count:      items to draw (default 5),
   *   seed:       seed string/number; pass a random seed per round for
   *               a fresh set, or a fixed seed to reproduce a set.
   *               If omitted, a random seed is generated.
   *   excludeIds: ids to leave out (e.g. items just played)
   * }
   * Draws are without replacement within the set. If the filtered pool
   * is smaller than count, the whole pool is returned (shuffled) rather
   * than padding from outside the filter — the caller decides whether
   * a short set is acceptable.
   */
  function practiceDraw(library, options) {
    var opts = options || {};
    var count = opts.count === undefined ? ITEMS_PER_DAY : opts.count;
    if (!Number.isInteger(count) || count < 1) {
      throw new RangeError('practice count must be a positive integer, got: ' + count);
    }
    var eraKey = null;
    var eraLabelFilter = null;
    if (opts.era !== undefined && opts.era !== null && String(opts.era).toLowerCase() !== 'all') {
      eraKey = normalizeEraKey(opts.era);
      if (!eraKey) eraLabelFilter = String(opts.era).toLowerCase();
    }
    var typeKey = null;
    if (opts.type !== undefined && opts.type !== null && String(opts.type).toLowerCase() !== 'all') {
      typeKey = normalizeType(opts.type);
      if (!typeKey) throw new RangeError('unknown type filter: ' + opts.type);
    }
    var difficultyKey = null;
    if (opts.difficulty !== undefined && opts.difficulty !== null) {
      if (opts.difficulty !== 1 && opts.difficulty !== 2 && opts.difficulty !== 3) {
        throw new RangeError('difficulty filter must be 1|2|3, got: ' + opts.difficulty);
      }
      difficultyKey = opts.difficulty;
    }
    var excluded = {};
    (opts.excludeIds || []).forEach(function (id) {
      excluded[String(id)] = true;
    });
    var seed =
      opts.seed === undefined || opts.seed === null
        ? 'random-' + Date.now() + '-' + Math.random()
        : opts.seed;
    var metas = normalizeLibrary(library).filter(function (m) {
      if (eraKey && m.era !== eraKey) return false;
      if (eraLabelFilter && (!m.eraLabel || m.eraLabel.toLowerCase() !== eraLabelFilter)) return false;
      if (typeKey && m.type !== typeKey) return false;
      if (difficultyKey && m.difficulty !== difficultyKey) return false;
      if (excluded[m.id]) return false;
      return true;
    });
    var rng = seededRng('dustline|practice|' + seed);
    return shuffle(metas, rng)
      .slice(0, count)
      .map(function (m) {
        return m.item;
      });
  }

  /* ------------------------------------------------------------------ */
  /* Timeline zoom windows (pure math for the guess slider)              */
  /*                                                                     */
  /* The slider has two levels. Overview: the full -3000..2026 range    */
  /* on a non-linear scale (frontend-owned). Zoomed: a linear window    */
  /* of years [lo, hi] in astronomical coordinates (see yearCoord),     */
  /* so 1 BCE = 0 and there is no year-0 gap inside a window. Windows   */
  /* are plain {lo, hi} objects; every function returns a fresh,        */
  /* clamped window and never mutates its input.                        */
  /* ------------------------------------------------------------------ */

  var TIMELINE_MIN_YEAR = -3000;
  var TIMELINE_MAX_YEAR = 2026;
  var TIMELINE_MIN_COORD = -2999; // yearCoord(-3000)
  var TIMELINE_MAX_COORD = 2026;
  var TIMELINE_FULL_SPAN = TIMELINE_MAX_COORD - TIMELINE_MIN_COORD; // 5025
  var TIMELINE_MIN_SPAN = 10; // tightest zoom: a decade on screen
  // Button/keyboard zoom steps, widest to tightest. Pinch/wheel zoom
  // is continuous between these; the steps are just resting places.
  var TIMELINE_ZOOM_SPANS = [2000, 1000, 500, 200, 100, 50, 20, 10];

  function coordToYear(coord) {
    var c = Math.round(coord);
    c = Math.max(TIMELINE_MIN_COORD, Math.min(TIMELINE_MAX_COORD, c));
    return c >= 1 ? c : c - 1; // coord 0 -> 1 BCE (-1); never year 0
  }

  // Clamp a window into the timeline, preserving its span by shifting
  // (not squashing) where possible, so panning/zooming at the edges
  // slides along the boundary instead of distorting the scale.
  function clampWindow(lo, hi) {
    var span = hi - lo;
    if (!(span > 0)) span = TIMELINE_MIN_SPAN;
    span = Math.max(TIMELINE_MIN_SPAN, Math.min(TIMELINE_FULL_SPAN, span));
    lo = Math.max(TIMELINE_MIN_COORD, Math.min(TIMELINE_MAX_COORD - span, lo));
    return { lo: lo, hi: lo + span };
  }

  // A window of `span` years centered on a signed historical year.
  function zoomWindow(centerYear, span) {
    var c = yearCoord(centerYear);
    return clampWindow(c - span / 2, c + span / 2);
  }

  // Zoom an existing window by `factor` (>1 zooms in) keeping the
  // anchor year's position within the window fixed, so the year under
  // the player's fingers/cursor stays under them. A null window means
  // the full overview.
  function zoomWindowBy(window, anchorYear, factor) {
    var w = window || { lo: TIMELINE_MIN_COORD, hi: TIMELINE_MAX_COORD };
    var span = w.hi - w.lo;
    var anchorCoord = Math.max(w.lo, Math.min(w.hi, yearCoord(anchorYear)));
    var fraction = span > 0 ? (anchorCoord - w.lo) / span : 0.5;
    var newSpan = Math.max(
      TIMELINE_MIN_SPAN,
      Math.min(TIMELINE_FULL_SPAN, span / factor)
    );
    var lo = anchorCoord - fraction * newSpan;
    return clampWindow(lo, lo + newSpan);
  }

  // Next resting span when stepping zoom in (direction 1) or out (-1)
  // from a current span. Returns null when stepping out past the
  // widest step, meaning "back to the full overview".
  function steppedZoomSpan(span, direction) {
    if (direction > 0) {
      for (var i = 0; i < TIMELINE_ZOOM_SPANS.length; i++) {
        if (TIMELINE_ZOOM_SPANS[i] < span - 0.5) return TIMELINE_ZOOM_SPANS[i];
      }
      return TIMELINE_MIN_SPAN;
    }
    for (var j = TIMELINE_ZOOM_SPANS.length - 1; j >= 0; j--) {
      if (TIMELINE_ZOOM_SPANS[j] > span + 0.5) return TIMELINE_ZOOM_SPANS[j];
    }
    return null;
  }

  function panWindow(window, deltaYears) {
    return clampWindow(window.lo + deltaYears, window.hi + deltaYears);
  }

  // Signed year at a 0..1 fraction across a window (slider position).
  function windowYearAt(window, fraction) {
    var f = Math.max(0, Math.min(1, fraction));
    return coordToYear(window.lo + f * (window.hi - window.lo));
  }

  // 0..1 fraction of a signed year across a window (thumb position).
  // Years outside the window clamp to the nearest edge.
  function windowFractionForYear(window, year) {
    var span = window.hi - window.lo;
    if (span <= 0) return 0.5;
    var f = (yearCoord(year) - window.lo) / span;
    return Math.max(0, Math.min(1, f));
  }

  function windowContainsYear(window, year) {
    var c = yearCoord(year);
    return c >= window.lo && c <= window.hi;
  }

  // Shift a window the minimum amount so a year is visible inside it
  // (used when the player types a year outside the current zoom).
  function ensureYearVisible(window, year) {
    var c = yearCoord(year);
    if (c < window.lo) return clampWindow(c, c + (window.hi - window.lo));
    if (c > window.hi) return clampWindow(c - (window.hi - window.lo), c);
    return { lo: window.lo, hi: window.hi };
  }

  // Human tick interval for a window span: roughly 4-6 labeled ticks.
  function tickStepForSpan(span) {
    var steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
    for (var i = 0; i < steps.length; i++) {
      if (span / steps[i] <= 6) return steps[i];
    }
    return 1000;
  }

  /* ------------------------------------------------------------------ */
  /* Scoring                                                             */
  /* ------------------------------------------------------------------ */

  // Era-aware tolerance scale T (in years) for an item. Older items get
  // a wider tolerance, growing with sqrt(age): doubling the age widens
  // T by ~41%, so 50 years off in 1200 BCE is a good guess while 50
  // years off in 1960 is not. Age is floored at 25 years so very recent
  // items are not impossibly strict, and T is capped at 170 years for
  // the deepest antiquity. See docs/scoring.md.
  function toleranceYears(actualYear, difficulty) {
    if (!Number.isInteger(actualYear) || actualYear === 0) {
      throw new RangeError('actualYear must be a non-zero integer, got: ' + actualYear);
    }
    var d = difficulty === undefined ? 2 : difficulty;
    if (d !== 1 && d !== 2 && d !== 3) {
      throw new RangeError('difficulty must be 1|2|3, got: ' + difficulty);
    }
    var age = Math.max(25, REFERENCE_YEAR - yearCoord(actualYear));
    var base = Math.min(170, 8 + 2.5 * Math.sqrt(age));
    return base * DIFFICULTY_TOLERANCE_FACTOR[d];
  }

  /*
   * scoreDetail(actualYear, guessYear, difficulty?) ->
   *   { score, errorYears, toleranceYears, exact, emoji }
   * guessYear may be 0 (slider passing through the non-existent year);
   * it is treated as the midpoint between 1 BCE and 1 CE. actualYear
   * must be a non-zero integer from the dataset.
   */
  function scoreDetail(actualYear, guessYear, difficulty) {
    if (!Number.isInteger(guessYear)) {
      throw new TypeError('guessYear must be an integer, got: ' + guessYear);
    }
    var tolerance = toleranceYears(actualYear, difficulty); // validates actualYear
    var errorYears = Math.abs(yearCoord(guessYear) - yearCoord(actualYear));
    var raw =
      950 * Math.exp(-errorYears / tolerance) + // era-aware base, max 950
      50 * Math.exp(-errorYears / 5); // bullseye bonus, max +50
    var score = Math.min(MAX_ITEM_SCORE, Math.round(raw));
    return {
      score: score,
      errorYears: errorYears,
      toleranceYears: tolerance,
      exact: errorYears === 0,
      emoji: emojiForScore(score)
    };
  }

  function scoreGuess(actualYear, guessYear, difficulty) {
    return scoreDetail(actualYear, guessYear, difficulty).score;
  }

  function emojiForScore(score) {
    for (var i = 0; i < EMOJI_BANDS.length; i++) {
      if (score >= EMOJI_BANDS[i].minScore) return EMOJI_BANDS[i].emoji;
    }
    return '⬛';
  }

  function verdictForTotal(totalScore) {
    for (var i = 0; i < VERDICT_BANDS.length; i++) {
      if (totalScore >= VERDICT_BANDS[i].minScore) return VERDICT_BANDS[i].label;
    }
    return VERDICT_BANDS[VERDICT_BANDS.length - 1].label;
  }

  /* ------------------------------------------------------------------ */
  /* Streak / stats (pure: state in, new state out; caller persists)     */
  /* ------------------------------------------------------------------ */

  function defaultStats() {
    return {
      lastPlayedDate: null, // 'YYYY-MM-DD' (ET) of last recorded daily
      currentStreak: 0,
      maxStreak: 0,
      gamesPlayed: 0,
      totalScore: 0,
      bestScore: 0
    };
  }

  /*
   * Record a completed daily. Returns a NEW state object; the input is
   * not mutated. Rules:
   *   - Same date as lastPlayedDate: idempotent no-op (first completion
   *     counts; replays/re-renders cannot double-count).
   *   - Exactly the day after lastPlayedDate: streak + 1.
   *   - Any later date (a missed day): streak resets to 1.
   *   - A date before lastPlayedDate (archive backfill): counts toward
   *     games/total/best but does not move the streak or lastPlayedDate.
   * Note the state keeps no history, so the caller must still only call
   * this once per daily; the same-date guard is a safety net, not a log.
   */
  function recordCompletion(state, dateStr, totalScore) {
    parseDateStr(dateStr); // validate
    if (typeof totalScore !== 'number' || isNaN(totalScore) || totalScore < 0 || totalScore > MAX_TOTAL_SCORE) {
      throw new RangeError('totalScore must be between 0 and ' + MAX_TOTAL_SCORE + ', got: ' + totalScore);
    }
    var s = Object.assign(defaultStats(), state || {});
    if (s.lastPlayedDate === dateStr) return s;
    var next = Object.assign({}, s);
    next.gamesPlayed = s.gamesPlayed + 1;
    next.totalScore = s.totalScore + totalScore;
    next.bestScore = Math.max(s.bestScore, totalScore);
    if (!s.lastPlayedDate || daysBetween(s.lastPlayedDate, dateStr) > 0) {
      var gap = s.lastPlayedDate ? daysBetween(s.lastPlayedDate, dateStr) : null;
      next.currentStreak = gap === 1 ? s.currentStreak + 1 : 1;
      next.maxStreak = Math.max(s.maxStreak, next.currentStreak);
      next.lastPlayedDate = dateStr;
    }
    return next;
  }

  // The streak to DISPLAY today: a stored streak is stale (effectively
  // 0) if the last completion was before yesterday, even though the
  // stored value only resets on the next completion.
  function effectiveStreak(state, todayStr) {
    var s = Object.assign(defaultStats(), state || {});
    if (!s.lastPlayedDate) return 0;
    var gap = daysBetween(s.lastPlayedDate, todayStr || todayET());
    return gap === 0 || gap === 1 ? s.currentStreak : 0;
  }

  function statsSummary(state, todayStr) {
    var s = Object.assign(defaultStats(), state || {});
    return {
      gamesPlayed: s.gamesPlayed,
      totalScore: s.totalScore,
      bestScore: s.bestScore,
      averageScore: s.gamesPlayed > 0 ? Math.round(s.totalScore / s.gamesPlayed) : 0,
      currentStreak: effectiveStreak(s, todayStr),
      maxStreak: s.maxStreak,
      lastPlayedDate: s.lastPlayedDate
    };
  }

  /* ------------------------------------------------------------------ */
  /* Share text (spoiler-free: no years, titles, or answers)             */
  /* ------------------------------------------------------------------ */

  function formatNumber(n) {
    // Manual thousands separators: identical output in every locale.
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /*
   * buildShareText({
   *   dailyNumber, totalScore,
   *   itemScores: [n, n, n, n, n]   // or emojis: ['🎯', ...]
   *   streak:     optional; line omitted when 0/absent
   *   url:        optional; appended as its own line
   * }) ->
   *   🏺 Dustline #12 — 3,420/5,000
   *   🎯🟩🟨🟧⬛
   *   🔥 Streak: 4
   */
  function buildShareText(options) {
    var opts = options || {};
    if (!Number.isInteger(opts.dailyNumber) || opts.dailyNumber < 1) {
      throw new RangeError('share dailyNumber must be a positive integer, got: ' + opts.dailyNumber);
    }
    if (typeof opts.totalScore !== 'number' || isNaN(opts.totalScore)) {
      throw new TypeError('share totalScore must be a number, got: ' + opts.totalScore);
    }
    var emojis;
    if (Array.isArray(opts.emojis) && opts.emojis.length > 0) {
      emojis = opts.emojis;
    } else if (Array.isArray(opts.itemScores) && opts.itemScores.length > 0) {
      emojis = opts.itemScores.map(emojiForScore);
    } else {
      throw new TypeError('share needs itemScores or emojis');
    }
    var maxTotal = emojis.length * MAX_ITEM_SCORE;
    var lines = [
      '🏺 Dustline #' + opts.dailyNumber + ' — ' +
        formatNumber(opts.totalScore) + '/' + formatNumber(maxTotal),
      emojis.join('')
    ];
    if (opts.streak && opts.streak > 0) lines.push('🔥 Streak: ' + opts.streak);
    if (opts.url) lines.push(String(opts.url));
    return lines.join('\n');
  }

  /* ------------------------------------------------------------------ */

  var api = {
    // constants
    EPOCH_DATE: EPOCH_DATE,
    TIME_ZONE: TIME_ZONE,
    REFERENCE_YEAR: REFERENCE_YEAR,
    TYPES: TYPES,
    ERAS: ERAS,
    DIFFICULTY_SLOTS: DIFFICULTY_SLOTS,
    ITEMS_PER_DAY: ITEMS_PER_DAY,
    MAX_ITEM_SCORE: MAX_ITEM_SCORE,
    MAX_TOTAL_SCORE: MAX_TOTAL_SCORE,
    EMOJI_BANDS: EMOJI_BANDS,
    VERDICT_BANDS: VERDICT_BANDS,
    DIFFICULTY_TOLERANCE_FACTOR: DIFFICULTY_TOLERANCE_FACTOR,
    // rng
    hashSeed: hashSeed,
    seededRng: seededRng,
    shuffle: shuffle,
    // dates
    todayET: todayET,
    dailyNumberForDate: dailyNumberForDate,
    dailyNumberForInstant: dailyNumberForInstant,
    dateStrForDailyNumber: dateStrForDailyNumber,
    addDays: addDays,
    daysBetween: daysBetween,
    // years / eras
    yearCoord: yearCoord,
    formatYear: formatYear,
    eraForYear: eraForYear,
    // draws
    createDailySequence: createDailySequence,
    dailyDraw: dailyDraw,
    dailyDrawForDate: dailyDrawForDate,
    todaysDraw: todaysDraw,
    practiceDraw: practiceDraw,
    guaranteedMinRepeatGapDays: guaranteedMinRepeatGapDays,
    // timeline zoom
    TIMELINE_MIN_YEAR: TIMELINE_MIN_YEAR,
    TIMELINE_MAX_YEAR: TIMELINE_MAX_YEAR,
    TIMELINE_FULL_SPAN: TIMELINE_FULL_SPAN,
    TIMELINE_MIN_SPAN: TIMELINE_MIN_SPAN,
    TIMELINE_ZOOM_SPANS: TIMELINE_ZOOM_SPANS,
    coordToYear: coordToYear,
    zoomWindow: zoomWindow,
    zoomWindowBy: zoomWindowBy,
    steppedZoomSpan: steppedZoomSpan,
    panWindow: panWindow,
    windowYearAt: windowYearAt,
    windowFractionForYear: windowFractionForYear,
    windowContainsYear: windowContainsYear,
    ensureYearVisible: ensureYearVisible,
    tickStepForSpan: tickStepForSpan,
    // scoring
    toleranceYears: toleranceYears,
    scoreGuess: scoreGuess,
    scoreDetail: scoreDetail,
    emojiForScore: emojiForScore,
    verdictForTotal: verdictForTotal,
    // stats / share
    defaultStats: defaultStats,
    recordCompletion: recordCompletion,
    effectiveStreak: effectiveStreak,
    statsSummary: statsSummary,
    buildShareText: buildShareText,
    formatNumber: formatNumber
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.DustlineLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
