// Finger drags on the graph sheets, at phone size, with real touch input (Chrome's DevTools protocol).
//   node dev/fake-ha/serve.js        (in another window)
//   node dev/test-touch.mjs [count]  (needs playwright-core and Edge or Chrome; count of random drags per graph, default 40)
// Opens the fake floor plan page with a tall page behind it, opens a room's sheet and then its
// "More" history sheet, and drags a finger around each graph in many random paths, mostly up and
// down. Checks that the page behind never scrolls, the browser never takes the drag over
// (pointercancel), and the graph's cursor stays under the finger until it lifts. Then drags on the
// scrim and the sheet's heading, which mustn't scroll the page either.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let pw;
try {
  pw = require('playwright-core');
} catch {
  pw = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
}
const N = Number(process.argv[2]) || 40;
const URL_ = process.env.FAKE_URL || 'http://127.0.0.1:8765/floor';

let pass = 0;
let fail = 0;
const ok = (cond, msg) => {
  if (cond) pass++;
  else {
    fail++;
    console.log('  FAIL', msg);
  }
};

// A seeded random, so a failure can be repeated.
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

const browser = await pw.chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await page.goto(URL_);
await page.waitForFunction(() => window.card && window.card.shadowRoot && window.card.shadowRoot.querySelector('.room'));
// A tall page behind the card, scrolled part way, so any scroll shows.
await page.evaluate(() => {
  const above = document.createElement('div');
  above.style.height = '600px';
  document.body.insertBefore(above, document.body.firstChild);
  const below = document.createElement('div');
  below.style.height = '3000px';
  document.body.appendChild(below);
  window.scrollTo(0, 300);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const touch = (type, x, y) =>
  cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }] });

// One drag along pts; `during` runs before the finger lifts and returns what to check.
async function drag(pts, during) {
  await touch('touchStart', pts[0][0], pts[0][1]);
  await sleep(30);
  for (const [x, y] of pts.slice(1)) {
    await touch('touchMove', x, y);
    await sleep(12);
  }
  await sleep(40);
  const seen = during ? await during() : null;
  await touch('touchEnd');
  await sleep(60);
  return seen;
}

// A random path starting inside rect r: mostly vertical swings, some sideways movement.
function path(r) {
  const x0 = r.x + 20 + rnd() * (r.w - 40);
  const y0 = r.y + 10 + rnd() * (r.h - 20);
  const pts = [[x0, y0]];
  const steps = 8 + Math.floor(rnd() * 18);
  const amp = 40 + rnd() * 260;
  const dir = rnd() < 0.5 ? -1 : 1;
  let x = x0;
  for (let i = 1; i <= steps; i++) {
    x = Math.min(r.x + r.w - 6, Math.max(r.x + 6, x + (rnd() - 0.5) * 30));
    const y = y0 + dir * Math.sin((i / steps) * Math.PI * (rnd() < 0.3 ? 2 : 1)) * amp;
    pts.push([x, Math.min(835, Math.max(8, y))]);
  }
  return pts;
}

// Watches a graph svg for pointercancel, in the page.
async function watch(getSvg) {
  await page.evaluate(`(() => { const svg = (${getSvg})(); window.__cancels = 0; svg.addEventListener('pointercancel', () => window.__cancels++); })()`);
}

async function testGraph(label, getSvg, cursorShown) {
  console.log(label);
  await watch(getSvg);
  const rect = () => page.evaluate(`(() => { const b = (${getSvg})().getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: Math.min(b.height, innerHeight - b.top) }; })()`);
  await sleep(500);
  const r0 = await rect();
  ok(r0.w > 100 && r0.h > 50, `${label}: graph is on screen (${JSON.stringify(r0)})`);
  for (let i = 0; i < N; i++) {
    const pts = path(await rect());
    const before = await page.evaluate(() => window.scrollY);
    const seen = await drag(pts, () => page.evaluate(`({ y: window.scrollY, c: window.__cancels, cur: (${cursorShown})() })`));
    const after = await page.evaluate(() => window.scrollY);
    const tag = `${label} drag ${i + 1} from (${pts[0].map(Math.round)}) through ${pts.length} points`;
    ok(seen.y === before && after === before, `${tag}: the page behind scrolled (${before} → ${seen.y} → ${after})`);
    ok(seen.c === 0, `${tag}: the browser took the drag over (pointercancel)`);
    ok(seen.cur, `${tag}: the cursor was gone before the finger lifted`);
    await page.evaluate(() => (window.__cancels = 0));
  }
}

