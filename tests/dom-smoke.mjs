/* Frontend smoke test with a minimal fake DOM (no jsdom dependency).
   Run: node tests/dom-smoke.mjs
   Loads tests/stub-logic.js + js/app.js against tests/fixture-library.json
   and plays a full daily, a reload, and a practice set. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');
const fixture = JSON.parse(readFileSync(join(root, 'tests/fixture-library.json'), 'utf8'));
const stubLogic = readFileSync(join(root, 'tests/stub-logic.js'), 'utf8');
const realLogic = readFileSync(join(root, 'js/game-logic.js'), 'utf8');
const appJs = readFileSync(join(root, 'js/app.js'), 'utf8');

/* --- minimal DOM --- */
class El {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.attrs = {};
    this.listeners = {};
    this.hidden = false;
    this.value = '';
    this.className = '';
    this._text = '';
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent ?? '').join('');
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  appendChild(child) { this.children.push(child); return child; }
  removeChild(child) { this.children = this.children.filter((c) => c !== child); }
  replaceChildren(...nodes) { this.children = nodes; this._text = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type) { (this.listeners[type] || []).forEach((fn) => fn({ target: this })); }
  click() { this.fire('click'); }
  focus() { this.focused = true; }
  select() {}
}

/* Defaults mirroring index.html form values. */
const DEFAULTS = {
  'practice-era': 'all', 'practice-type': 'all',
  'guess-era': 'CE', 'guess-year': '1000', 'guess-slider': '533',
};
const HIDDEN_INITIALLY = new Set([
  'banner', 'banner-retry', 'screen-home', 'screen-game', 'screen-results',
  'item-era', 'item-media', 'item-image-fallback', 'item-quote',
  'item-attribution', 'reveal-panel', 'reveal-attribution', 'reveal-credit',
  'reveal-source', 'results-verdict',
]);

function makeWorld({ storage, fetchOk = true, loadLogic = 'stub', stubEpoch = null }) {
  const ids = [...indexHtml.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  const byId = {};
  for (const id of ids) {
    const el = new El('div', id);
    if (id in DEFAULTS) el.value = DEFAULTS[id];
    if (HIDDEN_INITIALLY.has(id)) el.hidden = true;
    byId[id] = el;
  }
  const clipboard = { text: null };
  const sandbox = {
    console,
    Intl, Date, Math, JSON, Promise,
    setInterval: () => 1,
    clearInterval: () => {},
    document: {
      readyState: 'complete',
      body: new El('body'),
      getElementById: (id) => byId[id] || null,
      createElement: (tag) => new El(tag),
      createTextNode: (text) => ({ textContent: text }),
      addEventListener: () => {},
    },
    navigator: {
      clipboard: { writeText: async (t) => { clipboard.text = t; } },
    },
    localStorage: storage,
    location: { href: 'https://example.test/dustline/', reload: () => { sandbox.reloaded = true; } },
    fetch: async (url) => {
      assert.equal(url, 'data/library.json');
      if (!fetchOk) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => fixture };
    },
  };
  sandbox.window = sandbox;
  if (stubEpoch) sandbox.__DUSTLINE_STUB_EPOCH__ = stubEpoch;
  vm.createContext(sandbox);
  if (loadLogic === 'stub') vm.runInContext(stubLogic, sandbox);
  if (loadLogic === 'real') vm.runInContext(realLogic, sandbox);
  vm.runInContext(appJs, sandbox);
  return { sandbox, byId, clipboard };
}

function makeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const tick = () => new Promise((r) => setImmediate(r));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }

/* --- fixture sanity --- */
check('fixture has 12 items, all types, required fields', () => {
  assert.equal(fixture.items.length, 12);
  for (const t of ['event', 'photo', 'quote']) {
    assert.equal(fixture.items.filter((i) => i.type === t).length, 4, t);
  }
  for (const i of fixture.items) {
    assert.ok(i.id && i.prompt && typeof i.year === 'number' && i.era && i.blurb);
    assert.ok(i.source.name && i.source.url.startsWith('https://'));
    if (i.type === 'photo') assert.ok(i.imageUrl && i.license && i.credit);
    if (i.type === 'quote') assert.ok(i.attribution && typeof i.showAttribution === 'boolean');
  }
  assert.ok(fixture.items.some((i) => i.year < 0), 'has BCE items');
});

/* --- world 1: full daily --- */
const storage = makeStorage();
const w1 = makeWorld({ storage });
await tick(); await tick();

