// Tests the chores card's search and highlighting, straight from hearth.js, with no browser.
//   node dev/test-search.mjs
// Part 1 checks what should be found for typical searches. Part 2 tries a few thousand generated
// searches and checks that every highlighted name still reads exactly as the chore's name, with
// no broken, nested or split highlights (the bugs found in the draft on 4 Dec 2026).
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../custom_components/hearth/frontend/hearth.js', import.meta.url), 'utf8');
const esc = src.match(/const esc = \(s\) =>[\s\S]*?\n(?=const )/)[0];
const block = src.slice(src.indexOf('/* ---------- search ----------'), src.indexOf('const CH_CSS'));
const { chSearch, chHi, chWordsOf } = new Function(`${esc}${block}; return { chSearch, chHi, chWordsOf };`)();

// The house's 30 chores (Dec 2026), and the starter search words.
const C = [['Loading dishwasher','','Kitchen'],['Unloading the dishwasher','','Kitchen'],['Clean sink','','Kitchen'],['Cook meal','','Kitchen'],['Tidy kitchen after cooking','','Kitchen'],['Kitchen full clean','','Kitchen'],['Wiping surfaces','small','Kitchen'],['Wiping surfaces','medium','Kitchen'],['Wiping surfaces','large','Kitchen'],
  ['Hoovering','small','Cleaning'],['Hoovering','large','Cleaning'],['Bathroom full clean','upstairs','Cleaning'],['Bathroom full clean','downstairs','Cleaning'],['Toilet scrubbing','','Cleaning'],['Doing the bed','','Cleaning'],['Changing bedsheets','','Cleaning'],
  ['Loading washing machine','','Laundry'],['Unloading washing machine','','Laundry'],
  ['Walk Marcy','small','Pets'],['Walk Marcy','big','Pets'],['Collecting Marcy poo','','Pets'],['Feeding pets','','Pets'],['Kicia litter box','','Pets'],['Wash Kicia water bowl','','Pets'],['Fill Kicia water bowl','','Pets'],
  ['Grocery shopping','','Errands'],['Unloading groceries','','Errands'],['Taking bin bags out','','Errands'],['Wheeling bins for collection','','Errands'],['Watering the plants','','Errands'],
  // Odd names, to stress the highlighting
  ['Café & <b>stuff</b> "quoted"','','Other'],['İroning','','Other'],['Ünusual  spacing','x','Other']]
  .map(([name, size, group], order) => {
    const c = { key: `c${order}`, name, size, group, order };
    c.words = chWordsOf(c);
    return c;
  });
const WORDS = [['dog','Marcy'],['cat','Kicia'],['vacuum','hoovering'],['dishes','dishwasher'],['rubbish','bin'],['trash','bin'],['food','feeding']].map(([word, finds]) => ({ word, finds }));
const label = (c) => (c.size ? `${c.name} (${c.size})` : c.name);

let fails = 0;
const fail = (...a) => {
  if (fails++ < 25) console.log('FAIL', ...a);
};

// ---- 1. what should be found --------------------------------------------------------------
const finds = (q) => chSearch(C, q, WORDS).map((h) => label(h.c));
const expect = (q, { has = [], not = [], first, count, via }) => {
  const got = finds(q);
  has.forEach((l) => got.includes(l) || fail(`"${q}" should find ${l}; got ${JSON.stringify(got)}`));
  not.forEach((l) => got.includes(l) && fail(`"${q}" shouldn't find ${l}`));
  if (first && got[0] !== first) fail(`"${q}" should list ${first} first; got ${got[0]}`);
  if (count !== undefined && got.length !== count) fail(`"${q}" should find ${count}; got ${got.length}: ${JSON.stringify(got)}`);
  if (via) {
    const v = chSearch(C, q, WORDS).flatMap((h) => h.via).map((x) => x.join('='));
    if (!v.includes(via)) fail(`"${q}" should say ${via}; got ${JSON.stringify(v)}`);
  }
};
expect('walk', { has: ['Walk Marcy (small)', 'Walk Marcy (big)'], count: 2 });
expect('walk dog', { has: ['Walk Marcy (small)', 'Walk Marcy (big)'], count: 2, via: 'dog=Marcy' });
expect('dog', { has: ['Walk Marcy (small)', 'Collecting Marcy poo'], count: 3, via: 'dog=Marcy' });
expect('do', { has: ['Doing the bed', 'Bathroom full clean (downstairs)'] }); // "do" is too short to stand for "dog"
expect('marcy big', { count: 1, first: 'Walk Marcy (big)' });
expect('cat', { has: ['Kicia litter box', 'Wash Kicia water bowl', 'Fill Kicia water bowl'], count: 3, via: 'cat=Kicia' });
expect('hover', { has: ['Hoovering (small)', 'Hoovering (large)'], count: 2 });
expect('hoovring', { has: ['Hoovering (small)', 'Hoovering (large)'], count: 2 });
expect('vacuum', { has: ['Hoovering (small)'], via: 'vacuum=hoovering' });
expect('vac', { has: ['Hoovering (large)'] });
expect('dishwaser', { has: ['Loading dishwasher', 'Unloading the dishwasher'], count: 2 });
expect('dishes', { has: ['Loading dishwasher', 'Unloading the dishwasher'], via: 'dishes=dishwasher' });
expect('rubbish', { has: ['Taking bin bags out', 'Wheeling bins for collection'], not: ['Toilet scrubbing'], count: 2 });
expect('food', { count: 1, first: 'Feeding pets' });
expect('pets', { count: 7 });
expect('small', { count: 3 });
expect('cook', { first: 'Cook meal', has: ['Tidy kitchen after cooking'] });
expect('cook m', { count: 1, first: 'Cook meal' });
expect('sheets', { first: 'Changing bedsheets', count: 1 });
expect('loading', { first: 'Loading dishwasher', has: ['Unloading groceries'] }); // word start first, inside a word after
expect('WALK   MARCY', { count: 2 });
expect('zzz', { count: 0 });
expect('', { count: 0 });
expect('xylophone', { count: 0 });
expect('kcia', { has: ['Kicia litter box'] }); // one letter missing
expect('kicai', { has: ['Kicia litter box'] }); // swapped letters
expect('pup', { count: 0 });