async function testStill(label, rect) {
  for (let i = 0; i < 10; i++) {
    const pts = path(rect);
    const before = await page.evaluate(() => window.scrollY);
    await drag(pts);
    const after = await page.evaluate(() => window.scrollY);
    ok(after === before, `${label} drag ${i + 1}: the page behind scrolled (${before} → ${after})`);
  }
}

// The room's sheet (the first room with a reading)
const room = await page.evaluate(() => {
  const g = [...window.card.shadowRoot.querySelectorAll('.room')].find((x) => /°/.test(x.textContent));
  const b = g.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
});
await page.touchscreen.tap(room.x, room.y);
await page.waitForFunction(() => {
  const d = document.querySelector('floor-plan-room-dialog');
  return d && d.shadowRoot && d.shadowRoot.querySelector('.fig svg .cur');
});
const fpSvg = `() => document.querySelector('floor-plan-room-dialog').shadowRoot.querySelector('.fig svg')`;
const fpCur = `() => { const c = document.querySelector('floor-plan-room-dialog').shadowRoot.querySelector('.fig svg .cur'); return !!c && c.style.display !== 'none'; }`;
await testGraph('Room sheet graph', fpSvg, fpCur);
const head = await page.evaluate(() => {
  const b = document.querySelector('floor-plan-room-dialog').shadowRoot.querySelector('.top').getBoundingClientRect();
  return { x: b.left, y: b.top, w: b.width, h: Math.max(30, b.height) };
});
await testStill('Room sheet heading', head);

// Its "More" history sheet
await page.evaluate(() => document.querySelector('floor-plan-room-dialog').shadowRoot.querySelector('.more').click());
await page.waitForFunction(() => {
  const d = document.querySelector('heating-history-dialog');
  return d && d.shadowRoot && d.shadowRoot.querySelector('.plot svg .cursor');
});
const hSvg = `() => document.querySelector('heating-history-dialog').shadowRoot.querySelector('.plot svg')`;
const hCur = `() => { const c = document.querySelector('heating-history-dialog').shadowRoot.querySelector('.plot svg .cursor'); return !!c && c.style.display !== 'none'; }`;
await testGraph('History sheet graph', hSvg, hCur);
const top = await page.evaluate(() => {
  const s = document.querySelector('heating-history-dialog').shadowRoot.querySelector('.sheet').getBoundingClientRect();
  return { x: 20, y: 20, w: 350, h: Math.max(40, s.top - 40) };
});
if (top.h > 60) await testStill('History sheet scrim', top);
const hhead = await page.evaluate(() => {
  const b = document.querySelector('heating-history-dialog').shadowRoot.querySelector('.top').getBoundingClientRect();
  return { x: b.left, y: b.top, w: b.width, h: Math.max(30, b.height) };
});
await testStill('History sheet heading', hhead);

// A sheet taller than the screen still scrolls itself (but not the page) when dragged off the graph.
console.log('Tall sheet on a short screen');
await page.evaluate(() => document.querySelector('heating-history-dialog').close());
await page.evaluate(() => document.querySelector('floor-plan-room-dialog') && document.querySelector('floor-plan-room-dialog').close());
await sleep(400);
await page.setViewportSize({ width: 390, height: 420 });
const room3 = await page.evaluate(() => {
  const g = [...window.card.shadowRoot.querySelectorAll('.room')].find((x) => /°/.test(x.textContent));
  g.scrollIntoView({ block: 'center' });
  const b = g.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
});
await page.touchscreen.tap(room3.x, room3.y);
await page.waitForFunction(() => document.querySelector('floor-plan-room-dialog')?.shadowRoot?.querySelector('.fig svg'));
await sleep(500);
const tall = await page.evaluate(() => {
  const s = document.querySelector('floor-plan-room-dialog').shadowRoot.querySelector('.sheet');
  const b = s.querySelector('.top').getBoundingClientRect();
  return { over: s.scrollHeight - s.clientHeight, x: b.left + b.width / 2, y: b.top + b.height / 2 };
});
ok(tall.over > 20, `the room sheet is taller than a 420 px screen (by ${tall.over} px)`);
const y0 = await page.evaluate(() => window.scrollY);
await drag([[tall.x, tall.y + 10], ...Array.from({ length: 12 }, (_, i) => [tall.x, tall.y + 10 - (i + 1) * 12])]);
await sleep(400);
const after = await page.evaluate(() => ({ y: window.scrollY, top: document.querySelector('floor-plan-room-dialog').shadowRoot.querySelector('.sheet').scrollTop }));
ok(after.top > 20, `dragging the tall sheet up scrolled it (scrollTop ${after.top})`);
ok(after.y === y0, `dragging the tall sheet didn't scroll the page behind (${y0} → ${after.y})`);

await browser.close();
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
