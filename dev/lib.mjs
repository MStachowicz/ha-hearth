// Shared helpers for the scripts that drive the test Home Assistant (see README.md).
import fs from 'node:fs';

export const BASE = 'http://localhost:8124';
const CRED = new URL('./cred.json', import.meta.url);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wait until the test Home Assistant answers (up to 2 minutes). */
export async function waitUp() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${BASE}/api/`);
      if (r.ok || r.status === 401) return;
    } catch {}
    await sleep(1000);
  }
  throw new Error(`Home Assistant isn't answering at ${BASE}. Start it with: docker compose up -d`);
}

const tokenFrom = async (body) => {
  const r = await fetch(`${BASE}/auth/token`, { method: 'POST', body: new URLSearchParams({ client_id: `${BASE}/`, ...body }) });
  if (!r.ok) throw new Error('token: ' + r.status + ' ' + (await r.text()));
  return r.json();
};

/**
 * An admin access token. On a brand-new test Home Assistant this does the onboarding:
 * it makes the "testadmin" user with a random password and keeps it in cred.json (not in git).
 */
export async function adminToken() {
  if (fs.existsSync(CRED)) {
    const c = JSON.parse(fs.readFileSync(CRED));
    return (await tokenFrom({ grant_type: 'refresh_token', refresh_token: c.refresh })).access_token;
  }
  const pw = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const r = await fetch(`${BASE}/api/onboarding/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: `${BASE}/`, name: 'Test Admin', username: 'testadmin', password: pw, language: 'en' }),
  });
  if (!r.ok) throw new Error('onboarding: ' + r.status + ' ' + (await r.text()) + ' (if it was set up before, cred.json is missing: delete ha-config/ and start again)');
  const t = await tokenFrom({ grant_type: 'authorization_code', code: (await r.json()).auth_code });
  fs.writeFileSync(CRED, JSON.stringify({ username: 'testadmin', password: pw, refresh: t.refresh_token }));
  const h = { 'content-type': 'application/json', authorization: `Bearer ${t.access_token}` };
  await fetch(`${BASE}/api/onboarding/core_config`, { method: 'POST', headers: h, body: '{}' });
  await fetch(`${BASE}/api/onboarding/analytics`, { method: 'POST', headers: h, body: '{}' });
  await fetch(`${BASE}/api/onboarding/integration`, { method: 'POST', headers: h, body: JSON.stringify({ client_id: `${BASE}/`, redirect_uri: `${BASE}/?auth_callback=1` }) });
  return t.access_token;
}

/** Log in as a normal user and return an access token. */
export async function loginToken(username, password) {
  const post = async (url, body) =>
    (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  let f = await post(`${BASE}/auth/login_flow`, { client_id: `${BASE}/`, handler: ['homeassistant', null], redirect_uri: `${BASE}/?auth_callback=1` });
  f = await post(`${BASE}/auth/login_flow/${f.flow_id}`, { client_id: `${BASE}/`, username, password });
  return (await tokenFrom({ grant_type: 'authorization_code', code: f.result })).access_token;
}

/** A websocket connection: call(msg) for commands, sub(msg, cb) for subscriptions. */
export async function connect(token) {
  const s = new WebSocket(`${BASE.replace('http', 'ws')}/api/websocket`);
  let id = 0;
  const pend = {};
  const subs = {};
  await new Promise((res, rej) => {
    s.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === 'auth_required') s.send(JSON.stringify({ type: 'auth', access_token: token }));
      else if (m.type === 'auth_ok') res();
      else if (m.type === 'auth_invalid') rej(new Error('auth refused'));
      else if (m.type === 'result' && pend[m.id]) {
        pend[m.id](m);
        delete pend[m.id];
      } else if (m.type === 'event' && subs[m.id]) subs[m.id](m.event);
    };
  });
  const call = (msg, cb) =>
    new Promise((res) => {
      const i = ++id;
      pend[i] = res;
      if (cb) subs[i] = cb;
      s.send(JSON.stringify({ ...msg, id: i }));
    });
  const svc = (service, data, ret) =>
    call({ type: 'call_service', domain: 'hearth', service, service_data: data, return_response: !!ret });
  const state = async (entity) => (await call({ type: 'get_states' })).result.find((x) => x.entity_id === entity);
  // Home Assistant answers before everything is loaded: wait until it says it's running.
  for (let i = 0; i < 120 && (await call({ type: 'get_config' })).result.state !== 'RUNNING'; i++) await sleep(1000);
  return { call, sub: (msg, cb) => call(msg, cb), svc, state, close: () => s.close() };
}

/** Make the people Michal and Darya and set up Hearth with them, if not done yet. */
export async function setUp(c, token) {
  const persons = (await c.call({ type: 'person/list' })).result.storage;
  for (const n of ['Michal', 'Darya']) if (!persons.some((p) => p.name === n)) await c.call({ type: 'person/create', name: n });
  if ((await c.call({ type: 'config_entries/get', domain: 'hearth' })).result.length) return false;
  const h = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const flow = await (await fetch(`${BASE}/api/config/config_entries/flow`, { method: 'POST', headers: h, body: JSON.stringify({ handler: 'hearth' }) })).json();
  const done = await (await fetch(`${BASE}/api/config/config_entries/flow/${flow.flow_id}`, { method: 'POST', headers: h, body: JSON.stringify({ people: ['person.michal', 'person.darya'] }) })).json();
  if (done.type !== 'create_entry') throw new Error('Hearth setup: ' + JSON.stringify(done));
  await sleep(1500);
  return true;
}

/** Delete every chore and log entry, so a test starts from nothing. */
export async function wipeChores(c) {
  let snap;
  await c.sub({ type: 'hearth/chores/subscribe' }, (e) => (snap = e));
  for (let i = 0; i < 20 && !snap; i++) await sleep(100);
  for (const e of snap.log) await c.svc('remove_entry', { id: e.id });
  if (snap.chores.length) await c.svc('delete_chore', { chore: snap.chores.map((x) => x.key) });
}

export const ok = (pass, msg) => {
  console.log((pass ? 'PASS ' : 'FAIL ') + msg);
  if (!pass) process.exitCode = 1;
};
