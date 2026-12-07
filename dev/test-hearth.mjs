// Tests Hearth's chores actions, sensors and live updates against the test Home Assistant.
// It wipes the test HA's chores first, so it can be run again and again.
//   node test-hearth.mjs                 set up if needed, then run the tests
//   node test-hearth.mjs after-restart   after "docker compose restart": checks the data was kept
import { waitUp, adminToken, connect, setUp, wipeChores, sleep, ok } from './lib.mjs';

const step = process.argv[2] || 'all';
await waitUp();
const tok = await adminToken();
const c = await connect(tok);
const { svc, state } = c;
const points = async (e) => (await state(e)).state;

if (step === 'all') {
  if (await setUp(c, tok)) console.log('Set up Hearth with Michal and Darya');
  await wipeChores(c);

  const snaps = [];
  const r = await c.sub({ type: 'hearth/chores/subscribe' }, (e) => snaps.push(e));
  ok(r.success, 'hearth/chores/subscribe accepted');
  await sleep(300);
  ok(snaps.length === 1 && JSON.stringify(snaps[0].people) === '["michal","darya"]', 'first snapshot has the people');
  ok(Array.isArray(snaps[0].words), `the snapshot has the search words (${snaps[0].words.map((w) => `${w.word}→${w.finds}`).join(', ')})`);

  let a = await svc('add_chore', { name: 'Cook meal', group: 'Kitchen', scores: { michal: 10, darya: 8 }, key: 'cook-meal', added_by: 'darya' }, true);
  ok(a.success && a.result.response.chore.key === 'cook-meal', 'add_chore with key and scores');
  a = await svc('add_chore', { name: 'Hoovering', size: 'small', group: 'Cleaning', scores: { michal: 3 } }, true);
  ok(a.success && a.result.response.chore.key === 'hoovering-small', 'add_chore makes the key from name + size');
  a = await svc('add_chore', { name: 'cook  meal', group: 'Kitchen' });
  ok(!a.success, 'duplicate name refused');
  a = await svc('add_chore', { name: 'X', scores: { someone: 3 } });
  ok(!a.success, 'score from someone not sharing the chores refused');
  a = await svc('add_chore', { name: 'X', scores: { michal: 11 } });
  ok(!a.success, 'score 11 refused');

  a = await svc('log_chore', { chore: 'cook-meal', person: 'michal', id: 'abc123' }, true);
  ok(a.success && a.result.response.entry.points === 18 && a.result.response.entry.label === 'Cook meal', 'log_chore saves the points, 18');
  a = await svc('log_chore', { chore: 'hoovering-small', person: 'darya' }, true);
  ok(a.success && a.result.response.entry.points === null && a.result.response.entry.label === 'Hoovering (small)', 'a chore not scored by both logs with no points');
  a = await svc('log_chore', { chore: 'cook-meal' });
  ok(!a.success, 'a caller who is none of the people must say who');
  a = await svc('log_chore', { chore: 'nope', person: 'michal' });
  ok(!a.success, 'unknown chore refused');
  a = await svc('log_chore', { chore: 'cook-meal', person: 'darya', time: new Date(Date.now() + 3600e3).toISOString() });
  ok(!a.success, 'a time in the future refused');
  a = await svc('log_chore', { chore: 'cook-meal', person: 'darya', time: new Date(Date.now() - 9 * 864e5).toISOString() }, true);
  ok(a.success, 'log with a past time');

  await sleep(300);
  ok((await points('sensor.chores_michal_points')) === '18', 'Michal total 18');
  ok((await points('sensor.chores_darya_points')) === '18', 'Darya total 18 (the old cook meal; hoovering not scored yet)');
  ok((await points('sensor.chores_darya_points_last_7_days')) === '0', 'Darya last 7 days 0');

  a = await svc('set_score', { chore: 'hoovering-small', person: 'darya', score: 4 }, true);
  ok(a.success && a.result.response.chore.scores.darya === 4, 'set_score');
  await sleep(300);
  ok((await points('sensor.chores_darya_points_last_7_days')) === '7', 'the waiting entry now counts the new points, 7');
  let waiting = snaps[snaps.length - 1].log.find((e) => e.chore === 'hoovering-small');
  ok(waiting && waiting.points === 7, `the waiting entry was given the points when the last score came in (${waiting && waiting.points})`);
  await svc('set_score', { chore: 'hoovering-small', person: 'darya', score: 6 });
  await sleep(300);
  waiting = snaps[snaps.length - 1].log.find((e) => e.chore === 'hoovering-small');
  ok(waiting.points === 7 && (await points('sensor.chores_darya_points_last_7_days')) === '7', 'changing a score afterwards leaves that entry at 7');
  await svc('set_score', { chore: 'hoovering-small', person: 'darya', score: 4 });

  // Search words. Clear out any left from a run before, except the starter ones.
  for (const w of snaps[snaps.length - 1].words.filter((x) => ['pup', 'telly'].includes(x.word))) await svc('remove_search_word', { word: w.word, finds: w.finds });
  a = await svc('add_search_word', { word: 'pup', finds: 'Marcy' });
  ok(a.success, 'add_search_word');
  ok(!(await svc('add_search_word', { word: 'PUP', finds: 'marcy' })).success, 'the same search word again refused');
  ok(!(await svc('add_search_word', { word: 'hound dog', finds: 'Marcy' })).success, 'two words refused');
  ok(!(await svc('add_search_word', { word: 'Marcy', finds: 'marcy' })).success, 'a word finding itself refused');
  ok(!(await svc('add_search_word', { word: ' ', finds: 'Marcy' })).success, 'an empty word refused');
  ok((await svc('add_search_word', { word: 'pup', finds: 'Kicia' })).success, 'one search word can find two words');
  await sleep(300);
  let words = snaps[snaps.length - 1].words;
  ok(words.some((w) => w.word === 'pup' && w.finds === 'Marcy') && words.some((w) => w.word === 'pup' && w.finds === 'Kicia'), 'both are in the snapshot');
  ok((await svc('remove_search_word', { word: 'Pup', finds: 'kicia' })).success, 'remove_search_word (one of them)');
  ok(!(await svc('remove_search_word', { word: 'pup', finds: 'Kicia' })).success, 'removing it twice refused');
  ok((await svc('remove_search_word', { word: 'pup' })).success, 'remove_search_word (every one for the word)');
  ok((await svc('add_search_word', { word: 'telly', finds: 'tv' })).success, 'add telly → tv, to check after the restart');
  await sleep(300);
  words = snaps[snaps.length - 1].words;
  ok(!words.some((w) => w.word === 'pup') && words.some((w) => w.word === 'telly'), 'the snapshot follows');

  a = await svc('update_chore', { chore: 'hoovering-small', size: 'large' }, true);
  ok(a.success && a.result.response.chore.size === 'large', 'update_chore');
  await svc('update_chore', { chore: 'hoovering-small', size: 'small' });

  // Changing an entry's time: the points stay, the 7-day sensors follow, the first time is kept.
  let entry = snaps[snaps.length - 1].log.find((e) => e.id === 'abc123');
  const firstTime = entry.time;
  a = await svc('set_entry_time', { id: 'abc123', time: new Date(Date.now() - 3 * 864e5).toISOString() }, true);
  ok(a.success && a.result.response.entry.points === 18 && a.result.response.entry.logged_at === firstTime, 'set_entry_time keeps the points and the first time');
  a = await svc('set_entry_time', { id: 'abc123', time: new Date(Date.now() - 10 * 864e5).toISOString() }, true);
  ok(a.success && a.result.response.entry.logged_at === firstTime, 'moving it again keeps the very first time');
  await sleep(300);
  ok((await points('sensor.chores_michal_points_last_7_days')) === '0' && (await points('sensor.chores_michal_points')) === '18', 'moved 10 days back: out of the last 7 days, still in the total');
  ok(!(await svc('set_entry_time', { id: 'abc123', time: new Date(Date.now() + 3600e3).toISOString() })).success, 'a time in the future refused');
  ok(!(await svc('set_entry_time', { id: 'nope', time: new Date().toISOString() })).success, 'an unknown entry refused');
  ok(!(await svc('set_entry_time', { id: 'abc123', time: 'yesterday' })).success, 'a time that is not a time refused');
  const local = new Date(Date.now() - 2 * 864e5); const pad = (n) => String(n).padStart(2, '0');
  a = await svc('set_entry_time', { id: 'abc123', time: `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())} 08:30:00` }, true);
  ok(a.success, 'a time with no time zone is taken as local time');
  a = await svc('set_entry_time', { id: 'abc123', time: firstTime }, true);
  ok(a.success && !('logged_at' in a.result.response.entry) && a.result.response.entry.time === firstTime, 'moved back to when it was logged: plain again');
  await sleep(300);
  ok((await points('sensor.chores_michal_points_last_7_days')) === '18', 'and back in the last 7 days');
  waiting = snaps[snaps.length - 1].log.find((e) => e.chore === 'hoovering-small');
  a = await svc('set_entry_time', { id: waiting.id, time: new Date(Date.parse(waiting.time) - 2 * 3600e3).toISOString() }, true);
  ok(a.success && a.result.response.entry.logged_at === waiting.time, "Darya's hoovering moved 2 hours earlier, to check after the restart");

  a = await svc('remove_entry', { id: 'abc123' });
  ok(a.success, 'remove_entry');
  a = await svc('remove_entry', { id: 'abc123' });
  ok(!a.success, 'removing it twice refused');
  await sleep(300);
  ok((await points('sensor.chores_michal_points')) === '0', 'Michal back to 0');

  a = await svc('delete_chore', { chore: ['hoovering-small'] });
  ok(a.success, 'delete_chore');
  await sleep(300);
  const last = snaps[snaps.length - 1];
  ok(last.chores.length === 1 && last.log.length === 2, `after the deletes: ${last.chores.length} chore, ${last.log.length} entries (entries are kept)`);
  ok(snaps.length >= 8, `a snapshot came after each change (${snaps.length})`);
  console.log('\nNext: docker compose restart, then: node test-hearth.mjs after-restart');
}

if (step === 'after-restart') {
  const snaps = [];
  await c.sub({ type: 'hearth/chores/subscribe' }, (e) => snaps.push(e));
  await sleep(300);
  ok(snaps[0].chores.length === 1 && snaps[0].log.length === 2, 'the data survived the restart');
  ok((await points('sensor.chores_darya_points')) === '25', 'Darya total 25: the old cook meal 18, and hoovering 7, kept although the chore was deleted');
  ok(snaps[0].words.some((w) => w.word === 'telly' && w.finds === 'tv'), 'the search words survived the restart');
  ok(snaps[0].log.some((e) => e.chore === 'hoovering-small' && e.points === 7), 'the frozen points survived the restart');
  ok(snaps[0].log.some((e) => e.chore === 'hoovering-small' && e.logged_at), 'a changed time keeps its first time after the restart');
}
c.close();