// ---- 2. generated searches: the highlighting never breaks ------------------------------------
const Q = new Set(['ma', 'cook m', 'Cook m', 'm m', 'a', 'a a', 'e', 'mark', '<mark>', '</mark>', '<', '&', '&amp;', '(', ')', '[a-z]', '.*', '\\', '"', "'", 'walk dog', 'dog',
  ' ', '  ma  ', 'MARCY', 'w m', 'l l l', 'ar', 'in', 'ing', 'er', 's', 'café', 'cafe', 'b>', 'stuff', 'quoted', 'İ', 'i̇', 'ü', 'spacing', 'x']);
for (const c of C) {
  for (const w of c.words) for (let n = 1; n <= w.length; n++) Q.add(w.slice(0, n));
  const ws = c.name.split(' ');
  for (let n = 1; n <= ws[ws.length - 1].length; n++) Q.add(ws.slice(0, -1).concat(ws[ws.length - 1].slice(0, n)).join(' '));
}
for (const { word } of WORDS) for (let n = 1; n <= word.length; n++) Q.add(word.slice(0, n));
const L = 'abcdefghijklmnopqrstuvwxyz';
for (const a of L) for (const b of L) Q.add(a + b), Q.add(`${a} ${b}`);
let checks = 0;
for (const q of Q) {
  let hits;
  try {
    hits = chSearch(C, q.trim(), WORDS);
  } catch (e) {
    fail(JSON.stringify(q), 'threw', e.message);
    continue;
  }
  for (const h of hits)
    for (const t of [h.c.name, h.c.size, h.c.group]) {
      const out = chHi(t, h.hl);
      const plain = t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
      checks++;
      if (out.replace(/<\/?mark>/g, '') !== plain) {
        fail(JSON.stringify(q), JSON.stringify(t), out, 'text changed');
        continue;
      }
      let depth = 0;
      let ok = true;
      for (const m of out.matchAll(/<(\/?)mark>/g)) {
        depth += m[1] ? -1 : 1;
        if (depth < 0 || depth > 1) ok = false;
      }
      if (!ok || depth) fail(JSON.stringify(q), JSON.stringify(t), out, 'marks nested or unbalanced');
      if (/<\/mark><mark>/.test(out)) fail(JSON.stringify(q), JSON.stringify(t), out, 'split mark');
      // Any tag other than mark would be a hole in the escaping.
      if (/<(?!\/?mark>)/.test(out)) fail(JSON.stringify(q), JSON.stringify(t), out, 'unescaped <');
    }
}
// Whatever is highlighted for a real match must be inside the name, size or group.
const one = chSearch(C, 'walk dog', WORDS)[0];
if (chHi(one.c.name, one.hl) !== '<mark>Walk</mark> <mark>Marcy</mark>') fail('walk dog highlight', chHi(one.c.name, one.hl));
if (chHi('Hoovering', ['ma']) !== 'Hoovering') fail('no match should leave it alone');
if (chHi('small', ['ma']) !== 's<mark>ma</mark>ll') fail('inside a word', chHi('small', ['ma']));
if (chHi('Collecting Marcy poo', ['m']) !== 'Collecting <mark>M</mark>arcy poo') fail('word start first', chHi('Collecting Marcy poo', ['m']));

console.log(`${Q.size} searches, ${checks} highlighted texts checked: ${fails ? `${fails} FAILURES` : 'all fine'}`);
process.exit(fails ? 1 : 0);