check('home shows after library load, header filled', () => {
  assert.equal(w1.byId['screen-home'].hidden, false);
  assert.match(w1.byId['meta-daily'].textContent, /^Daily #\d+$/);
  assert.equal(w1.byId['meta-streak'].textContent, 'Streak 0');
  assert.ok(w1.byId['practice-era'].children.length >= 4, 'era options populated');
});

const app = w1.sandbox.DustlineApp;
check('slider mapping: endpoints, monotonic, BCE format, countdown', () => {
  assert.equal(app.sliderToYear(0), -3000);
  assert.equal(app.sliderToYear(1000), 2026);
  let prev = -Infinity;
  for (let p = 0; p <= 1000; p += 25) {
    const y = app.sliderToYear(p);
    assert.ok(y > prev, `monotonic at ${p}`);
    assert.notEqual(y, 0);
    prev = y;
  }
  assert.equal(app.formatYear(-44), '44 BCE');
  assert.equal(app.formatYear(1969), '1969 CE');
  assert.ok(Math.abs(app.sliderToYear(app.yearToSlider(1969)) - 1969) <= 2);
  const ms = app.msUntilMidnightET();
  assert.ok(ms > 0 && ms <= 25 * 3600 * 1000, `countdown ${ms}`);
});

w1.byId['btn-play-daily'].click();
check('daily starts: game screen, card 1 of 5, no era hint', () => {
  assert.equal(w1.byId['screen-game'].hidden, false);
  assert.match(w1.byId['progress-label'].textContent, /Card 1 of 5/);
  assert.equal(w1.byId['item-era'].hidden, true);
});

check('slider and numeric input stay in sync, BCE works', () => {
  const slider = w1.byId['guess-slider'];
  slider.value = '0'; slider.fire('input');
  assert.equal(w1.byId['guess-display'].textContent, '3000 BCE');
  assert.equal(w1.byId['guess-era'].value, 'BCE');
  w1.byId['guess-year'].value = '44'; w1.byId['guess-year'].fire('input');
  assert.equal(w1.byId['guess-display'].textContent, '44 BCE');
  w1.byId['guess-era'].value = 'CE'; w1.byId['guess-era'].fire('change');
  assert.equal(w1.byId['guess-display'].textContent, '44 CE');
});

/* Play all five with exact years (read from test-only state handle). */
for (let card = 0; card < 5; card++) {
  const item = app._state.session.items[card];
  w1.byId['guess-era'].value = item.year < 0 ? 'BCE' : 'CE';
  w1.byId['guess-year'].value = String(Math.abs(item.year));
  w1.byId['guess-year'].fire('input');
  w1.byId['btn-confirm'].click();
  check(`card ${card + 1} reveal: exact year, +1,000, source shown`, () => {
    assert.equal(w1.byId['reveal-panel'].hidden, false);
    assert.equal(w1.byId['guess-panel'].hidden, true);
    assert.equal(w1.byId['reveal-points'].textContent, '+1,000');
    assert.match(w1.byId['reveal-offby'].textContent, /Exact year/);
    assert.match(w1.byId['reveal-source'].textContent, /Source:/);
    if (item.type === 'photo') assert.match(w1.byId['reveal-credit'].textContent, /Public domain/);
    if (item.type === 'quote') assert.match(w1.byId['reveal-attribution'].textContent, /Words of/);
  });
  w1.byId['btn-next'].click();
}

check('results: 5,000, verdict, 5 rows, countdown, streak 1', () => {
  assert.equal(w1.byId['screen-results'].hidden, false);
  assert.equal(w1.byId['results-total'].textContent, '5,000');
  assert.equal(w1.byId['results-verdict'].textContent, 'Master Chronologist');
  assert.equal(w1.byId['results-rows'].children.length, 5);
  assert.match(w1.byId['results-countdown'].textContent, /midnight Eastern/);
  assert.equal(w1.byId['meta-streak'].textContent, 'Streak 1');
});

w1.byId['btn-share'].click();
await tick();
check('share copies logic share text', () => {
  assert.match(w1.clipboard.text, /Dustline #1 — 5,000\/5,000/);
  assert.match(w1.clipboard.text, /Streak: 1/);
  assert.match(w1.clipboard.text, /example\.test\/dustline/);
  assert.match(w1.byId['share-note'].textContent, /Copied/);
});

/* --- world 2: reload with same storage --- */
const w2 = makeWorld({ storage });
await tick(); await tick();
check('reload after completion goes straight to results (one attempt/day)', () => {
  assert.equal(w2.byId['screen-results'].hidden, false);
  assert.equal(w2.byId['results-total'].textContent, '5,000');
  assert.equal(w2.byId['meta-streak'].textContent, 'Streak 1');
});
w2.byId['btn-results-home'].click();
check('home after completion offers result, not a replay', () => {
  assert.equal(w2.byId['screen-home'].hidden, false);
  assert.match(w2.byId['btn-play-daily'].textContent, /See today/);
  assert.match(w2.byId['stats-line'].textContent, /Played 1/);
});
w2.byId['btn-play-daily'].click();
check('play button after completion returns to results', () => {
  assert.equal(w2.byId['screen-results'].hidden, false);
});

/* --- practice from results, era hint, abandon --- */
w2.byId['btn-results-practice'].click();
check('practice starts with era hint and no share/countdown stakes', () => {
  assert.equal(w2.byId['screen-game'].hidden, false);
  assert.match(w2.byId['progress-label'].textContent, /Practice · Card 1 of 5/);
  assert.equal(w2.byId['item-era'].hidden, false);
  assert.match(w2.byId['btn-quit-game'].textContent, /Abandon/);
});
w2.byId['btn-quit-game'].click();
check('abandoning practice clears it; streak untouched', () => {
  assert.equal(w2.byId['screen-home'].hidden, false);
  assert.match(w2.byId['btn-play-practice'].textContent, /Deal a practice/);
  assert.equal(w2.byId['meta-streak'].textContent, 'Streak 1');
});

/* --- mid-game resume --- */
const storage3 = makeStorage();
const w3 = makeWorld({ storage: storage3 });
await tick(); await tick();
w3.byId['btn-play-daily'].click();
w3.byId['btn-confirm'].click(); /* confirm default 1000 CE */
w3.byId['btn-next'].click();    /* now on card 2 */
const w3b = makeWorld({ storage: storage3 });
await tick(); await tick();
check('mid-game reload offers resume at card 2', () => {
  assert.match(w3b.byId['btn-play-daily'].textContent, /Resume today’s set — card 2 of 5/);
});
w3b.byId['btn-play-daily'].click();
check('resume lands on card 2 with prior points kept', () => {
  assert.match(w3b.byId['progress-label'].textContent, /Card 2 of 5/);
  assert.match(w3b.byId['progress-score'].textContent, /pts/);
});

/* --- missing library --- */
const w4 = makeWorld({ storage: makeStorage(), fetchOk: false });
await tick(); await tick();
check('missing data/library.json shows graceful error with retry', () => {
  assert.equal(w4.byId['banner'].hidden, false);
  assert.match(w4.byId['banner-text'].textContent, /data\/library\.json did not load/);
  assert.equal(w4.byId['banner-retry'].hidden, false);
});

/* --- too-narrow practice filter --- */
w2.byId['practice-era'].value = 'medieval'; /* only 1 fixture card */
w2.byId['btn-play-practice'].click();
check('practice filter with fewer than five cards explains and stays home', () => {
  assert.equal(w2.byId['screen-home'].hidden, false);
  assert.match(w2.byId['practice-note'].textContent, /fewer than five/);
});

/* --- missing game logic --- */
const w5 = makeWorld({ storage: makeStorage(), loadLogic: null });
await tick();
check('missing js/game-logic.js shows graceful error, no crash', () => {
  assert.equal(w5.byId['banner'].hidden, false);
  assert.match(w5.byId['banner-text'].textContent, /game-logic\.js/);
});


/* --- pre-launch: epoch tomorrow (real epoch is 2026-12-16) --- */
const w6 = makeWorld({ storage: makeStorage(), stubEpoch: '2999-01-01' });
await tick(); await tick();
check('pre-launch: daily disabled with opening date, practice still open', () => {
  assert.equal(w6.byId['btn-play-daily'].disabled, true);
  assert.match(w6.byId['daily-state-note'].textContent, /2999-01-01/);
  assert.match(w6.byId['meta-daily'].textContent, /Daily #1 soon/);
});
w6.byId['btn-play-practice'].click();
check('pre-launch practice deals a set', () => {
  assert.equal(w6.byId['screen-game'].hidden, false);
  assert.match(w6.byId['progress-label'].textContent, /Practice/);
});

/* --- real game-logic.js integration (practice path is date-independent) --- */
const w7 = makeWorld({ storage: makeStorage(), loadLogic: 'real' });
await tick(); await tick();
check('real logic: era filter uses logic era keys', () => {
  const values = w7.byId['practice-era'].children.map((o) => o.value);
  assert.deepEqual(values, ['ancient', 'medieval', 'early-modern', 'modern', 'contemporary']);
});
check('real logic: BCE/CE boundary is one year, not two', () => {
  const d = w7.sandbox.DustlineLogic.scoreDetail(1, -1, 2);
  assert.equal(d.errorYears, 1);
});
w7.byId['btn-play-practice'].click();
const realApp = w7.sandbox.DustlineApp;
for (let card = 0; card < 5; card++) {
  const item = realApp._state.session.items[card];
  w7.byId['guess-era'].value = item.year < 0 ? 'BCE' : 'CE';
  w7.byId['guess-year'].value = String(Math.abs(item.year));
  w7.byId['guess-year'].fire('input');
  w7.byId['btn-confirm'].click();
  assert.equal(w7.byId['reveal-points'].textContent, '+1,000', `real scoring card ${card + 1}`);
  w7.byId['btn-next'].click();
}
check('real logic: exact practice set scores 5,000 with real verdict', () => {
  assert.equal(w7.byId['screen-results'].hidden, false);
  assert.equal(w7.byId['results-total'].textContent, '5,000');
  assert.equal(w7.byId['results-verdict'].textContent, 'Master Chronologist');
  assert.equal(w7.byId['btn-share'].hidden, true, 'no share for practice');
});

console.log(`\nAll ${passed} checks passed.`);
