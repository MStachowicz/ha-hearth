// Checks that a normal (non-admin) user, linked to the person Darya, can use the chores:
// read them live, log (with the person taken from her login) and score.
// Run test-hearth.mjs first: it sets Hearth up and leaves the chore "cook-meal".
import { waitUp, adminToken, loginToken, connect, sleep, ok } from './lib.mjs';

await waitUp();
const a = await connect(await adminToken());

// A test user "daryatest" with a new random password each run, linked to the person Darya.
const pw = Math.random().toString(36).slice(2) + 'Aa1!';
let u = (await a.call({ type: 'config/auth/list' })).result.find((x) => x.name === 'Darya Test');
if (!u) u = (await a.call({ type: 'config/auth/create', name: 'Darya Test', group_ids: ['system-users'], local_only: false })).result.user;
await a.call({ type: 'config/auth_provider/homeassistant/delete', username: 'daryatest' });
ok((await a.call({ type: 'config/auth_provider/homeassistant/create', user_id: u.id, username: 'daryatest', password: pw })).success, 'non-admin user made');
const darya = (await a.call({ type: 'person/list' })).result.storage.find((p) => p.name === 'Darya');
await a.call({ type: 'person/update', person_id: darya.id, name: 'Darya', user_id: u.id });

const d = await connect(await loginToken('daryatest', pw));
const snaps = [];
const r = await d.sub({ type: 'hearth/chores/subscribe' }, (e) => snaps.push(e));
await sleep(300);
ok(r.success && snaps.length === 1, 'non-admin can subscribe');
let s = await d.svc('log_chore', { chore: 'cook-meal', id: 'dtest1' }, true);
ok(s.success && s.result.response.entry.who === 'darya' && s.result.response.entry.by === 'darya', 'non-admin logs, and the person comes from her login');
s = await d.svc('set_score', { chore: 'cook-meal', score: 7 });
ok(s.success, 'non-admin can score');
s = await d.svc('set_entry_time', { id: 'dtest1', time: new Date(Date.now() - 3600e3).toISOString() }, true);
ok(s.success && s.result.response.entry.logged_at, "non-admin can change an entry's time");
s = await d.svc('add_search_word', { word: 'nonadmintest', finds: 'Marcy' });
ok(s.success, 'non-admin can add a search word');
s = await d.svc('remove_search_word', { word: 'nonadmintest' });
ok(s.success, 'non-admin can remove a search word');
await sleep(300);
ok(snaps.length >= 3, `non-admin gets live updates (${snaps.length})`);

// Put things back.
await d.svc('remove_entry', { id: 'dtest1' });
await d.svc('set_score', { chore: 'cook-meal', score: 8 });
a.close();
d.close();
