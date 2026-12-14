// Tests handing a name from one thermostat to another while keeping the name's history, as when a room moves from
// another integration to Hearth: the old one's new name must already be known to the recorder, and then Home
// Assistant leaves the history where it is. Run after test-thermostat.mjs, which makes the thermostats.
import { waitUp, adminToken, connect, sleep, ok, BASE } from './lib.mjs';

await waitUp();
const tok = await adminToken();
const c = await connect(tok);
const h = { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
const set = (id, temperature) => c.call({ type: 'call_service', domain: 'climate', service: 'set_temperature', service_data: { entity_id: id, temperature, hvac_mode: 'heat' } });
const rename = (from, to) => c.call({ type: 'config/entity_registry/update', entity_id: from, new_entity_id: to });
const past = async (id) => {
  const r = await c.call({ type: 'history/history_during_period', start_time: new Date(Date.now() - 600e3).toISOString(), entity_ids: [id], minimal_response: false, no_attributes: false, significant_changes_only: false });
  return (r.result[id] || []).map((x) => x.a?.temperature).filter((t, i, l) => t !== undefined && t !== l[i - 1]);
};
const OLD = 'climate.fake_pair_thermostat';
const NEW = 'climate.fake_floor_thermostat';
const ASIDE = 'climate.fake_pair_old';
for (const t of [10, 11, 12]) { await set(OLD, t); await sleep(300); }
await set(NEW, 16);
await sleep(6000);
await fetch(`${BASE}/api/states/${ASIDE}`, { method: 'POST', headers: h, body: JSON.stringify({ state: 'off' }) });
await sleep(8000);
await fetch(`${BASE}/api/states/${ASIDE}`, { method: 'DELETE', headers: h });
await sleep(1000);
let r = await rename(OLD, ASIDE);
ok(r.success, 'the old one moves aside ' + (r.error?.message ?? ''));
await sleep(2000);
r = await rename(NEW, OLD);
ok(r.success, 'the new one takes its name ' + (r.error?.message ?? ''));
await sleep(2000);
ok((await c.state(OLD)).attributes.temperature === 16, 'and is the one answering to it, its target kept');
await set(OLD, 17);
await sleep(7000);
const p = (await past(OLD)).join();
ok(p.endsWith('10,11,12,16,17'), `the name's history carries on (${p})`);
await rename(OLD, NEW);
await sleep(2000);
await rename(ASIDE, OLD);
await set(OLD, 13);
await sleep(7000);
ok((await past(OLD)).join().endsWith('12,16,17,12,13'), `and back again (${(await past(OLD)).join()})`);
c.close();
