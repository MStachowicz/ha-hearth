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

  a = await svc('update_chore', { chore: 'hoovering-small', size: 'large' }, true);
  ok(a.success && a.result.response.chore.size === 'large', 'update_chore');
  await svc('update_chore', { chore: 'hoovering-small', size: 'small' });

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
  ok((await points('sensor.chores_darya_points')) === '18', 'Darya total still 18');
}
c.close();
