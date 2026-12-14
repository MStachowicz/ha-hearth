// Tests Hearth's thermostats against the test Home Assistant, with fake valves (see README.md).
//   node test-thermostat.mjs                 everything that needs no restart (about 4 minutes)
//   node test-thermostat.mjs after-restart   after "docker compose restart": the target, mode and pause were kept
import { waitUp, adminToken, connect, setUp, sleep, ok, BASE } from './lib.mjs';

await waitUp();
const tok = await adminToken();
const c = await connect(tok);
const h = { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
const post = async (path, body) => (await fetch(`${BASE}/api/${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) })).json();
const put = (entity, state, attributes = {}) => post(`states/${entity}`, { state: String(state), attributes });
const call = (domain, service, data) => c.call({ type: 'call_service', domain, service, service_data: data });
const fake = async (n, data) => {
  const r = await call('fake_valves', 'fake', { entity_id: `climate.fake_${n}`, ...data });
  if (!r.success) throw new Error('fake valve: ' + JSON.stringify(r.error));
};
const temp = (n, v) => put(`sensor.fake_room_${n}`, v, { device_class: 'temperature', unit_of_measurement: '°C' });
const win = (v) => put('binary_sensor.fake_window', v, { device_class: 'window' });
const R = 'climate.fake_room_thermostat';
const room = () => c.state(R);
const valve = async (n = 1) => (await c.state(`climate.fake_${n}`));
const until = async (what, test, secs = 15) => {
  for (let i = 0; i < secs * 5; i++) {
    if (await test()) return ok(true, what);
    await sleep(200);
  }
  const brief = ({ state, attributes: a }) => `${state} ${a.temperature} reads ${a.current_temperature} ${a.hvac_action} ${a.got ?? JSON.stringify(a.valve_settings)}`;
  ok(false, `${what} | room ${brief(await room())} | valve ${brief(await valve())}`);
};
const entry = async () => (await c.call({ type: 'config_entries/get', domain: 'hearth' })).result[0];
const subs = async () => (await c.call({ type: 'config_entries/subentries/list', entry_id: (await entry()).entry_id })).result;

/** Fill in Hearth's thermostat form: a new one, or a change to an existing one. */
async function form(input, subentry_id) {
  const e = await entry();
  const start = await post('config/config_entries/subentries/flow', { handler: [e.entry_id, 'thermostat'], ...(subentry_id ? { subentry_id } : {}) });
  const r = await post(`config/config_entries/subentries/flow/${start.flow_id}`, input);
  if (r.type === 'form') await fetch(`${BASE}/api/config/config_entries/subentries/flow/${start.flow_id}`, { method: 'DELETE', headers: h });
  await sleep(1500);
  return r;
}
const base = {
  name: 'Fake room thermostat', valves: ['climate.fake_1'], sensors: ['sensor.fake_room_1', 'sensor.fake_room_2'], humidity_sensors: [],
  windows: ['binary_sensor.fake_window'], open_delay: { seconds: 5 }, close_delay: { seconds: 0 }, max_temp: 25, control: true,
};

if (process.argv[2] === 'after-restart') {
  const r = await room();
  ok(r.attributes.current_temperature === 20.5, `the last reading is used until the sensors are back (${r.attributes.current_temperature})`);
  ok(r.state === 'heat' && r.attributes.temperature === 21.5, `the target was kept (${r.state} ${r.attributes.temperature})`);
  ok(r.attributes.window_open === true, 'still paused by the window');
  await temp(1, 20); await temp(2, 20);
  await win('off');
  await until('shut, so it heats again', async () => (await room()).attributes.window_open === false && (await valve()).state === 'heat');
  c.close();
  process.exit();
}

if (await setUp(c, tok)) console.log('Set up Hearth with Michal and Darya');
for (const s of await subs()) await c.call({ type: 'config_entries/subentries/delete', entry_id: (await entry()).entry_id, subentry_id: s.subentry_id });
await sleep(1500);
for (const n of [1, 2, 3, 4]) await fake(n, { there: true, refuse: false, stale: null, delay: 0, reads: 20, switch: 'heat', turn: 18, forget: true });
await temp(1, 19); await temp(2, 20); await win('off');

// --- the form ---
let r = await form({ ...base, valves: [] });
ok(r.errors?.valves === 'no_valves', 'no valve: refused');
r = await form({ ...base, name: ' ' });
ok(r.errors?.name === 'no_name', 'no name: refused');
r = await form({ ...base, control: false });
ok(r.type === 'create_entry', 'added, to only watch');

// --- only watching ---
await until('takes over the target the valve had', async () => (await room())?.attributes.temperature === 18);
await call('climate', 'set_temperature', { entity_id: R, temperature: 21, hvac_mode: 'heat' });
await sleep(1500);
let a = (await room()).attributes;
ok(a.current_temperature === 19.5, `the average of both sensors (${a.current_temperature})`);
ok(a.valve_settings['climate.fake_1'] === 'heat 24.5' && a.controlling === false, `works out what it would set (${a.valve_settings['climate.fake_1']})`);
ok((await valve()).attributes.got.length === 0, 'but sends nothing');
await fake(1, { turn: 23 });
await sleep(800);
ok((await room()).attributes.temperature === 21, "and doesn't follow the dial");

// --- two on one valve ---
const id = (await subs())[0].subentry_id;
r = await form({ ...base, name: 'Second' , control: true });
ok(r.type === 'create_entry', 'a second may control a valve the first only watches');
r = await form(base, id);
ok(r.errors?.valves === 'valve_in_use', "but the first then can't");
for (const s of await subs()) if (s.title === 'Second') await c.call({ type: 'config_entries/subentries/delete', entry_id: (await entry()).entry_id, subentry_id: s.subentry_id });
await sleep(1500);
r = await form({ ...base, valves: [R] }, id);
ok(r.errors?.valves === 'own_thermostat', "one of Hearth's own thermostats: refused");

// --- controlling ---
await fake(1, { turn: 18, forget: true });
r = await form(base, id);
ok(r.reason === 'reconfigure_successful', 'switched to controlling');
await until('kept its target, and set the valve', async () => (await room()).attributes.temperature === 21 && (await valve()).attributes.temperature === 24.5);
ok((await valve()).attributes.got.length === 1, `with one command (${(await valve()).attributes.got})`);
ok((await room()).attributes.hvac_action === 'heating', 'shows heating');
await temp(1, 21.4); await temp(2, 21.4);
await until('warm enough: shows idle', async () => (await room()).attributes.hvac_action === 'idle');
await call('climate', 'set_temperature', { entity_id: R, temperature: 23 });
await until('a new target goes out at once', async () => (await valve()).attributes.temperature === 25, 2);
await call('climate', 'set_temperature', { entity_id: R, temperature: 30 });
await sleep(500);
ok((await room()).attributes.temperature === 23, 'above the highest target: refused');

// --- the Tado's old target on switching on ---
await call('climate', 'turn_off', { entity_id: R });
await until('off', async () => (await valve()).state === 'off' && (await room()).state === 'off', 3);
await fake(1, { stale: 13.5, forget: true });
const seen = [];
await c.sub({ type: 'subscribe_trigger', trigger: { trigger: 'state', entity_id: R } }, (e) => seen.push(e.variables.trigger.to_state.attributes.temperature));
await call('climate', 'set_temperature', { entity_id: R, temperature: 22, hvac_mode: 'heat' });
await until('on again', async () => (await valve()).state === 'heat' && (await valve()).attributes.temperature === 22, 4);
await sleep(1000);
ok((await room()).attributes.temperature === 22 && seen.every((t) => t === 22), `an old target shown on switching on isn't taken for the dial (${[...new Set(seen)]})`);
ok((await valve()).attributes.got.join() === 'heat 22.0', `on and the temperature in one command (${(await valve()).attributes.got})`);
await fake(1, { stale: null });

// --- people and automations: the override timer must start for a person and not for an automation ---
await post('config/automation/config/fake_override', {
  alias: 'Fake override', mode: 'parallel',
  triggers: [
    { trigger: 'state', entity_id: [R], not_from: ['unavailable', 'unknown'], not_to: ['unavailable', 'unknown'] },
    { trigger: 'state', entity_id: [R], attribute: 'temperature' },
  ],
  conditions: [{ condition: 'template', value_template: "{{ trigger.to_state.context.parent_id is none and trigger.from_state.state not in ['unavailable','unknown'] and trigger.to_state.state not in ['unavailable','unknown'] }}" }],
  actions: [{ action: 'timer.start', target: { entity_id: 'timer.fake_room_heating_override' } }],
});
await post('config/automation/config/fake_schedule', {
  alias: 'Fake schedule', triggers: [{ trigger: 'event', event_type: 'fake_schedule' }],
  actions: [{ action: 'climate.set_temperature', target: { entity_id: R }, data: { hvac_mode: 'heat', temperature: '{{ trigger.event.data.t }}' } }],
});
await post('config/automation/config/fake_schedule_off', {
  alias: 'Fake schedule off', triggers: [{ trigger: 'event', event_type: 'fake_schedule_off' }],
  actions: [{ action: 'climate.turn_off', target: { entity_id: R } }],
});
const timer = async () => (await c.state('timer.fake_room_heating_override')).state;
const noTimer = () => call('timer', 'cancel', { entity_id: 'timer.fake_room_heating_override' });
await sleep(31000); // the valve was just switched on: give it time to settle
await noTimer();
await post('events/fake_schedule', { t: 20 });
await until('the schedule sets the target', async () => (await room()).attributes.temperature === 20, 4);
await temp(1, 19); await sleep(1000);
ok((await timer()) === 'idle', 'which starts no override');
await sleep(6000);
await fake(1, { reads: 22 });
await sleep(1000);
await fake(1, { turn: 24 });
await until('the dial is taken as the target', async () => (await room()).attributes.temperature === 24, 3);
await until('and starts the override', async () => (await timer()) === 'active', 3);
ok((await valve()).attributes.temperature === 24, "while the valve isn't touched");
await fake(1, { turn: 23 });
await until('still turning', async () => (await room()).attributes.temperature === 23, 3);
await until('then the valve gets its own target', async () => (await valve()).attributes.temperature === 25, 25);
await fake(1, { reads: 20 });
await noTimer();
await fake(1, { switch: 'off' });
await until('switched off at the valve: the room is off', async () => (await room()).state === 'off', 3);
await until('with an override', async () => (await timer()) === 'active', 3);
await noTimer();
await post('events/fake_schedule', { t: 20 });
await until('the schedule switches it on', async () => (await room()).state === 'heat' && (await valve()).state === 'heat', 15);
await post('events/fake_schedule_off', {});
await until('and off', async () => (await room()).state === 'off' && (await valve()).state === 'off', 5);
ok((await timer()) === 'idle', 'still no override');
await sleep(31000);
await fake(1, { switch: 'heat', turn: 21 });
await until('switched on at the valve, to a new target', async () => (await room()).state === 'heat' && (await room()).attributes.temperature === 21, 3);
await until('override again', async () => (await timer()) === 'active', 3);
await noTimer();
await sleep(12000);

// --- windows ---
await call('climate', 'set_temperature', { entity_id: R, temperature: 22, hvac_mode: 'heat' });
await sleep(1000);
await noTimer();
await win('on');
await sleep(3000);
ok((await valve()).state === 'heat', 'a window just opened: still heating');
await until('then pauses', async () => (await valve()).state === 'off' && (await room()).attributes.window_open === true, 20);
a = await room();
ok(a.state === 'heat' && a.attributes.temperature === 22 && a.attributes.heating_blocked_by === 'window', 'the room keeps its mode and target, and says why');
await call('climate', 'set_temperature', { entity_id: R, temperature: 21.5 });
await sleep(1000);
ok((await valve()).state === 'off', 'a new target while paused keeps the pause');
await noTimer();
await win('unavailable');
await sleep(12000);
ok((await valve()).state === 'off', 'the window sensor drops out: still paused');
await win('off');
await until('shut: heats at once', async () => (await valve()).state === 'heat', 3);
ok((await timer()) === 'idle', 'none of that is an override');

// --- sensors ---
await temp(1, 19); await temp(2, 'unavailable'); await sleep(800);
a = (await room()).attributes;
ok(a.current_temperature === 19 && a.sensors_offline.join() === 'sensor.fake_room_2', 'one sensor out: uses the other');
await temp(1, 'unavailable'); await sleep(800);
ok((await room()).attributes.current_temperature === 19, 'both out: holds the last reading');
await temp(1, 20); await temp(2, 20);

// --- the valve out of reach, refusing, and slow ---
await call('climate', 'set_temperature', { entity_id: R, temperature: 23 });
await sleep(1500);
await noTimer();
await fake(1, { there: false, forget: true });
await until('valve out of reach: the room is unavailable too', async () => (await room()).state === 'unavailable', 2);
await sleep(1000);
await fake(1, { there: true, turn: 8 });
await until('back: so is the room, as it was', async () => (await room()).state === 'heat' && (await room()).attributes.temperature === 23, 2);
await until('back: put right, not taken for the dial', async () => (await valve()).attributes.temperature === 25 && (await room()).attributes.temperature === 23, 45);
await fake(1, { refuse: true, forget: true });
await call('climate', 'set_temperature', { entity_id: R, temperature: 20.5 });
await sleep(3000);
ok((await valve()).attributes.got.length === 1, `refused: not hammered (${(await valve()).attributes.got.length})`);
await fake(1, { refuse: false });
await until('tried again', async () => (await valve()).attributes.temperature === 21.5, 45);
await fake(1, { delay: 3 });
await call('climate', 'set_temperature', { entity_id: R, temperature: 24 });
await sleep(500);
await call('climate', 'set_temperature', { entity_id: R, temperature: 19 });
await until('a slow valve ends at the last target', async () => (await valve()).attributes.temperature <= 19 && (await room()).attributes.temperature === 19, 30);
await fake(1, { delay: 0 });

// --- two valves, and no sensors: the thermostat's own reading ---
r = await form({ ...base, name: 'Fake floor thermostat', valves: ['climate.fake_2'], sensors: [], windows: [] });
ok(r.type === 'create_entry', 'a thermostat with no sensors');
const F = 'climate.fake_floor_thermostat';
await call('climate', 'set_temperature', { entity_id: F, temperature: 20.5, hvac_mode: 'heat' });
await until('is given the target as it is', async () => (await valve(2)).attributes.temperature === 20.5, 5);
a = (await c.state(F)).attributes;
ok(a.current_temperature === 20 && a.current_humidity === 50 && a.hvac_action === 'heating', 'and shows its own reading, humidity and action');
r = await form({ ...base, name: 'Fake pair thermostat', valves: ['climate.fake_3', 'climate.fake_4'], windows: [] });
const P = 'climate.fake_pair_thermostat';
await fake(4, { reads: 24 });
await call('climate', 'set_temperature', { entity_id: P, temperature: 21, hvac_mode: 'heat' });
await until('two valves, each by its own thermometer', async () => (await valve(3)).attributes.temperature === 23 && (await valve(4)).attributes.temperature === 25, 5);
await sleep(1000);
await fake(3, { turn: 17 });
await until('turning one changes the room', async () => (await c.state(P)).attributes.temperature === 17, 3);
await until('and the other valve', async () => (await valve(4)).attributes.temperature < 24, 5);

// --- leave the first room paused at 21.5, for after-restart ---
await call('climate', 'set_temperature', { entity_id: R, temperature: 21.5, hvac_mode: 'heat' });
await temp(1, 20.5); await temp(2, 20.5);
await win('on');
await until('paused, ready for the restart test', async () => (await room()).attributes.window_open === true, 20);
c.close();
