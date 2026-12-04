// Fills the test Home Assistant with sample chores and a few weeks of entries, and makes a
// "Hearth test" dashboard with the three chores pages, to look at the card with real data.
// It wipes the test HA's chores first. Scores are [darya, michal]; null means not scored yet.
import fs from 'node:fs';
import { waitUp, adminToken, connect, setUp, wipeChores } from './lib.mjs';

await waitUp();
const tok = await adminToken();
const c = await connect(tok);
await setUp(c, tok);
await wipeChores(c);

const sample = JSON.parse(fs.readFileSync(new URL('./sample-chores.json', import.meta.url)));
for (const [key, name, size, group, darya, michal] of sample) {
  const scores = {};
  if (darya != null) scores.darya = darya;
  if (michal != null) scores.michal = michal;
  const r = await c.svc('add_chore', { key, name, size, group, scores, added_by: 'darya' });
  if (!r.success) console.log('could not add', key, r.error.message);
}
const keys = ['cook-meal', 'walk-the-dog-big', 'hoovering-small', 'litter-box', 'loading-dishwasher', 'grocery-shopping', 'feeding-pets', 'ironing'];
for (let i = 0; i < 60; i++) {
  const time = new Date(Date.now() - (i * 9 + 1) * 3600e3).toISOString();
  await c.svc('log_chore', { chore: keys[i % keys.length], person: i % 3 ? 'michal' : 'darya', time });
}
console.log(`${sample.length} chores, 60 entries`);

const dashboards = (await c.call({ type: 'lovelace/dashboards/list' })).result;
if (!dashboards.some((d) => d.url_path === 'hearth-test'))
  await c.call({ type: 'lovelace/dashboards/create', url_path: 'hearth-test', title: 'Hearth test', icon: 'mdi:fireplace', require_admin: false, show_in_sidebar: true, mode: 'storage' });
const people = [
  { person: 'person.michal', color: '#6fa8ff' },
  { person: 'person.darya', color: '#f2a65a' },
];
const view = (path, page, subview) => ({
  title: path,
  path,
  ...(subview ? { subview: true } : {}),
  type: 'sections',
  max_columns: 1,
  sections: [{ type: 'grid', cards: [{ type: 'custom:chores-card', page, people, all_path: '/hearth-test/chores-all', history_path: '/hearth-test/chores-history' }] }],
});
const saved = await c.call({
  type: 'lovelace/config/save',
  url_path: 'hearth-test',
  config: { views: [view('chores', 'main'), view('chores-all', 'all', true), view('chores-history', 'history', true)] },
});
console.log('dashboard', saved.success ? 'http://localhost:8124/hearth-test/chores' : JSON.stringify(saved.error));
c.close();
