/*
 * Hearth for Home Assistant: dashboard cards
 *
 *   custom:heating-thermostat-card  A schedule-first thermostat dial. Dragging the
 *                                   dial starts a temporary override (shown with a
 *                                   countdown, -30 / +30 and "Back to schedule").
 *   custom:heating-schedule-card    A timeline editor for a Schedule helper whose
 *                                   blocks carry {temperature: ...} in their data
 *                                   (or, with on_off: true, plain on/off periods).
 *   custom:heating-hot-water-card   Schedule-first hot water: on/off status, Boost /
 *                                   Turn off for a while, and the same countdown.
 *   custom:heating-mode-card        Home / Away / Holiday, with a return time for Holiday.
 *   custom:attention-badge          A badge for repairs or devices waiting to be added.
 *   custom:openings-badge           A badge for open windows (or doors), listing them when tapped.
 *   custom:security-card            The Security tab: status, arming checklist, doors and
 *                                   windows, how it knows it's you, system, log, settings.
 *   custom:security-tile            Home view tile: hold to arm Night or disarm, tap in an alarm.
 *   custom:security-badge           Security state badge.
 *   custom:chores-card              Chores: who did what, points from both people's scores
 *                                   (page: main, all or history), stored by the Hearth integration.
 *   custom:heating-house-card       A two-storey house showing each floor's average
 *                                   temperature, with the outside temperature beside it.
 *   custom:floor-plan-card          Each floor drawn from above with every room's temperature and
 *                                   dew point, windows and doors, lights and heating; tapping a
 *                                   room opens its 24-hour graph, thermostat, lights and the rest.
 *                                   The house itself (shapes, entities) is all in the card config.
 *
 *   The thermostat card's temperature (or a compact tile) opens a day graph of the
 *   room's temperature, humidity and heating, like Tado's.
 *
 *   The thermostat and hot water cards also take `compact: true`: a small tile
 *   (mini dial with − / + caps, or Boost) for an overview such as a home page.
 *
 * Plain JavaScript, no build step.
 */

const HC_VERSION = '0.18.0';

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const SNAP = 15; // minutes
const T_MIN = 5;
const T_MAX = 25;
const OVERRIDE_MS = 2 * 3600 * 1000; // matches the override timer's 2 hours

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const parseHM = (s) => {
  const p = String(s).split(':').map(Number);
  return p[0] * 60 + (p[1] || 0);
};
const dayIdx = (d) => (d.getDay() + 6) % 7; // Monday = 0
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const deg = (t) => {
  const r = Math.round(t * 2) / 2;
  return Number.isInteger(r) ? `${r}°` : `${r.toFixed(1)}°`;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Same as Home Assistant's own navigate(): the `from` in the history state is what
// lets a subview's back arrow go back to this page (and its scroll position)
// instead of falling back to the dashboard's first view.
function navigate(path) {
  history.pushState({ from: location.pathname + location.search }, '', path);
  window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
}

/* ---------- schedule helper data (shared by both cards) ---------- */

const store = { list: null, at: 0, promise: null, listeners: new Set() };

function fetchSchedules(hass, force = false) {
  if (!force && store.list && Date.now() - store.at < 60000) return Promise.resolve(store.list);
  if (store.promise) return store.promise;
  store.promise = hass.callWS({ type: 'schedule/list' }).then(
    (list) => {
      store.list = list;
      store.at = Date.now();
      store.promise = null;
      setTimeout(() => store.listeners.forEach((f) => f()));
      return list;
    },
    (err) => {
      store.promise = null;
      throw err;
    }
  );
  return store.promise;
}

const idCache = {};
async function scheduleItem(hass, entityId, force = false) {
  if (!idCache[entityId]) {
    try {
      const reg = await hass.callWS({ type: 'config/entity_registry/get', entity_id: entityId });
      idCache[entityId] = reg.unique_id;
    } catch (e) {
      idCache[entityId] = entityId.split('.')[1];
    }
  }
  const list = await fetchSchedules(hass, force);
  const item = list.find((i) => i.id === idCache[entityId]);
  if (!item) throw new Error(`${entityId} is not a Schedule helper made in the UI`);
  return item;
}

function toDays(item) {
  return DAYS.map((d) =>
    (item[d] || [])
      .map((b) => {
        let e = parseHM(b.to);
        if (e === 0) e = 1440;
        const t = Number(b.data && b.data.temperature);
        return { s: parseHM(b.from), e, t: Number.isFinite(t) ? t : 20, data: b.data || {} };
      })
      .sort((a, b) => a.s - b.s)
  );
}

function stateAt(days, date) {
  const m = date.getHours() * 60 + date.getMinutes();
  const b = days[dayIdx(date)].find((x) => x.s <= m && m < x.e);
  return b ? { on: true, t: b.t } : { on: false };
}

function nextChange(days, now) {
  const cur = stateAt(days, now);
  for (let k = 0; k <= 7; k++) {
    const d = (dayIdx(now) + k) % 7;
    const pts = [...new Set(days[d].flatMap((b) => [b.s, b.e]))].sort((a, b) => a - b);
    for (const m of pts) {
      const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + k, 0, m);
      if (at <= now) continue;
      const st = stateAt(days, at);
      if (st.on !== cur.on || (st.on && st.t !== cur.t)) return { at, state: st };
    }
  }
  return null;
}

/* ---------- heating modes (Home / Away / Holiday) ---------- */

// With `mode_entity` (an input_select whose options are mode names) and
// `schedules: { Away: schedule.x_away, Holiday: schedule.x_holiday }`, a card uses
// the schedule of the current mode; `schedule` is the Home one. Without them a
// card works exactly as before.
const MODE_ORDER = ['Home', 'Away', 'Holiday'];
const MODE_COLOR = { Home: 'var(--success-color, #43a047)', Away: 'var(--info-color, #039be5)', Holiday: '#9575cd' };
const modeColor = (m) => MODE_COLOR[m] || 'var(--primary-color, #03a9f4)';

function modeOf(hass, cfg) {
  const s = cfg.mode_entity && hass && hass.states[cfg.mode_entity];
  return s && !['unavailable', 'unknown'].includes(s.state) ? s.state : null;
}
function scheduleFor(cfg, mode) {
  if (mode && cfg.schedules && cfg.schedules[mode]) return cfg.schedules[mode];
  return cfg.schedule;
}
function activeSchedule(hass, cfg) {
  return scheduleFor(cfg, modeOf(hass, cfg));
}
// "Home schedule" etc. when modes are in use, otherwise "On schedule".
const schedWord = (mode) => (mode ? `${mode} schedule` : 'On schedule');

// Today's schedule as a bar (shared by the thermostat and hot water cards).
function stripHtml(days, overrideEnd, link, temps, mode, pausedFrom) {
  if (!days) return '';
  const blocks = days[dayIdx(new Date())];
  const now = new Date();
  const nowM = now.getHours() * 60 + now.getMinutes();
  const pc = (m) => ((m / 1440) * 100).toFixed(2);
  const segs = blocks
    .map((b) => `<div class="seg" style="left:${pc(b.s)}%;width:${pc(b.e - b.s)}%"></div>`)
    .join('');
  const labels = temps
    ? blocks
        .filter((b) => b.e - b.s >= 50)
        .map((b) => `<span style="left:${pc(b.s)}%;width:${pc(b.e - b.s)}%">${deg(b.t)}</span>`)
        .join('')
    : '';
  let ov = '';
  if (overrideEnd) {
    const endM =
      overrideEnd.toDateString() === now.toDateString() ? overrideEnd.getHours() * 60 + overrideEnd.getMinutes() : 1440;
    if (endM > nowM) ov = `<div class="seg ovseg" style="left:${pc(nowM)}%;width:${pc(endM - nowM)}%"></div>`;
  }
  // Paused by a window: blue stripes from the pause to now, and the rest of the
  // current period dimmed (unless an override is drawn there).
  if (pausedFrom) {
    const f = new Date(pausedFrom);
    const fromM = f.toDateString() === now.toDateString() ? Math.min(nowM, f.getHours() * 60 + f.getMinutes()) : 0;
    if (nowM > fromM) ov += `<div class="seg pseg" style="left:${pc(fromM)}%;width:${pc(nowM - fromM)}%"></div>`;
    const b = blocks.find((x) => x.s <= nowM && x.e > nowM);
    if (b && !overrideEnd) ov += `<div class="seg dimseg" style="left:${pc(nowM)}%;width:${pc(b.e - nowM)}%"></div>`;
  }
  return `
    <div class="strip ${link ? 'link' : ''}" ${link ? 'role="button" tabindex="0"' : ''}>
      <div class="strip-head"><span class="muted">Today${mode ? ` · <span class="mtag" style="color:${modeColor(mode)}">${esc(mode)} schedule</span>` : ''}</span>${link ? `<span class="go">${mode ? 'Edit' : 'Schedule'}${icon('chev')}</span>` : ''}</div>
      ${temps ? `<div class="lbls">${labels}</div>` : ''}
      <div class="bar2">${segs}${ov}<div class="nowm" style="left:${pc(nowM)}%"></div></div>
      <div class="ticks"><span style="left:0">00</span><span style="left:25%">06</span><span style="left:50%">12</span><span style="left:75%">18</span><span style="left:100%">24</span></div>
    </div>`;
}

/* ---------- windows (a thermostat paused while a window is open) ---------- */

// `windows:` on a card: entity ids, or {entity, name}. Better Thermostat does the
// pausing; these only say which window it is and, with `window_delay` (minutes,
// Better Thermostat's window delay), how long until the pause starts.
const windowIds = (cfg) =>
  (Array.isArray(cfg.windows) ? cfg.windows : cfg.windows ? [cfg.windows] : []).map((w) => (typeof w === 'string' ? w : w.entity));

function windowState(hass, cfg, s) {
  const list = (Array.isArray(cfg.windows) ? cfg.windows : cfg.windows ? [cfg.windows] : []).map((w) => {
    const entity = typeof w === 'string' ? w : w.entity;
    const st = hass.states[entity];
    const name =
      (typeof w === 'object' && w.name) ||
      String((st && st.attributes.friendly_name) || entity).replace(/ Contact Sensor.*$/, '');
    return { entity, name, open: !!st && st.state === 'on', since: st ? new Date(st.last_changed).getTime() : null };
  });
  const open = list.filter((w) => w.open);
  const heat = !!s && s.state === 'heat';
  const a = (s && s.attributes) || {};
  const paused = heat && (a.window_open === true || a.heating_blocked_by === 'window');
  const since = open.length ? Math.min(...open.map((w) => w.since)) : null;
  const pauseAt = since === null ? null : since + (Number(cfg.window_delay) || 0) * 60000;
  return { list, open, paused, opening: heat && !paused && open.length > 0, pauseAt };
}

// "Left window", "Left window and Kitchen door", "Left window and 2 more"
function openNames(open) {
  if (!open.length) return 'A window';
  if (open.length === 1) return open[0].name;
  if (open.length === 2) return `${open[0].name} and ${lcFirst(open[1].name)}`;
  return `${open[0].name} and ${open.length - 1} more`;
}
const lcFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const mss = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
};
const minsText = (ms) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

function when(at, now) {
  const a = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((a - b) / 86400000);
  if (diff === 0) return clock(at);
  if (diff === 1) return `tomorrow ${clock(at)}`;
  return `${SHORT[dayIdx(at)]} ${clock(at)}`;
}

/* ---------- shared look ---------- */

const BASE_CSS = `
  :host {
    --hc-heat: var(--state-climate-heat-color, #ff8100);
    --hc-amber: #f5b041;
    --hc-on-heat: #1c1d20;
    --hc-panel: var(--secondary-background-color, rgba(127,127,127,0.12));
    --hc-track: color-mix(in srgb, var(--primary-text-color, #888) 14%, transparent);
    --hc-line: var(--divider-color, rgba(127,127,127,0.25));
    --hc-now: var(--primary-color, #03a9f4);
    --hc-hum: #6fa8ff;
    --hc-air: #5bbcf0;
    --hc-on-air: #0d1a22;
  }
  ha-card { padding: 16px; display: flex; flex-direction: column; gap: 10px; }
  button { font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  button:disabled { cursor: default; opacity: 0.45; }
  .muted { color: var(--secondary-text-color); }
  svg.i { width: 16px; height: 16px; flex: none; }
`;

const ICON = {
  flame: '<path d="M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z"/>',
  hand: '<path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8a8 8 0 0 0 16 0v-3a2 2 0 0 0-4 0"/>',
  therm: '<path d="M14 14.8V4a2 2 0 1 0-4 0v10.8a4 4 0 1 0 4 0z"/>',
  drop: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  chevl: '<path d="M15 6l-6 6 6 6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  window: '<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M12 3v18"/><path d="M12 5l6.5 2.5v9L12 19"/>',
  windowShut: '<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M12 3v18M3 12h18"/>',
  door: '<path d="M4 21h16"/><path d="M6 21V3h9v18"/><path d="M15 4l4 1.5V21"/><circle cx="12.5" cy="12" r=".6" fill="currentColor"/>',
  doorShut: '<path d="M4 21h16"/><path d="M6 21V3h12v18"/><circle cx="15" cy="12" r=".6" fill="currentColor"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>',
  pause: '<path d="M9 5v14M15 5v14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  away: '<path d="M13 4H6v16h7"/><path d="M16 8l4 4-4 4M20 12H10"/>',
  plane: '<path d="M2 16l20-8-6 12-3-5-5-2z"/><path d="M13 15l9-7"/>',
};
const icon = (name, cls = 'i') =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

/* ======================================================================
 * Thermostat card
 * ==================================================================== */

const CX = 150;
const CY = 150;
const R = 120;
const A0 = 135;
const SWEEP = 270;

const pt = (a) => [CX + R * Math.cos((a * Math.PI) / 180), CY + R * Math.sin((a * Math.PI) / 180)];
function arc(a0, a1) {
  if (a1 - a0 < 0.01) return '';
  const [x0, y0] = pt(a0);
  const [x1, y1] = pt(a1);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${R} ${R} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

class HeatingThermostatCard extends HTMLElement {
  static getStubConfig() {
    return { entity: '', schedule: '', override_timer: '' };
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error('Set "entity" to a climate entity');
    this._cfg = { adjust_script: 'script.heating_override_adjust', ...config };
    this._room =
      config.room ||
      String(config.override_timer || '')
        .replace(/^timer\./, '')
        .replace(/_heating_override$/, '');
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this._pending = null;
    if (this._hass) this._render();
  }

  set hass(hass) {
    const old = this._hass;
    this._hass = hass;
    const c = this._cfg;
    const sid = activeSchedule(hass, c);
    const sidChanged = sid !== this._schedId;
    this._schedId = sid;
    const ids = [c.entity, sid, c.override_timer, c.mode_entity, ...windowIds(c)];
    if (old && !sidChanged && !ids.some((id) => id && old.states[id] !== hass.states[id])) return;
    this._settlePending();
    const sch = sid && hass.states[sid];
    const stamp = sch && sch.last_updated;
    if (sid && (sidChanged || stamp !== this._schedStamp || !this._days)) {
      this._schedStamp = stamp;
      if (sidChanged) this._days = null;
      this._loadSchedule(!!old);
    }
    if (!this._dragging) this._render();
  }

  connectedCallback() {
    this._lastTick = Date.now();
    this._tick = setInterval(() => {
      if (!this._hass || this._dragging || this._pending) return;
      if (this._overrideActive() || Date.now() - this._lastTick > 60000) {
        this._lastTick = Date.now();
        this._render();
      }
    }, 15000);
    // While a window is open but the heating hasn't paused yet, count down.
    this._cdTick = setInterval(() => {
      const w = this._win;
      if (!w || !w.opening || w.pauseAt === null || !this.shadowRoot) return;
      this.shadowRoot.querySelectorAll('.cd').forEach((el) => (el.textContent = mss(w.pauseAt - Date.now())));
    }, 1000);
    this._onList = () => this._schedId && this._hass && this._loadSchedule(false);
    store.listeners.add(this._onList);
  }

  disconnectedCallback() {
    clearInterval(this._tick);
    clearInterval(this._cdTick);
    store.listeners.delete(this._onList);
  }

  getCardSize() {
    return this._cfg && this._cfg.compact ? 3 : 8;
  }

  getGridOptions() {
    return this._cfg && this._cfg.compact ? { columns: 6, min_columns: 4 } : { columns: 12, min_columns: 6 };
  }

  async _loadSchedule(force) {
    const sid = this._schedId;
    let days = null;
    try {
      days = toDays(await scheduleItem(this._hass, sid, force));
    } catch (e) {
      days = null; // non-admin users: fall back to the entity's attributes
    }
    if (sid !== this._schedId) return; // the mode changed while loading
    this._days = days;
    if (!this._dragging) this._render();
  }

  /* geometry */
  _geom() {
    const a = this._stateObj().attributes;
    const step = Number(a.target_temp_step) || 0.5;
    const min = Math.max(this._cfg.min ?? 10, a.min_temp ?? T_MIN);
    const max = Math.min(this._cfg.max ?? a.max_temp ?? T_MAX, a.max_temp ?? T_MAX);
    const n = Math.round((max - min) / step) + 2; // index 0 = Off
    return { step, min, max, n };
  }
  _temp(i) {
    const g = this._geom();
    return g.min + (i - 1) * g.step;
  }
  _idxOf(t) {
    const g = this._geom();
    return clamp(Math.round((t - g.min) / g.step) + 1, 1, g.n - 1);
  }
  _angle(f) {
    return A0 + (SWEEP * f) / (this._geom().n - 1);
  }
  _actualIdx() {
    const s = this._stateObj();
    if (s.state !== 'heat') return 0;
    return this._idxOf(Number(s.attributes.temperature));
  }
  _shownIdx() {
    return this._pending ? this._pending.idx : this._actualIdx();
  }

  _stateObj() {
    return this._hass.states[this._cfg.entity];
  }
  _timerObj() {
    return this._cfg.override_timer && this._hass.states[this._cfg.override_timer];
  }
  _timerActive() {
    const t = this._timerObj();
    return !!t && t.state === 'active';
  }
  // True while the timer runs, and for a few seconds after this card started an
  // override but before the timer's new state has come back from HA.
  _overrideActive() {
    // Just ended from the compact tile: treat it as over while HA catches up.
    if (this._ending && Date.now() - this._ending < 10000) return false;
    this._ending = null;
    if (this._timerActive()) {
      this._optOvr = null;
      return true;
    }
    if (this._optOvr && Date.now() - this._optOvr.at > 15000) this._optOvr = null;
    return !!this._optOvr;
  }
  _overrideEnd() {
    if (this._timerActive()) return new Date(this._timerObj().attributes.finishes_at);
    return new Date(this._optOvr ? this._optOvr.until : Date.now() + OVERRIDE_MS);
  }
  _overrideDurMs() {
    if (!this._timerActive()) return OVERRIDE_MS;
    const dur = String(this._timerObj().attributes.duration || '2:00:00').split(':').map(Number);
    return ((dur[0] || 0) * 3600 + (dur[1] || 0) * 60 + (dur[2] || 0)) * 1000 || OVERRIDE_MS;
  }
  // Does dial position idx differ from what the schedule wants right now?
  _offSchedule(idx) {
    const sn = this._schedNow();
    if (!sn) return false;
    if (!sn.cur.on) return idx !== 0;
    return idx === 0 || this._temp(idx) !== Number(sn.cur.t);
  }
  // Show the override at once, before HA confirms it.
  _expectOverride(idx) {
    if (!this._cfg.override_timer || this._timerActive()) return;
    if (this._offSchedule(idx)) this._optOvr = { at: Date.now(), until: Date.now() + OVERRIDE_MS };
    else this._optOvr = null;
  }

  _settlePending() {
    const p = this._pending;
    if (!p || !p.sentAt || !this._stateObj()) return;
    if (this._actualIdx() === p.idx || Date.now() - p.sentAt > 45000) this._pending = null;
  }

  /* schedule text */
  _schedNow() {
    const now = new Date();
    if (this._days) {
      return { cur: stateAt(this._days, now), next: nextChange(this._days, now) };
    }
    const s = this._schedId && this._hass.states[this._schedId];
    if (!s) return null;
    const ne = s.attributes.next_event ? new Date(s.attributes.next_event) : null;
    return {
      cur: s.state === 'on' ? { on: true, t: Number(s.attributes.temperature) } : { on: false },
      next: ne ? { at: ne, state: null } : null,
    };
  }

  _statusLine(sn) {
    if (!sn) return '';
    const now = new Date();
    const w = schedWord(modeOf(this._hass, this._cfg));
    const then = (st) => (!st ? '' : st.on ? `, then ${deg(st.t)}` : ', then off');
    if (sn.cur.on) {
      if (!sn.next) return `${w}: <b>${deg(sn.cur.t)}</b>`;
      return `${w}: <b>${deg(sn.cur.t)} until ${when(sn.next.at, now)}</b>${then(sn.next.state)}`;
    }
    if (!sn.next) return modeOf(this._hass, this._cfg) ? `${w}: <b>off</b>` : 'No heating scheduled';
    return `${w}: off until <b>${when(sn.next.at, now)}</b>${then(sn.next.state)}`;
  }

  /* render */
  _render() {
    if (!this._hass || !this._cfg || !this.shadowRoot) return;
    this._win = windowState(this._hass, this._cfg, this._stateObj());
    if (this._cfg.compact) return this._renderMini();
    if (this._cfg.row) return this._renderRow();
    const s = this._stateObj();
    const name = esc(this._cfg.name || (s && s.attributes.friendly_name || this._cfg.entity).replace(/ Thermostat$/, ''));
    if (!s || s.state === 'unavailable' || s.state === 'unknown') {
      this.shadowRoot.innerHTML = `<style>${BASE_CSS}${THERMO_CSS}</style>
        <ha-card><div class="head"><div class="name">${name}</div></div>
        <div class="muted">Thermostat unavailable</div></ha-card>`;
      return;
    }
    const a = s.attributes;
    const ovr = this._overrideActive();
    const timer = this._timerObj();
    const sn = this._schedNow();
    const g = this._geom();
    const idx = this._shownIdx();
    const heating = a.hvac_action === 'heating';
    const win = this._win;

    let chip;
    if (ovr) chip = `<div class="chip amber">${icon('hand')}Manual</div>`;
    else if (win.paused) chip = '';
    else if (s.state === 'off') chip = `<div class="chip muted">Off</div>`;
    else if (heating) chip = `<div class="chip heat">${icon('flame')}Heating</div>`;
    else chip = `<div class="chip muted">Idle</div>`;
    if (win.paused) chip += `<div class="chip win">${icon('window')}Window</div>`;
    else if (win.opening) chip = `<div class="chip air">${icon('window')}Window</div>${chip}`;

    const cur = Number(a.current_temperature);
    let curF = null;
    if (Number.isFinite(cur)) {
      curF = cur >= g.min ? 1 + (cur - g.min) / g.step : Math.max(0, 1 - (g.min - cur) / 5);
      curF = clamp(curF, 0, g.n - 1);
    }
    const hum = Number(a.current_humidity);

    let schedMarker = '';
    if (ovr && sn) {
      const si = sn.cur.on ? this._idxOf(sn.cur.t) : 0;
      const [x, y] = pt(this._angle(si));
      schedMarker = `<circle class="smark" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="6"/>`;
    }
    const [cx, cy] = curF === null ? [0, 0] : pt(this._angle(curF));

    let sub = '';
    if (ovr && sn) sub = `<div class="sub">Schedule: ${sn.cur.on ? deg(sn.cur.t) : 'off'}</div>`;

    let lower = '';
    if (ovr) {
      const fin = this._overrideEnd();
      const rem = Math.max(0, fin - Date.now());
      const durMs = this._overrideDurMs();
      const mins = Math.ceil(rem / 60000);
      const left = `${Math.floor(mins / 60)}:${pad(mins % 60)}`;
      let back = '';
      if (this._days) {
        const st = stateAt(this._days, fin);
        back = st.on ? ` (${deg(st.t)})` : ' (off)';
      }
      // "Until hh:mm": stretch the override to the schedule's next change.
      let until = '';
      const nx = sn && sn.next ? sn.next.at : null;
      this._untilAt = null;
      if (nx && nx - Date.now() > 60000) {
        this._untilAt = nx;
        const done = fin.getTime() >= nx.getTime() - 60000;
        const now = new Date();
        const dayDiff = Math.round(
          (new Date(nx.getFullYear(), nx.getMonth(), nx.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000
        );
        const day = dayDiff === 0 ? '' : `<small>${dayDiff === 1 ? 'tomorrow' : SHORT[dayIdx(nx)]}</small>`;
        until = `<button class="ob until ${done ? 'done' : ''}" data-act="until" ${done ? 'aria-disabled="true"' : ''}
          title="Keep this setting until the schedule's next change"><span>Until ${clock(nx)}</span>${day}</button>`;
      }
      const btns = until
        ? `<div class="ovr-btns">
             <button class="ob" data-act="minus30">−30 min</button>
             <button class="ob" data-act="plus30">+30 min</button>
             ${until}
           </div>
           <div class="ovr-btns"><button class="ob main" data-act="end">Back to schedule</button></div>`
        : `<div class="ovr-btns">
             <button class="ob" data-act="minus30">−30 min</button>
             <button class="ob" data-act="plus30">+30 min</button>
             <button class="ob main" data-act="end">Back to schedule</button>
           </div>`;
      lower = `
        <div class="ovr">
          <div class="ovr-row"><div class="ovr-lbl">${icon('timer')}Back to schedule in</div><div class="ovr-left">${left}</div></div>
          <div class="bar"><div style="width:${clamp((rem / durMs) * 100, 0, 100).toFixed(1)}%"></div></div>
          <div class="ovr-txt">At ${clock(fin)} the room returns to its ${esc(schedWord(modeOf(this._hass, this._cfg)).replace('On schedule', 'schedule'))}${back}.</div>
          ${btns}
        </div>`;
    } else {
      lower = `<div class="status">${this._statusLine(sn)}</div>`;
    }

    if (win.opening) {
      const cd = win.pauseAt === null ? '' : ` · heating pauses in <b class="cd">${mss(win.pauseAt - Date.now())}</b>`;
      const line = `<div class="status"><span class="air">${esc(openNames(win.open))} open</span>${cd}</div>`;
      lower = ovr ? line + lower : line;
    } else if (win.paused) {
      const shut =
        win.open.length > 1
          ? "they're all closed"
          : win.open.length === 1
            ? `the ${esc(lcFirst(win.open[0].name))} is closed`
            : 'the window is closed';
      const pills = win.list
        .map((w) => `<span class="wpill ${w.open ? 'open' : ''}">${icon(w.open ? 'window' : 'windowShut')}${esc(w.name)}${w.open ? ' · open' : ''}</span>`)
        .join('');
      const t = Number(a.temperature);
      const box = `
        <div class="wbox">
          <div class="wbox-row"><div class="wbox-lbl">${icon('window')}Heating paused</div>
            ${win.pauseAt !== null ? `<div class="wbox-left">${minsText(Date.now() - win.pauseAt)}</div>` : ''}</div>
          ${pills ? `<div class="wpills">${pills}</div>` : ''}
          <div class="wtxt">It comes back on${Number.isFinite(t) ? `, at <b>${deg(t)}</b>,` : ''} as soon as ${shut}.</div>
        </div>`;
      lower = ovr ? box + lower : lower + box;
    }

    const strip = this._strip(ovr ? this._overrideEnd() : null, win.paused ? win.pauseAt || Date.now() : null);

    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${THERMO_CSS}</style>
      <ha-card class="${win.paused ? 'paused' : ovr ? 'override' : ''}">
        <div class="head"><div class="name">${name}</div><div class="chips">${chip}</div></div>
        <div class="dial">
          <svg viewBox="0 0 300 300" role="slider" aria-label="Target temperature" tabindex="0">
            <path class="track" d="${arc(A0, A0 + SWEEP)}"/>
            <path class="fill" d=""/>
            ${schedMarker}
            ${curF === null ? '' : `<circle class="cur" cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="4.5"/>`}
            <circle class="handle" r="15" cx="0" cy="0"/>
          </svg>
          <div class="grab" aria-hidden="true"></div>
          <div class="center">
            <div class="lbl"></div>
            <div class="val"></div>
            ${sub}
            ${(() => {
              const inner = `${Number.isFinite(cur) ? `<span>${icon('therm')}${cur.toFixed(1)} °C</span>` : ''}
                ${Number.isFinite(hum) ? `<span class="hum">${icon('drop')}${Math.round(hum)}%</span>` : ''}`;
              return graphSources(this._cfg)
                ? `<button class="meta graph" aria-label="Temperature and heating history">${inner}</button>`
                : `<div class="meta">${inner}</div>`;
            })()}
          </div>
          <button class="pm minus" aria-label="Cooler">−</button>
          <button class="pm plus" aria-label="Warmer">+</button>
        </div>
        ${lower}
        ${strip}
      </ha-card>`;
    this._updateDial(idx);
    this._wire();
  }

  _strip(overrideEnd, pausedFrom) {
    return stripHtml(this._days, overrideEnd, this._cfg.schedule_path, true, modeOf(this._hass, this._cfg), pausedFrom);
  }

  /* compact tile: a small dial whose ring ends are the − / + buttons */
  _title() {
    const s = this._stateObj();
    return this._cfg.name || ((s && s.attributes.friendly_name) || this._cfg.entity).replace(/ Thermostat$/, '');
  }

  _openGraph() {
    openHistory(this._hass, this._cfg, this._title());
  }

  // Compact tile: with the graph on, the name opens the schedule and the rest of
  // the tile opens the graph; without it, the whole tile opens the schedule.
  /* row: a one-line thermostat (name, status, − / +) for a room sheet */
  _renderRow() {
    const s = this._stateObj();
    const name = esc(this._cfg.name || ((s && s.attributes.friendly_name) || this._cfg.entity).replace(/ Thermostat$/, ''));
    const note = this._cfg.note ? `<small>${esc(this._cfg.note)}</small>` : '';
    if (!s || s.state === 'unavailable' || s.state === 'unknown') {
      this.shadowRoot.innerHTML = `<style>${BASE_CSS}${ROW_CSS}</style>
        <div class="trow"><div class="tr"><div class="tn"><b>${name}</b><small>Thermostat unavailable</small>${note}</div></div></div>`;
      return;
    }
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${ROW_CSS}</style>
      <div class="trow"><div class="tr">
        <div class="tn"><b>${name}</b><span class="pill"></span><small class="tst"></small>${note}</div>
        <div class="pm"><button class="dn" aria-label="Cooler">−</button><output aria-live="polite"></output><button class="up" aria-label="Warmer">+</button></div>
      </div><button class="back" hidden>Back to schedule</button></div>`;
    const r = this.shadowRoot;
    r.querySelector('.dn').addEventListener('click', () => this._nudge(-1));
    r.querySelector('.up').addEventListener('click', () => this._nudge(1));
    r.querySelector('.back').addEventListener('click', () => this._miniBackToSchedule());
    this._updateRow(this._shownIdx());
  }

  _updateRow(idx) {
    const r = this.shadowRoot;
    const row = r.querySelector('.trow');
    if (!row || !r.querySelector('output')) return;
    const g = this._geom();
    const s = this._stateObj();
    const ovr = this._overrideActive();
    const win = this._win || { paused: false, opening: false };
    const heating = s.state === 'heat' && s.attributes.hvac_action === 'heating';
    row.classList.toggle('man', ovr);
    const pill = r.querySelector('.pill');
    let p = ['', idx === 0 ? 'Off' : 'Idle'];
    if (ovr) p = ['m', 'Manual'];
    else if (idx !== 0 && win.paused) p = ['w', 'Paused'];
    else if (idx !== 0 && heating) p = ['h', 'Heating'];
    pill.className = `pill ${p[0]}`;
    pill.textContent = p[1];
    r.querySelector('output').textContent = idx === 0 ? 'Off' : deg(this._temp(idx));
    r.querySelector('.dn').disabled = idx === 0;
    r.querySelector('.up').disabled = idx === g.n - 1;
    let st;
    if (win.paused && idx !== 0) st = `<span class="air">${esc(openNames(win.open))} open: heating paused</span>`;
    else if (win.opening && idx !== 0)
      st = `<span class="air">${esc(openNames(win.open))} open${win.pauseAt === null ? '' : ` · pauses in <span class="cd">${mss(win.pauseAt - Date.now())}</span>`}</span>`;
    else if (ovr) {
      const w = schedWord(modeOf(this._hass, this._cfg)).replace('On schedule', 'schedule');
      st = `Manual until <b>${clock(this._overrideEnd())}</b>, then back to the ${esc(w)}`;
    } else st = this._statusLine(this._schedNow()) || '';
    r.querySelector('.tst').innerHTML = st;
    r.querySelector('.back').hidden = !ovr;
  }

  _miniNameHtml(name) {
    const nameLink = this._cfg.schedule_path && graphSources(this._cfg);
    return nameLink
      ? `<div class="mname link" role="button" tabindex="0" aria-label="${name} schedule"><span class="mtxt">${name}</span>${icon('chev')}</div>`
      : `<div class="mname">${name}</div>`;
  }

  _renderMini() {
    const s = this._stateObj();
    const name = esc(this._title());
    const link = this._cfg.schedule_path || graphSources(this._cfg);
    if (!s || s.state === 'unavailable' || s.state === 'unknown') {
      this.shadowRoot.innerHTML = `<style>${BASE_CSS}${MINI_CSS}</style>
        <ha-card class="mini ${link ? 'link' : ''}"><div class="mspace">${icon('therm')}</div>
        ${this._miniNameHtml(name)}<div class="mstat">Unavailable</div></ha-card>`;
      this._wireMini();
      return;
    }
    const cur = Number(s.attributes.current_temperature);
    const capG = (cls, plus, a) => {
      const [x, y] = mpt(a);
      const X = x.toFixed(2);
      const Y = y.toFixed(2);
      const glyph = `M${(x - 4).toFixed(2)} ${Y}H${(x + 4).toFixed(2)}${plus ? `M${X} ${(y - 4).toFixed(2)}V${(y + 4).toFixed(2)}` : ''}`;
      return `<g class="mcap ${cls}" role="button" tabindex="0" aria-label="${plus ? 'Warmer' : 'Cooler'}">
          <circle class="hit" cx="${X}" cy="${Y}" r="15"/><circle class="k" cx="${X}" cy="${Y}" r="${MINI.cap}"/>
          <path class="glyph" d="${glyph}"/></g>`;
    };
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${MINI_CSS}</style>
      <ha-card class="mini ${link ? 'link' : ''}" ${link ? 'role="button" tabindex="0"' : ''} aria-label="${name}${graphSources(this._cfg) ? ' history' : ''}">
        <svg class="md" viewBox="0 0 100 84">
          <path class="mtrack" d="${miniArc(A0, A0 + SWEEP)}"/>
          <path class="mfill" d=""/>
          <circle class="mdot" r="3" cx="0" cy="0"/>
          <text class="mcur" x="${MINI.cx}" y="${MINI.cy - 1}">${Number.isFinite(cur) ? `${cur.toFixed(1)}°` : '–'}</text>
          <text class="mtgt" x="${MINI.cx}" y="${MINI.cy + 12}"></text>
          ${capG('minus', false, A0)}${capG('plus', true, A0 + SWEEP)}
        </svg>
        ${this._miniNameHtml(name)}
        <div class="mstat"></div>
      </ha-card>`;
    this._updateMini(this._shownIdx());
    this._wireMini();
  }

  _updateMini(idx) {
    const root = this.shadowRoot;
    const card = root.querySelector('ha-card.mini');
    const svg = root.querySelector('svg.md');
    if (!card || !svg) return;
    const g = this._geom();
    const s = this._stateObj();
    const ovr = this._overrideActive();
    const win = this._win || { paused: false, opening: false };
    let st = 'off';
    if (idx !== 0)
      st = win.paused ? 'paused' : ovr ? 'ovr' : s.state === 'heat' && s.attributes.hvac_action === 'heating' ? 'heating' : 'idle';
    card.classList.remove('off', 'ovr', 'heating', 'idle', 'paused');
    card.classList.add(st);
    card.classList.toggle('override', ovr && st !== 'paused');
    // Index 1 (the lowest temperature) leaves only the − cap coloured, the
    // highest fills the + cap; in between, the fill runs from cap edge to cap edge.
    let end = null;
    if (idx === g.n - 1) end = A0 + SWEEP;
    else if (idx >= 1) {
      const span = Math.max(1, g.n - 3);
      end = A0 + MINI_CAPA + ((idx - 1) / span) * (SWEEP - 2 * MINI_CAPA);
    }
    svg.querySelector('.mfill').setAttribute('d', end === null ? '' : miniArc(A0, end));
    const dot = svg.querySelector('.mdot');
    const showDot = idx > 1 && idx < g.n - 1;
    dot.style.display = showDot ? '' : 'none';
    if (showDot) {
      const [x, y] = mpt(end);
      dot.setAttribute('cx', x.toFixed(2));
      dot.setAttribute('cy', y.toFixed(2));
    }
    svg.querySelector('.mcap.minus').classList.toggle('lit', idx !== 0);
    svg.querySelector('.mcap.plus').classList.toggle('lit', idx === g.n - 1);
    svg.querySelector('.mcap.minus').classList.toggle('dis', idx === 0);
    svg.querySelector('.mcap.plus').classList.toggle('dis', idx === g.n - 1);
    svg.querySelector('.mtgt').textContent = idx === 0 ? 'Off' : `to ${deg(this._temp(idx))}`;
    let chip = ovr ? MINI_CHIP : '';
    let txt;
    if (st === 'paused') {
      txt = '';
      chip += `<span class="mwin">${icon('window')}Window</span>`;
    } else if (win.opening && idx !== 0)
      txt = `<span class="mair">${icon('window')}${
        win.pauseAt === null ? 'Window open' : `Pauses in <span class="cd">${mss(win.pauseAt - Date.now())}</span>`
      }</span>`;
    else if (st === 'off') txt = 'Off';
    else if (st === 'heating' || (st === 'ovr' && s.attributes.hvac_action === 'heating'))
      txt = `<span class="mheat">${icon('flame')}Heating</span>`;
    else txt = 'Holding';
    root.querySelector('.mstat').innerHTML = txt + chip;
  }

  _wireMini() {
    const root = this.shadowRoot;
    const card = root.querySelector('ha-card');
    const link = this._cfg.schedule_path;
    const graph = !!graphSources(this._cfg);
    const open = graph ? () => this._openGraph() : link ? () => navigate(link) : null;
    if (open && card) {
      card.addEventListener('click', open);
      card.addEventListener('keydown', (e) => e.target === card && e.key === 'Enter' && open());
    }
    const nm = root.querySelector('.mname.link');
    if (nm) {
      nm.addEventListener('click', (e) => {
        e.stopPropagation();
        navigate(link);
      });
      nm.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        navigate(link);
      });
    }
    wireMiniChip(root, () => this._miniBackToSchedule());
    root.querySelectorAll('.mcap').forEach((c) => {
      const dir = c.classList.contains('plus') ? 1 : -1;
      c.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!c.classList.contains('dis')) this._nudge(dir);
      });
      c.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        if (!c.classList.contains('dis')) this._nudge(dir);
      });
    });
  }

  // Tapping the tile's Manual chip: end the override, and show the schedule's
  // setting straight away while HA catches up.
  _miniBackToSchedule() {
    clearTimeout(this._sendT);
    const unsent = this._pending && !this._pending.sentAt;
    const timerOn = this._timerActive();
    this._optOvr = null;
    this._ending = Date.now();
    const sn = this._schedNow();
    if (sn) {
      const idx = sn.cur.on ? this._idxOf(sn.cur.t) : 0;
      this._pending = idx === this._actualIdx() ? null : { idx, sentAt: Date.now() };
    } else this._pending = null;
    this._render();
    const timer = this._cfg.override_timer;
    if (timerOn) this._hass.callService('timer', 'finish', { entity_id: timer });
    else if (!unsent)
      // The change was sent but HA hasn't started the timer yet: end it once it has.
      setTimeout(() => this._timerActive() && this._hass.callService('timer', 'finish', { entity_id: timer }), 2000);
  }

  _updateDial(idx) {
    if (this._cfg.compact) return this._updateMini(idx);
    if (this._cfg.row) return this._updateRow(idx);
    const root = this.shadowRoot;
    const g = this._geom();
    const ovr = this._overrideActive();
    const a = this._angle(idx);
    root.querySelector('.fill').setAttribute('d', idx === 0 ? '' : arc(A0, a));
    const [x, y] = pt(a);
    const h = root.querySelector('.handle');
    h.setAttribute('cx', x.toFixed(2));
    h.setAttribute('cy', y.toFixed(2));
    h.classList.toggle('off', idx === 0);
    const grab = root.querySelector('.grab');
    grab.style.left = `${(x / 3).toFixed(2)}%`;
    grab.style.top = `${(y / 3).toFixed(2)}%`;
    const paused = !!(this._win && this._win.paused) && idx !== 0;
    root.querySelector('ha-card').classList.toggle('override', ovr && !paused);
    root.querySelector('ha-card').classList.toggle('paused', paused);
    const lbl = root.querySelector('.lbl');
    const val = root.querySelector('.val');
    if (idx === 0) {
      lbl.textContent = ovr ? 'Manual' : 'Heating';
      val.innerHTML = '<span class="offtxt">Off</span>';
    } else {
      lbl.textContent = paused ? 'Paused' : ovr ? 'Manual' : 'Target';
      const t = this._temp(idx);
      const whole = Math.trunc(t);
      const dec = Math.round((t - whole) * 10);
      val.innerHTML = `<span class="big">${whole}</span><span class="dec">.${dec}°</span>`;
    }
    val.classList.toggle('dim', paused);
    lbl.classList.toggle('amber', ovr && !paused);
    lbl.classList.toggle('air', paused);
    root.querySelector('.minus').disabled = idx === 0;
    root.querySelector('.plus').disabled = idx === g.n - 1;
    root.querySelector('.dial > svg').setAttribute('aria-valuetext', idx === 0 ? 'Off' : deg(this._temp(idx)));
  }

  _wire() {
    const root = this.shadowRoot;
    const svg = root.querySelector('.dial > svg');
    const grab = root.querySelector('.grab');
    // Touch: only the dot (a finger-sized area around it) drags, so a swipe
    // anywhere else on the dial scrolls the page. Mouse: the whole ring drags.
    for (const el of [svg, grab]) {
      el.addEventListener('pointerdown', (e) => this._down(e, svg, el));
      el.addEventListener('pointermove', (e) => this._move(e, svg));
      el.addEventListener('pointerup', () => this._up());
      el.addEventListener('pointercancel', () => this._up());
    }
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') this._nudge(1), e.preventDefault();
      if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') this._nudge(-1), e.preventDefault();
    });
    root.querySelector('.minus').addEventListener('click', () => this._nudge(-1));
    root.querySelector('.plus').addEventListener('click', () => this._nudge(1));
    root.querySelectorAll('.ob').forEach((b) => b.addEventListener('click', () => this._overrideAct(b.dataset.act)));
    const gb = root.querySelector('.meta.graph');
    if (gb) gb.addEventListener('click', () => this._openGraph());
    const strip = root.querySelector('.strip.link');
    if (strip) {
      strip.addEventListener('click', () => navigate(this._cfg.schedule_path));
      strip.addEventListener('keydown', (e) => e.key === 'Enter' && navigate(this._cfg.schedule_path));
    }
  }

  _svgPoint(e, svg) {
    const r = svg.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * 300, y: ((e.clientY - r.top) / r.height) * 300 };
  }

  _down(e, svg, el) {
    const onGrab = el !== svg;
    if (!onGrab && e.pointerType !== 'mouse') return;
    const p = this._svgPoint(e, svg);
    const d = Math.hypot(p.x - CX, p.y - CY);
    if (!onGrab && (d < 82 || d > 165)) return;
    e.preventDefault();
    e.stopPropagation();
    this._dragging = true;
    clearTimeout(this._sendT);
    el.setPointerCapture(e.pointerId);
    // Grabbing the dot doesn't move it; only moving does.
    if (!onGrab) this._dragTo(p);
  }

  _move(e, svg) {
    if (!this._dragging) return;
    this._dragTo(this._svgPoint(e, svg));
  }

  _up() {
    if (!this._dragging) return;
    this._dragging = false;
    if (!this._pending) return; // grabbed and let go without moving
    this._expectOverride(this._pending.idx);
    this._send();
    this._render();
  }

  _dragTo(p) {
    const g = this._geom();
    let a = (Math.atan2(p.y - CY, p.x - CX) * 180) / Math.PI;
    if (a < 0) a += 360;
    let rel = (a - A0 + 360) % 360;
    const prev = this._shownIdx();
    if (rel > SWEEP) rel = prev > (g.n - 1) / 2 ? SWEEP : 0;
    const idx = Math.round((rel / SWEEP) * (g.n - 1));
    if (idx !== prev) {
      this._pending = { idx, sentAt: null };
      this._updateDial(idx);
      if (navigator.vibrate) navigator.vibrate(4);
    }
  }

  _nudge(dir) {
    this._ending = null;
    const g = this._geom();
    let idx = this._shownIdx();
    if (idx === 0 && dir > 0) {
      const last = Number(this._stateObj().attributes.temperature);
      idx = Number.isFinite(last) ? this._idxOf(last) : 1;
    } else idx = clamp(idx + dir, 0, g.n - 1);
    this._pending = { idx, sentAt: null };
    const wasOvr = this._overrideActive();
    this._expectOverride(idx);
    if (this._overrideActive() !== wasOvr) this._render();
    else this._updateDial(idx);
    this._queueSend(800); // short wait so several taps become one change
  }

  _queueSend(ms) {
    clearTimeout(this._sendT);
    this._sendT = setTimeout(() => this._send(), ms);
  }

  _send() {
    clearTimeout(this._sendT);
    const p = this._pending;
    if (!p || p.sentAt) return;
    if (p.idx === this._actualIdx()) {
      this._pending = null;
      this._optOvr = null;
      this._render();
      return;
    }
    const entity_id = this._cfg.entity;
    p.sentAt = Date.now();
    // Start the override timer here rather than waiting for the override
    // automation (it waits 5 s and then skips, because the timer is running).
    const startTimer = !!this._optOvr && !this._timerActive();
    const call =
      p.idx === 0
        ? this._hass.callService('climate', 'set_hvac_mode', { entity_id, hvac_mode: 'off' })
        : this._hass.callService('climate', 'set_temperature', {
            entity_id,
            temperature: this._temp(p.idx),
            hvac_mode: 'heat',
          });
    call
      .then(() => {
        if (startTimer)
          return this._hass.callService('timer', 'start', {
            entity_id: this._cfg.override_timer,
            duration: '02:00:00',
          });
      })
      .catch((err) => {
        this._pending = null;
        this._optOvr = null;
        this._render();
        alert(`Couldn't change the heating: ${err.message || err}`);
      });
  }

  _overrideAct(act) {
    const timer = this._cfg.override_timer;
    if (act === 'end') {
      this._hass.callService('timer', 'finish', { entity_id: timer });
      return;
    }
    if (act === 'until') {
      // Restart the override timer so it ends exactly at the schedule's next change.
      const at = this._untilAt;
      if (!at || this._overrideEnd().getTime() >= at.getTime() - 60000) return;
      const secs = Math.round((at.getTime() - Date.now()) / 1000);
      if (secs <= 60) return;
      this._hass.callService('timer', 'start', { entity_id: timer, duration: secs });
      return;
    }
    const [domain, service] = this._cfg.adjust_script.split('.');
    this._hass.callService(domain, service, { room: this._room, minutes: act === 'plus30' ? 30 : -30 });
  }
}

const THERMO_CSS = `
  ha-card.override { --ha-card-border-color: var(--hc-amber); --ha-card-border-width: 2px; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .name { font-size: 18px; font-weight: 500; }
  .chip { display: flex; align-items: center; gap: 6px; font-size: 13px; }
  .chip.heat { color: var(--hc-heat); }
  .chip.amber { color: #1c1d20; background: var(--hc-amber); border-radius: 12px; padding: 4px 10px; font-weight: 500; }
  .chip.amber svg { width: 14px; height: 14px; }
  .dial { position: relative; width: 260px; max-width: 100%; aspect-ratio: 1; align-self: center; }
  .dial svg { width: 100%; height: 100%; touch-action: manipulation; outline: none; display: block; }
  .grab { position: absolute; width: 56px; height: 56px; margin: -28px 0 0 -28px; border-radius: 50%; touch-action: none; cursor: grab; -webkit-tap-highlight-color: transparent; }
  .track, .fill { fill: none; stroke-width: 22; stroke-linecap: round; }
  .track { stroke: var(--hc-track); }
  .fill { stroke: var(--hc-heat); }
  .cur { fill: var(--primary-text-color); opacity: 0.85; }
  .smark { fill: none; stroke: var(--primary-text-color); stroke-width: 2; stroke-dasharray: 2.5 2.5; }
  .handle { fill: #fff; stroke: var(--ha-card-background, var(--card-background-color, #1c1d20)); stroke-width: 4; cursor: grab; filter: drop-shadow(0 1px 3px rgba(0,0,0,.35)); }
  .override .handle { fill: var(--hc-amber); }
  .handle.off { fill: var(--secondary-text-color); }
  .center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; pointer-events: none; }
  .lbl { font-size: 13px; color: var(--secondary-text-color); }
  .lbl.amber { color: var(--hc-amber); }
  .val { display: flex; align-items: flex-start; line-height: 1; }
  .big { font-size: 60px; font-weight: 400; }
  .dec { font-size: 22px; margin-top: 4px; }
  .offtxt { font-size: 48px; color: var(--secondary-text-color); }
  .sub { font-size: 12px; color: var(--secondary-text-color); }
  .meta { display: flex; gap: 14px; font-size: 15px; color: var(--secondary-text-color); margin-top: 6px; }
  .meta span { display: flex; align-items: center; gap: 4px; }
  .meta svg { width: 15px; height: 15px; }
  .meta .hum { color: var(--hc-hum); }
  .meta.graph { pointer-events: auto; border: 0; border-radius: 16px; padding: 5px 10px; gap: 12px; align-items: center;
    background: color-mix(in srgb, var(--primary-text-color) 7%, transparent); color: var(--secondary-text-color); font-size: 15px; }
  .meta.graph:hover { background: color-mix(in srgb, var(--primary-text-color) 12%, transparent); }
  .meta.graph:active { filter: brightness(0.9); }
  .pm { position: absolute; bottom: 2%; width: 44px; height: 44px; border-radius: 22px; border: 0; background: var(--hc-panel); font-size: 24px; line-height: 1; display: flex; align-items: center; justify-content: center; }
  .pm.minus { left: 27%; }
  .pm.plus { right: 27%; }
  .status { text-align: center; font-size: 14px; color: var(--secondary-text-color); }
  .status b { font-weight: 500; color: var(--primary-text-color); }
  .ovr { background: color-mix(in srgb, var(--hc-amber) 13%, transparent); border: 1px solid color-mix(in srgb, var(--hc-amber) 40%, transparent); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
  .ovr-row { display: flex; align-items: center; justify-content: space-between; }
  .ovr-lbl { display: flex; align-items: center; gap: 8px; font-size: 14px; color: var(--hc-amber); }
  .ovr-lbl svg { width: 18px; height: 18px; }
  .ovr-left { font-size: 26px; font-weight: 500; font-variant-numeric: tabular-nums; }
  .bar { height: 6px; border-radius: 3px; background: color-mix(in srgb, var(--hc-amber) 25%, transparent); overflow: hidden; }
  .bar div { height: 100%; background: var(--hc-amber); border-radius: 3px; }
  .ovr-txt { font-size: 13px; color: var(--secondary-text-color); }
  .ovr-btns { display: flex; gap: 8px; }
  .ob { flex: 1; height: 44px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--hc-amber) 45%, transparent); background: transparent; font-weight: 500; font-size: 14px; }
  .ob.main { flex: 1.6; border: 0; background: var(--hc-amber); color: #1c1d20; }
  .ob.until { flex: 1.25; border-style: dashed; display: flex; flex-direction: column; align-items: center; justify-content: center; line-height: 1.15; white-space: nowrap; padding: 0 4px; }
  .ob.until small { font-size: 11px; font-weight: 400; color: var(--secondary-text-color); }
  .ob.until.done { border-style: solid; border-color: var(--hc-amber); color: var(--hc-amber); cursor: default; }
  .strip { display: flex; flex-direction: column; gap: 6px; background: var(--hc-panel); border-radius: 12px; padding: 12px; margin-top: 2px; }
  .strip.link { cursor: pointer; }
  .strip-head { display: flex; justify-content: space-between; font-size: 13px; }
  .go { display: flex; align-items: center; gap: 2px; color: var(--hc-heat); }
  .lbls, .ticks { position: relative; height: 14px; font-size: 11px; }
  .lbls span { position: absolute; text-align: center; color: var(--secondary-text-color); }
  .ticks span { position: absolute; transform: translateX(-50%); color: var(--secondary-text-color); }
  .ticks span:first-child { transform: none; }
  .ticks span:last-child { transform: translateX(-100%); }
  .bar2 { position: relative; height: 14px; background: var(--hc-track); border-radius: 7px; }
  .seg { position: absolute; top: 0; bottom: 0; background: var(--hc-heat); border-radius: 4px; }
  .ovseg { background: repeating-linear-gradient(135deg, var(--hc-amber) 0 4px, color-mix(in srgb, var(--hc-amber) 60%, #000) 4px 8px); }
  .nowm { position: absolute; top: -4px; bottom: -4px; width: 2px; margin-left: -1px; background: var(--primary-text-color); border-radius: 1px; }
  /* paused by an open window */
  .chips { display: flex; align-items: center; gap: 6px; }
  .chip.air { color: var(--hc-air); }
  .chip.win { color: var(--hc-on-air); background: var(--hc-air); border-radius: 12px; padding: 4px 10px; font-weight: 500; }
  .chip.air svg, .chip.win svg { width: 14px; height: 14px; }
  ha-card.paused { --ha-card-border-color: color-mix(in srgb, var(--hc-air) 70%, transparent); --ha-card-border-width: 2px; }
  .paused .fill { stroke: color-mix(in srgb, var(--hc-air) 35%, var(--ha-card-background, var(--card-background-color, #1c1c1c))); }
  .paused .handle { fill: #8a8a8a; }
  .lbl.air { color: var(--hc-air); font-weight: 500; }
  .val.dim { opacity: 0.45; }
  .status .air { color: var(--hc-air); }
  .cd { font-variant-numeric: tabular-nums; }
  .wbox { background: color-mix(in srgb, var(--hc-air) 11%, transparent); border: 1px solid color-mix(in srgb, var(--hc-air) 38%, transparent); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 8px; }
  .wbox-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .wbox-lbl { display: flex; align-items: center; gap: 8px; font-size: 14px; color: var(--hc-air); }
  .wbox-lbl svg { width: 18px; height: 18px; }
  .wbox-left { font-size: 22px; font-weight: 500; font-variant-numeric: tabular-nums; }
  .wpills { display: flex; gap: 6px; flex-wrap: wrap; }
  .wpill { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; padding: 3px 9px; border-radius: 10px; background: var(--hc-panel); color: var(--secondary-text-color); }
  .wpill.open { background: color-mix(in srgb, var(--hc-air) 18%, transparent); color: var(--hc-air); }
  .wpill svg { width: 13px; height: 13px; }
  .wtxt { font-size: 13px; color: var(--secondary-text-color); line-height: 1.45; }
  .wtxt b { color: var(--primary-text-color); font-weight: 500; }
  .pseg { background: repeating-linear-gradient(135deg, var(--hc-air) 0 4px, color-mix(in srgb, var(--hc-air) 45%, #000) 4px 8px); border-radius: 0; }
  .dimseg { background: var(--ha-card-background, var(--card-background-color, #1c1c1c)); opacity: 0.55; border-radius: 0; }
`;

/* ---------- compact tile (thermostat and hot water, `compact: true`) ---------- */

// A small 270° ring in a 100 x 84 box. Its two ends carry round − / + caps; the
// fill runs between the caps' edges, so the last step up or down fills a cap.
const MINI = { cx: 50, cy: 44, r: 34, cap: 10 };
const MINI_CAPA = (2 * Math.asin(MINI.cap / (2 * MINI.r)) * 180) / Math.PI;
const mpt = (a) => [MINI.cx + MINI.r * Math.cos((a * Math.PI) / 180), MINI.cy + MINI.r * Math.sin((a * Math.PI) / 180)];
function miniArc(a0, a1) {
  if (a1 - a0 < 0.01) return '';
  const [x0, y0] = mpt(a0);
  const [x1, y1] = mpt(a1);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${MINI.r} ${MINI.r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

// The Manual chip on a compact tile ends the override when tapped. It looks like
// a plain chip; an invisible area around it makes it a finger-sized target.
const MINI_CHIP = '<span class="mchip" role="button" tabindex="0" aria-label="Manual. Tap to go back to the schedule">Manual</span>';
function wireMiniChip(root, onEnd) {
  const stat = root.querySelector('.mstat');
  if (!stat) return;
  const hit = (e) => e.target.closest && e.target.closest('.mchip');
  stat.addEventListener('click', (e) => {
    if (!hit(e)) return;
    e.stopPropagation();
    onEnd();
  });
  stat.addEventListener('keydown', (e) => {
    if (!hit(e) || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    e.stopPropagation();
    onEnd();
  });
}

const MINI_CSS = `
  ha-card.mini {
    --mc-track: color-mix(in srgb, var(--primary-text-color, #888) 16%, var(--ha-card-background, var(--card-background-color, #fff)));
    --mc: var(--mc-track);
    padding: 6px 8px 10px; gap: 0; align-items: center; text-align: center; height: 100%; box-sizing: border-box;
    -webkit-tap-highlight-color: transparent;
  }
  ha-card.mini.link { cursor: pointer; }
  ha-card.mini.override { --ha-card-border-color: var(--hc-amber); --ha-card-border-width: 2px; }
  ha-card.mini:focus-visible { outline: 2px solid var(--primary-color); outline-offset: -2px; }
  .mini.heating { --mc: var(--hc-heat); }
  .mini.idle { --mc: color-mix(in srgb, var(--hc-heat) 55%, var(--ha-card-background, var(--card-background-color, #fff))); }
  .mini.ovr { --mc: var(--hc-amber); }
  .md { width: 100%; max-width: 150px; display: block; touch-action: manipulation; overflow: visible; }
  .mtrack, .mfill { fill: none; stroke-width: 6; stroke-linecap: butt; }
  .mtrack { stroke: var(--mc-track); }
  .mfill { stroke: var(--mc); }
  .mdot { fill: var(--mc); }
  .mcur { font-size: 19px; font-weight: 500; fill: var(--primary-text-color); text-anchor: middle; }
  .mtgt { font-size: 11px; fill: var(--secondary-text-color); text-anchor: middle; }
  .mcap { cursor: pointer; outline: none; }
  .mcap .hit { fill: transparent; }
  .mcap .k { fill: var(--mc-track); }
  .mcap.lit .k { fill: var(--mc); }
  .mcap .glyph { fill: none; stroke: var(--primary-text-color); stroke-width: 2; stroke-linecap: round; }
  .mcap.lit .glyph { stroke: var(--hc-on-heat); }
  .mcap.dis { cursor: default; }
  .mcap.dis .glyph { opacity: 0.35; }
  .mcap:active:not(.dis) .k { filter: brightness(0.88); }
  .mcap:focus-visible .k { stroke: var(--primary-color); stroke-width: 1.5; }
  .mspace { width: 100%; max-width: 150px; aspect-ratio: 100 / 84; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: var(--secondary-text-color); }
  .mspace > svg.i { width: 28px; height: 28px; }
  .mname { font-size: 14px; font-weight: 500; margin-top: 2px; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mstat { font-size: 12px; color: var(--secondary-text-color); display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px; min-height: 18px; }
  .mheat { color: var(--hc-heat); display: inline-flex; align-items: center; gap: 3px; }
  .mheat svg { width: 13px; height: 13px; }
  .mchip { position: relative; font-size: 11px; line-height: 16px; padding: 0 7px; border-radius: 8px; background: var(--hc-amber); color: #1c1d20; font-weight: 500; cursor: pointer; outline: none; }
  .mchip::before { content: ''; position: absolute; inset: -9px -12px; }
  .mchip:active { filter: brightness(0.88); }
  .mchip:focus-visible { box-shadow: 0 0 0 2px var(--primary-color); }
  .mhw { width: 52px; height: 52px; border-radius: 26px; display: flex; align-items: center; justify-content: center; background: var(--hc-panel); color: var(--secondary-text-color); }
  .mhw.on { background: color-mix(in srgb, var(--hc-heat) 20%, transparent); color: var(--hc-heat); }
  .mhw svg { width: 26px; height: 26px; }
  .mact { height: 32px; min-width: 104px; padding: 0 14px; border-radius: 16px; border: 0; background: var(--hc-panel); font-size: 13px; font-weight: 500; }
  .override .mact { background: var(--hc-amber); color: #1c1d20; }
  .mname.link { display: inline-flex; align-items: center; justify-content: center; gap: 1px; cursor: pointer; outline: none; position: relative; padding: 0 2px; }
  .mname.link::before { content: ''; position: absolute; inset: -8px -10px; }
  .mname.link svg { width: 14px; height: 14px; flex: none; color: var(--secondary-text-color); }
  .mname.link:focus-visible { box-shadow: 0 0 0 2px var(--primary-color); border-radius: 4px; }
  .mname.link:active { opacity: 0.7; }
  .mname .mtxt { overflow: hidden; text-overflow: ellipsis; }
  /* paused by an open window */
  ha-card.mini.paused {
    --mc: color-mix(in srgb, var(--hc-air) 45%, var(--ha-card-background, var(--card-background-color, #fff)));
    --ha-card-border-color: color-mix(in srgb, var(--hc-air) 70%, transparent); --ha-card-border-width: 2px;
  }
  .mair { color: var(--hc-air); display: inline-flex; align-items: center; gap: 3px; font-variant-numeric: tabular-nums; }
  .mair svg { width: 13px; height: 13px; }
  .mwin { font-size: 11px; line-height: 16px; padding: 0 7px; border-radius: 8px; font-weight: 500; background: var(--hc-air); color: var(--hc-on-air); display: inline-flex; align-items: center; gap: 3px; }
  .mwin svg { width: 11px; height: 11px; }
`;

/* ======================================================================
 * Day graph: temperature, humidity and heating over a day, in a sheet that
 * the thermostat card opens. Like Tado's graph: the area under the temperature
 * is shaded while the room was heating, darker the more the valve was open.
 * ==================================================================== */

const GRAPH_BACK_DAYS = 9; // the recorder keeps 10 days by default
const GRAPH_H = 250;
const G_TOP = 30; // upper reference line
const G_BOT = 194; // lower reference line
const WX_MDI = {
  'clear-night': 'weather-night',
  cloudy: 'weather-cloudy',
  exceptional: 'alert-circle-outline',
  fog: 'weather-fog',
  hail: 'weather-hail',
  lightning: 'weather-lightning',
  'lightning-rainy': 'weather-lightning-rainy',
  partlycloudy: 'weather-partly-cloudy',
  pouring: 'weather-pouring',
  rainy: 'weather-rainy',
  snowy: 'weather-snowy',
  'snowy-rainy': 'weather-snowy-rainy',
  sunny: 'weather-sunny',
  windy: 'weather-windy',
  'windy-variant': 'weather-windy-variant',
};
function wxIcon(cond, d) {
  const night = d.getHours() < 7 || d.getHours() >= 17;
  if (night && cond === 'partlycloudy') return 'mdi:weather-night-partly-cloudy';
  if (night && cond === 'sunny') return 'mdi:weather-night';
  return WX_MDI[cond] ? `mdi:${WX_MDI[cond]}` : null;
}

// Where the graph's data comes from. Without a `graph:` block, the thermostat
// entity's own attributes are used; `graph: false` turns the graph off.
function graphSources(cfg) {
  if (cfg.graph === false) return null;
  const g = cfg.graph && typeof cfg.graph === 'object' ? cfg.graph : {};
  const pick = (k) => (g[k] === undefined ? cfg.entity : g[k] || null);
  return {
    temperature: pick('temperature'),
    humidity: pick('humidity'),
    heating: pick('heating'),
    demand: g.demand || null,
    outside: g.outside || null,
    weather: g.weather || null,
    windows: windowIds(cfg),
  };
}

const isClimate = (id) => !!id && id.startsWith('climate.');
const histTime = (e) => (e.lu ?? e.lc ?? 0) * 1000;
const graphCache = new Map();

async function loadGraphDay(hass, src, start, end) {
  const wins = src.windows || [];
  const ids = [...new Set([...Object.values(src).filter((v) => typeof v === 'string'), ...wins])];
  const q = (entity_ids, attrs) =>
    entity_ids.length
      ? hass.callWS({
          type: 'history/history_during_period',
          start_time: new Date(start).toISOString(),
          end_time: new Date(end).toISOString(),
          entity_ids,
          include_start_time_state: true,
          significant_changes_only: false,
          minimal_response: !attrs,
          no_attributes: !attrs,
        })
      : Promise.resolve({});
  const [a, b] = await Promise.all([q(ids.filter(isClimate), true), q(ids.filter((i) => !isClimate(i)), false)]);
  const rows = { ...a, ...b };
  const num = (id, attr) =>
    id ? (rows[id] || []).map((e) => [histTime(e), Number(isClimate(id) ? e.a && e.a[attr] : e.s)]) : [];
  const heatRows = src.heating
    ? (rows[src.heating] || []).map((e) => [
        histTime(e),
        isClimate(src.heating) ? !!e.a && e.a.hvac_action === 'heating' : e.s === 'on' || e.s === 'heating',
      ])
    : null;
  const step = 5 * 60000;
  const temp = smoothPts(samplePts(num(src.temperature, 'current_temperature'), start, end, step));
  const hum = src.humidity ? smoothPts(samplePts(num(src.humidity, 'current_humidity'), start, end, step)) : null;
  const demand = num(src.demand).filter(([, v]) => Number.isFinite(v));
  const heat = heatRows ? heatIntervals(heatRows, start, end) : null;
  return {
    start,
    end,
    temp,
    hum,
    heat,
    segs: heat ? heatSegments(heat, demand, !!src.demand, start, end) : [],
    outside: num(src.outside),
    weather: src.weather ? (rows[src.weather] || []).map((e) => [histTime(e), e.s]) : [],
    // When any of the windows was open (merged).
    open: mergeIvs(wins.flatMap((id) => heatIntervals((rows[id] || []).map((e) => [histTime(e), e.s === 'on']), start, end))),
  };
}

function mergeIvs(ivs) {
  const out = [];
  for (const [a, b] of ivs.slice().sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

// Step-hold samples every `step` ms; unavailable stretches become null (a gap).
function samplePts(series, start, end, step) {
  const out = [];
  let i = 0;
  let cur = NaN;
  const at = (t) => {
    while (i < series.length && series[i][0] <= t) cur = series[i++][1];
    out.push([t, Number.isFinite(cur) ? cur : null]);
  };
  for (let t = start; t < end; t += step) at(t);
  at(end);
  return out;
}
function smoothPts(pts) {
  return pts.map(([t, v], i) => {
    if (v === null) return [t, null];
    let s = 0;
    let n = 0;
    for (let k = i - 1; k <= i + 1; k++) {
      const p = pts[k];
      if (p && p[1] !== null) (s += p[1]), n++;
    }
    return [t, s / n];
  });
}
function valueAt(series, t) {
  let v = null;
  for (const [ts, x] of series) {
    if (ts > t) break;
    v = x;
  }
  return v;
}
function heatIntervals(rows, start, end) {
  const out = [];
  let on = null;
  for (const [t0, v] of rows) {
    const t = clamp(t0, start, end);
    if (v && on === null) on = t;
    else if (!v && on !== null) {
      if (t > on) out.push([on, t]);
      on = null;
    }
  }
  if (on !== null && end > on) out.push([on, end]);
  return out;
}
// When the room heated, from two sources:
// - `ivs`: periods from the `heating` entity (exact times; for Tado over HomeKit,
//   small top-ups with the valve only a few percent open show as idle);
// - `demand`: Tado's heating demand (valve opening, %) from its cloud, read every
//   30 minutes, so it catches those top-ups but only to about 30 minutes.
// A demand reading above 0 counts as heating until the next reading. Where the
// heating entity saw a heat end inside such a stretch and the next reading is 0,
// that end wins. The result is split wherever either source changes; each piece
// has the valve opening `d` (null if unknown) and `src`: 'local' if the heating
// entity saw it, 'cloud' if only the demand did (its edges are approximate).
function heatSegments(ivs, demand, hasDemand, start, end) {
  if (!hasDemand) return ivs.map(([a, b]) => ({ a, b, d: null, src: 'local' }));
  const dem = [];
  for (const p of demand) {
    if (dem.length && dem[dem.length - 1][0] === p[0]) dem[dem.length - 1] = p;
    else dem.push(p);
  }
  const nextPos = (t, until) => {
    const r = dem.find(([m, v]) => m > t && m <= until && v > 0);
    return r ? r[1] : null;
  };
  const cloud = [];
  for (let i = 0; i < dem.length; i++) {
    const [m, v] = dem[i];
    if (!(v > 0)) continue;
    const a = Math.max(m, start);
    let b = i + 1 < dem.length ? dem[i + 1][0] : end;
    if (i + 1 >= dem.length || !(dem[i + 1][1] > 0)) for (const [, lb] of ivs) if (lb > a && lb < b) b = lb;
    b = Math.min(b, end);
    if (b > a) cloud.push([a, b, v]);
  }
  const cuts = [...new Set([...ivs.flat(), ...cloud.flatMap(([a, b]) => [a, b])])].sort((x, y) => x - y);
  const out = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const a = cuts[i];
    const b = cuts[i + 1];
    const mid = (a + b) / 2;
    const l = ivs.some(([x, y]) => x <= mid && mid < y);
    const c = cloud.find(([x, y]) => x <= mid && mid < y);
    if (!l && !c) continue;
    let d = c ? c[2] : valueAt(dem, a);
    if (!(d > 0)) d = nextPos(a, b + 35 * 60000);
    const src = l ? 'local' : 'cloud';
    const prev = out[out.length - 1];
    if (prev && prev.b === a && prev.src === src && prev.d === d) prev.b = b;
    else out.push({ a, b, d, src });
  }
  // Drop cloud slivers under a minute (e.g. a reading carried over from the day before).
  return out.filter((s) => s.src === 'local' || s.b - s.a >= 60000);
}
// Whole-number reference lines with a little room above and below the line.
function graphScale(pts, minSpan, margin) {
  const f = (pts || []).map((p) => p[1]).filter((v) => v !== null);
  if (!f.length) return null;
  let lo = Math.floor(Math.min(...f) - margin);
  let hi = Math.ceil(Math.max(...f) + margin);
  while (hi - lo < minSpan) {
    hi += 1;
    if (hi - lo < minSpan) lo -= 1;
  }
  return { lo, hi };
}
const heatOpacity = (d) => (d === null ? 0.45 : 0.28 + 0.47 * (clamp(d, 0, 100) / 100));
const HEAT_FADE = 15 * 60000; // soft edge on each approximate end of a 'cloud' piece
function durText(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

class HeatingHistoryDialog extends HTMLElement {
  show(hass, src, title, current) {
    this._hass = hass;
    this._src = src;
    this._title = title;
    this._current = current;
    this._day = 0;
    this._hover = null;
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${GRAPH_CSS}</style>
      <div class="scrim"></div>
      <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}: temperature and heating history">
        <div class="top">
          <div class="ttl">${esc(title)}</div>
          <button class="x" aria-label="Close">${icon('close')}</button>
        </div>
        <div class="nav">
          <button class="prev" aria-label="Previous day">${icon('chevl')}</button>
          <div class="day"></div>
          <button class="next" aria-label="Next day">${icon('chev')}</button>
        </div>
        <div class="read"></div>
        <div class="wx"></div>
        <div class="plot"><div class="msg muted">Loading…</div></div>
        <div class="legend">
          <span><i class="lt"></i>Temperature</span>
          ${src.humidity ? '<span><i class="lh"></i>Humidity</span>' : ''}
          ${src.heating ? `<span><i class="lb"></i>Heating${src.demand ? ' (darker: valve more open)' : ''}</span>` : ''}
          ${src.windows && src.windows.length ? '<span><i class="lw"></i>Window open</span>' : ''}
        </div>
      </div>`;
    const r = this.shadowRoot;
    r.querySelector('.scrim').addEventListener('click', () => this.close());
    r.querySelector('.x').addEventListener('click', () => this.close());
    r.querySelector('.prev').addEventListener('click', () => this._go(1));
    r.querySelector('.next').addEventListener('click', () => this._go(-1));
    this._onKey = (e) => {
      if (e.key === 'Escape') this.close();
      if (e.key === 'ArrowLeft') this._go(1);
      if (e.key === 'ArrowRight') this._go(-1);
    };
    document.addEventListener('keydown', this._onKey);
    document.body.appendChild(this);
    this._ro = new ResizeObserver(() => this._draw());
    this._ro.observe(r.querySelector('.plot'));
    r.querySelector('.x').focus();
    this._load();
  }

  close() {
    document.removeEventListener('keydown', this._onKey);
    if (this._ro) this._ro.disconnect();
    this.remove();
  }

  _go(dir) {
    const d = clamp(this._day + dir, 0, GRAPH_BACK_DAYS);
    if (d === this._day) return;
    this._day = d;
    this._hover = null;
    this._load();
  }

  _range() {
    const now = new Date();
    const mid = new Date(now.getFullYear(), now.getMonth(), now.getDate() - this._day).getTime();
    if (this._day > 0) return [mid, new Date(now.getFullYear(), now.getMonth(), now.getDate() - this._day + 1).getTime()];
    // Today runs from midnight to now (at least the last 6 hours).
    return [Math.min(mid, now.getTime() - 6 * 3600000), now.getTime()];
  }

  async _load() {
    const r = this.shadowRoot;
    const [start, end] = this._range();
    const d = new Date(start + 3600000 * 12);
    r.querySelector('.day').textContent =
      this._day === 0 ? 'Today' : this._day === 1 ? 'Yesterday' : `${LONG[dayIdx(d)]} ${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })}`;
    r.querySelector('.prev').disabled = this._day >= GRAPH_BACK_DAYS;
    r.querySelector('.next').disabled = this._day === 0;
    const key = `${JSON.stringify(this._src)}|${start}`;
    const day = this._day;
    this._data = null;
    this._draw();
    try {
      let data = this._day > 0 && graphCache.get(key);
      if (!data) {
        data = await loadGraphDay(this._hass, this._src, start, end);
        if (this._day > 0) graphCache.set(key, data);
      }
      if (day !== this._day) return;
      this._data = data;
      this._err = null;
    } catch (e) {
      if (day !== this._day) return;
      this._err = e.message || String(e);
    }
    this._draw();
  }

  _draw() {
    const r = this.shadowRoot;
    const plot = r.querySelector('.plot');
    const data = this._data;
    if (!data) {
      plot.innerHTML = `<div class="msg muted">${this._err ? `Couldn't load the history: ${esc(this._err)}` : 'Loading…'}</div>`;
      r.querySelector('.wx').innerHTML = '';
      r.querySelector('.read').innerHTML = '&nbsp;';
      return;
    }
    const W = Math.max(200, Math.round(plot.clientWidth));
    const H = GRAPH_H;
    const { start, end } = data;
    const X = (t) => ((t - start) / (end - start)) * W;
    const ts = graphScale(data.temp, 2, 0.2);
    const hs = graphScale(data.hum, 4, 1);
    if (!ts) {
      plot.innerHTML = '<div class="msg muted">No temperature readings for this day.</div>';
      r.querySelector('.wx').innerHTML = '';
      this._readout();
      return;
    }
    const Y = (s) => (v) => G_BOT - ((v - s.lo) / (s.hi - s.lo)) * (G_BOT - G_TOP);
    const yT = Y(ts);
    const yH = hs ? Y(hs) : null;
    const line = (pts, y) => {
      let d = '';
      let pen = false;
      for (const [t, v] of pts) {
        if (v === null) {
          pen = false;
          continue;
        }
        d += `${pen ? 'L' : 'M'}${X(t).toFixed(1)} ${y(v).toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    // The area under the temperature line, one closed shape per stretch of readings.
    let area = '';
    let run = [];
    const flush = () => {
      if (run.length > 1) {
        area += `M${X(run[0][0]).toFixed(1)} ${H}`;
        for (const [t, v] of run) area += `L${X(t).toFixed(1)} ${yT(v).toFixed(1)}`;
        area += `L${X(run[run.length - 1][0]).toFixed(1)} ${H}Z`;
      }
      run = [];
    };
    for (const p of data.temp) p[1] === null ? flush() : run.push(p);
    flush();
    // Heating bands. A piece only the cloud saw fades in and out over HEAT_FADE at
    // each end that doesn't touch another piece, since its exact times aren't known.
    let fades = '';
    const bands = data.segs
      .map((s, i) => {
        const op = heatOpacity(s.d).toFixed(2);
        const softA = s.src === 'cloud' && !data.segs.some((o) => o !== s && o.b === s.a);
        const softB = s.src === 'cloud' && !data.segs.some((o) => o !== s && o.a === s.b);
        if (!softA && !softB) {
          return `<rect x="${X(s.a).toFixed(1)}" y="0" width="${Math.max(1, X(s.b) - X(s.a)).toFixed(1)}" height="${H}" fill-opacity="${op}"/>`;
        }
        const half = (s.b - s.a) / 2;
        const f = Math.min(HEAT_FADE, half);
        const a0 = softA ? s.a - f : s.a;
        const b0 = softB ? s.b + f : s.b;
        const x0 = X(a0);
        const w = Math.max(1, X(b0) - x0);
        const pc = (t) => clamp(((X(t) - x0) / w) * 100, 0, 100).toFixed(1);
        const stop = (o, a) => `<stop offset="${o}%" style="stop-color:var(--hc-heat);stop-opacity:${a}"/>`;
        fades += `<linearGradient id="fade${i}" x1="0" x2="1" y1="0" y2="0">${softA ? stop(0, 0) : ''}${stop(
          pc(softA ? s.a + f : s.a),
          op
        )}${stop(pc(softB ? s.b - f : s.b), op)}${softB ? stop(100, 0) : ''}</linearGradient>`;
        return `<rect x="${x0.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${H}" style="fill:url(#fade${i})"/>`;
      })
      .join('');
    // Time ticks on whole hours: every 2 h for a short day, 4 h otherwise.
    const stepH = (end - start) / 3600000 <= 8 ? 2 : 4;
    const ticks = [];
    const t0 = new Date(start);
    t0.setMinutes(0, 0, 0);
    for (let t = t0.getTime(); t <= end; t += 3600000) {
      const dt = new Date(t);
      if (t < start || dt.getHours() % stepH) continue;
      const x = X(t);
      if (x < 26 || x > W - 26) continue;
      ticks.push({ t, x, dt });
    }
    const lbl = (y, cls, txt) => `<text class="${cls}" x="8" y="${y}">${txt}</text>`;
    plot.innerHTML = `
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">
        <defs><clipPath id="under"><path d="${area}"/></clipPath>${fades}</defs>
        ${(data.open || [])
          .map(([a, b]) => {
            const x = X(a).toFixed(1);
            const w = Math.max(2, X(b) - X(a)).toFixed(1);
            return `<rect class="wband" x="${x}" y="0" width="${w}" height="${H}"/><rect class="wbar" x="${x}" y="0" width="${w}" height="4" rx="2"/>`;
          })
          .join('')}
        <path class="area" d="${area}"/>
        <g class="heat" clip-path="url(#under)">${bands}</g>
        <line class="grid" x1="0" x2="${W}" y1="${G_TOP}" y2="${G_TOP}"/>
        <line class="grid faint" x1="0" x2="${W}" y1="${(G_TOP + G_BOT) / 2}" y2="${(G_TOP + G_BOT) / 2}"/>
        <line class="grid" x1="0" x2="${W}" y1="${G_BOT}" y2="${G_BOT}"/>
        ${yH ? `<path class="hline" d="${line(data.hum, yH)}"/>` : ''}
        <path class="tline" d="${line(data.temp, yT)}"/>
        ${lbl(G_TOP - 9, 'tl', `${ts.hi}°`)}
        ${hs ? lbl(G_TOP + 19, 'hl', `${hs.hi}%`) : ''}
        ${lbl(G_BOT - 9, 'tl', `${ts.lo}°`)}
        ${hs ? lbl(G_BOT + 19, 'hl', `${hs.lo}%`) : ''}
        ${ticks.map((k) => `<text class="tick" x="${k.x.toFixed(1)}" y="${H - 8}">${clock(k.dt)}</text>`).join('')}
        <g class="cursor" style="display:none">
          <line class="cl" x1="0" x2="0" y1="${G_TOP - 18}" y2="${H}"/>
          ${yH ? '<circle class="ch" r="4"/>' : ''}
          <circle class="ct" r="4.5"/>
        </g>
      </svg>`;
    // Outside: weather icon and temperature at each tick.
    r.querySelector('.wx').innerHTML = ticks
      .map((k) => {
        const tv = valueAt(data.outside, k.t);
        const c = valueAt(data.weather, k.t);
        const ic = c && wxIcon(c, k.dt);
        if (!ic && !Number.isFinite(tv)) return '';
        return `<div class="wxi" style="left:${k.x.toFixed(1)}px">${ic ? `<ha-icon icon="${ic}"></ha-icon>` : ''}${
          Number.isFinite(tv) ? `<span>${Math.round(tv)}°</span>` : ''
        }</div>`;
      })
      .join('');
    r.querySelector('.wx').style.display = data.outside.length || data.weather.length ? '' : 'none';
    this._geo = { W, X, yT, yH };
    this._wirePlot(plot.querySelector('svg'));
    this._readout();
  }

  _wirePlot(svg) {
    const at = (e) => {
      const rc = svg.getBoundingClientRect();
      const f = clamp((e.clientX - rc.left) / rc.width, 0, 1);
      this._hover = this._data.start + f * (this._data.end - this._data.start);
      this._cursor();
    };
    const off = () => {
      this._hover = null;
      this._cursor();
    };
    svg.addEventListener('pointerdown', (e) => {
      this._down = true;
      at(e);
    });
    svg.addEventListener('pointermove', (e) => (e.pointerType === 'mouse' || this._down) && at(e));
    svg.addEventListener('pointerup', (e) => {
      this._down = false;
      if (e.pointerType !== 'mouse') off();
    });
    svg.addEventListener('pointercancel', () => {
      this._down = false;
      off();
    });
    svg.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && off());
    this._cursor();
  }

  _nearest(pts, t) {
    if (!pts || !pts.length) return null;
    const i = Math.round(((t - pts[0][0]) / (pts[pts.length - 1][0] - pts[0][0] || 1)) * (pts.length - 1));
    const p = pts[clamp(i, 0, pts.length - 1)];
    return p ? p[1] : null;
  }

  _cursor() {
    const r = this.shadowRoot;
    const g = r.querySelector('.cursor');
    if (!g || !this._geo) return this._readout();
    const t = this._hover;
    if (t === null) {
      g.style.display = 'none';
      return this._readout();
    }
    const { X, yT, yH } = this._geo;
    const x = X(t);
    g.style.display = '';
    g.querySelector('.cl').setAttribute('x1', x);
    g.querySelector('.cl').setAttribute('x2', x);
    const tv = this._nearest(this._data.temp, t);
    const hv = this._nearest(this._data.hum, t);
    const ct = g.querySelector('.ct');
    ct.style.display = tv === null ? 'none' : '';
    if (tv !== null) ct.setAttribute('cx', x), ct.setAttribute('cy', yT(tv));
    const ch = g.querySelector('.ch');
    if (ch) {
      ch.style.display = hv === null ? 'none' : '';
      if (hv !== null) ch.setAttribute('cx', x), ch.setAttribute('cy', yH(hv));
    }
    this._readout();
  }

  _readout() {
    const r = this.shadowRoot.querySelector('.read');
    const data = this._data;
    if (!data) return;
    const t = this._hover;
    if (t === null) {
      const vals = data.temp.map((p) => p[1]).filter((v) => v !== null);
      const parts = [];
      if (data.heat) {
        const ms = data.segs.reduce((s, x) => s + (x.b - x.a), 0);
        const about = data.segs.some((x) => x.src === 'cloud') ? 'about ' : '';
        parts.push(`<span class="rh">${icon('flame')}Heating <b>${ms ? about + durText(ms) : 'none'}</b></span>`);
      }
      const openMs = (data.open || []).reduce((s, [a, b]) => s + (b - a), 0);
      if (openMs >= 60000) parts.push(`<span class="rw">${icon('window')}Window open <b>${durText(openMs)}</b></span>`);
      if (vals.length) {
        parts.push(`<span>Low <b>${Math.min(...vals).toFixed(1)}°</b></span>`);
        parts.push(`<span>High <b>${Math.max(...vals).toFixed(1)}°</b></span>`);
      }
      r.innerHTML = parts.join('') || '&nbsp;';
      return;
    }
    const tv = this._nearest(data.temp, t);
    const hv = this._nearest(data.hum, t);
    const seg = data.segs.find((s) => s.a <= t && t < s.b);
    let heat = '';
    if (data.heat) {
      heat = seg
        ? `<span class="rh">${icon('flame')}Heating${seg.d !== null ? ` <b>${Math.round(seg.d)}%</b>` : ''}${
            seg.src === 'cloud' ? ' <small>approx. time</small>' : ''
          }</span>`
        : '<span>Not heating</span>';
    }
    r.innerHTML = `<span><b>${clock(new Date(t))}</b></span>
      ${tv !== null ? `<span>${icon('therm')}<b>${tv.toFixed(1)}°</b></span>` : ''}
      ${hv !== null ? `<span class="rhum">${icon('drop')}<b>${Math.round(hv)}%</b></span>` : ''}
      ${heat}
      ${(data.open || []).some(([a, b]) => a <= t && t < b) ? `<span class="rw">${icon('window')}Window open</span>` : ''}`;
  }
}

function openHistory(hass, cfg, title) {
  const src = graphSources(cfg);
  if (!src) return;
  document.createElement('heating-history-dialog').show(hass, src, title);
}

const GRAPH_CSS = `
  :host { position: fixed; inset: 0; z-index: 1000; font-family: var(--ha-font-family-body, var(--mdc-typography-font-family, Roboto, sans-serif)); color: var(--primary-text-color); }
  .scrim { position: absolute; inset: 0; background: rgba(0,0,0,0.45); animation: fade .15s ease-out; }
  .sheet {
    position: absolute; left: 50%; bottom: 0; transform: translateX(-50%);
    width: min(600px, 100%); box-sizing: border-box; max-height: 100%; overflow-y: auto;
    background: var(--ha-card-background, var(--card-background-color, #fff));
    border-radius: 20px 20px 0 0; padding: 14px 16px calc(16px + env(safe-area-inset-bottom, 0px));
    box-shadow: 0 -4px 24px rgba(0,0,0,0.25); animation: rise .2s ease-out;
    display: flex; flex-direction: column; gap: 6px;
  }
  @media (min-width: 640px) {
    .sheet { top: 50%; bottom: auto; transform: translate(-50%, -50%); border-radius: 20px; animation: fade .15s ease-out; }
  }
  @keyframes rise { from { transform: translate(-50%, 40px); opacity: 0; } }
  @keyframes fade { from { opacity: 0; } }
  .top { display: flex; align-items: center; justify-content: space-between; }
  .ttl { font-size: 18px; font-weight: 500; }
  .x, .nav button { width: 40px; height: 40px; border-radius: 20px; border: 0; background: transparent; display: flex; align-items: center; justify-content: center; }
  .x:hover, .nav button:hover:not(:disabled) { background: var(--hc-panel); }
  .x svg, .nav svg { width: 22px; height: 22px; }
  .nav { display: flex; align-items: center; justify-content: space-between; background: var(--hc-panel); border-radius: 12px; }
  .day { font-size: 15px; font-weight: 500; }
  .read { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 16px; min-height: 22px; font-size: 14px; color: var(--secondary-text-color); padding: 4px 0; font-variant-numeric: tabular-nums; }
  .read span { display: inline-flex; align-items: center; gap: 4px; }
  .read b { font-weight: 500; color: var(--primary-text-color); }
  .read svg { width: 15px; height: 15px; }
  .read .rh, .read .rh b { color: var(--hc-heat); }
  .read small { font-size: 11px; font-weight: 400; color: var(--secondary-text-color); }
  .read .rhum, .read .rhum b { color: var(--hc-hum); }
  .read .rw, .read .rw b { color: var(--hc-air); }
  .wband { fill: var(--hc-air); fill-opacity: 0.13; }
  .wbar { fill: var(--hc-air); }
  .legend .lw { height: 10px; width: 12px; border-radius: 2px; background: color-mix(in srgb, var(--hc-air) 35%, transparent); border-top: 3px solid var(--hc-air); box-sizing: border-box; }
  .wx { position: relative; height: 46px; }
  .wxi { position: absolute; top: 0; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; font-size: 13px; color: var(--secondary-text-color); }
  .wxi ha-icon { --mdc-icon-size: 24px; height: 24px; }
  .plot { position: relative; min-height: ${GRAPH_H}px; margin: 0 -16px; }
  .plot svg { display: block; touch-action: pan-y; user-select: none; -webkit-user-select: none; cursor: crosshair; }
  .msg { height: ${GRAPH_H}px; display: flex; align-items: center; justify-content: center; text-align: center; padding: 0 24px; font-size: 14px; }
  .area { fill: color-mix(in srgb, var(--primary-text-color) 6%, transparent); }
  .heat rect { fill: var(--hc-heat); }
  .grid { stroke: color-mix(in srgb, var(--primary-text-color) 40%, transparent); stroke-width: 1; }
  .grid.faint { stroke: color-mix(in srgb, var(--primary-text-color) 18%, transparent); }
  .tline { fill: none; stroke: color-mix(in srgb, var(--primary-text-color) 62%, transparent); stroke-width: 2.5; stroke-linejoin: round; stroke-linecap: round; }
  .hline { fill: none; stroke: var(--hc-hum); stroke-width: 2; stroke-dasharray: 5 4; stroke-linejoin: round; }
  .tl, .hl { paint-order: stroke; stroke: var(--ha-card-background, var(--card-background-color, #fff)); stroke-width: 4px; stroke-linejoin: round; }
  .tl { font-size: 15px; font-weight: 600; fill: var(--primary-text-color); }
  .hl { font-size: 14px; font-weight: 500; fill: var(--hc-hum); }
  .tick { font-size: 12px; fill: var(--secondary-text-color); text-anchor: middle; }
  .cl { stroke: var(--primary-text-color); stroke-width: 1; stroke-dasharray: 3 3; opacity: 0.6; }
  .ct { fill: var(--primary-text-color); stroke: var(--ha-card-background, var(--card-background-color, #fff)); stroke-width: 2; }
  .ch { fill: var(--hc-hum); stroke: var(--ha-card-background, var(--card-background-color, #fff)); stroke-width: 2; }
  .legend { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 14px; font-size: 12px; color: var(--secondary-text-color); padding-top: 4px; }
  .legend span { display: inline-flex; align-items: center; gap: 6px; }
  .legend i { display: inline-block; width: 18px; }
  .legend .lt { border-top: 2.5px solid color-mix(in srgb, var(--primary-text-color) 62%, transparent); }
  .legend .lh { border-top: 2px dashed var(--hc-hum); }
  .legend .lb { height: 10px; width: 12px; border-radius: 2px; background: linear-gradient(90deg, color-mix(in srgb, var(--hc-heat) 25%, transparent), color-mix(in srgb, var(--hc-heat) 70%, transparent)); }
`;

/* ======================================================================
 * Schedule editor card
 * ==================================================================== */

const MODES = [
  ['all', 'Every day'],
  ['week', 'Weekdays + weekend'],
  ['each', 'Each day'],
];
const sameBlocks = (a, b) =>
  JSON.stringify(a.map((x) => [x.s, x.e, x.t])) === JSON.stringify(b.map((x) => [x.s, x.e, x.t]));
const withoutTemp = (data) => {
  const d = { ...(data || {}) };
  delete d.temperature;
  return d;
};
const copyBlocks = (bl) => bl.map((b) => ({ ...b, data: { ...b.data } }));

class HeatingScheduleCard extends HTMLElement {
  static getStubConfig() {
    return { schedule: '' };
  }

  setConfig(config) {
    if (!config || !config.schedule) throw new Error('Set "schedule" to a schedule helper');
    this._cfg = { ...config };
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this._item = null;
    this._tab = null;
    if (this._hass) this._load(false);
  }

  // Home / Away / Holiday tabs, when `schedules` is set.
  _tabs() {
    const s = this._cfg.schedules;
    return s ? MODE_ORDER.filter((m) => m === 'Home' || s[m]) : [];
  }
  _currentMode() {
    return modeOf(this._hass, this._cfg);
  }
  _resetTab() {
    const tabs = this._tabs();
    const m = this._currentMode();
    this._tab = tabs.length ? (tabs.includes(m) ? m : 'Home') : null;
  }
  _sid() {
    return this._tab ? scheduleFor(this._cfg, this._tab) : this._cfg.schedule;
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) this._resetTab();
    const s = hass.states[this._sid()];
    const stamp = s && s.last_updated;
    const mode = this._currentMode();
    if (first) {
      this._stamp = stamp;
      this._modeSeen = mode;
      this._load(false);
      return;
    }
    if (stamp !== this._stamp) {
      this._stamp = stamp;
      if (!this._dirty && !this._drag && this._open == null) return this._load(true);
    }
    if (mode !== this._modeSeen) {
      this._modeSeen = mode;
      if (!this._drag && this._open == null) this._render(); // "in use now" may have moved
    }
  }

  connectedCallback() {
    // each time the editor is opened: show the schedule in use, and pick up changes made elsewhere
    if (this._hass && this._cfg && !this._dirty && !this._saving) {
      this._resetTab();
      this._load(true);
    }
  }

  _switchTab(tab) {
    if (tab === this._tab) return;
    if (this._dirty && !confirm(`Discard your unsaved changes to the ${this._tab} schedule?`)) return;
    this._tab = tab;
    this._note = '';
    this._dirty = false;
    const s = this._hass.states[this._sid()];
    this._stamp = s && s.last_updated;
    this._load(true);
  }

  getCardSize() {
    return 16;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  async _load(force) {
    const sid = this._sid();
    let item = null;
    let err = null;
    try {
      item = await scheduleItem(this._hass, sid, force);
    } catch (e) {
      err =
        e && e.code === 'unauthorized'
          ? 'Only Home Assistant administrators can change heating schedules.'
          : `Couldn't load the schedule: ${(e && e.message) || e}`;
    }
    if (sid !== this._sid()) return; // another tab was picked while loading
    this._item = item;
    this._err = err;
    if (this._item) {
      this._days = toDays(this._item);
      this._dirty = false;
      this._detectMode();
    }
    this._render();
  }

  _detectMode() {
    const d = this._days;
    const today = dayIdx(new Date());
    if (d.every((x) => sameBlocks(x, d[0]))) {
      this._mode = 'all';
      this._sel = 'all';
    } else if ([1, 2, 3, 4].every((i) => sameBlocks(d[i], d[0]))) {
      this._mode = 'week';
      this._sel = today < 5 ? 'wd' : today === 5 ? 'sat' : 'sun';
    } else {
      this._mode = 'each';
      this._sel = today;
    }
  }

  _group() {
    if (this._mode === 'all') return [0, 1, 2, 3, 4, 5, 6];
    if (this._mode === 'week') return this._sel === 'wd' ? [0, 1, 2, 3, 4] : this._sel === 'sat' ? [5] : [6];
    return [this._sel];
  }

  _groupLabel() {
    if (this._mode === 'all') return 'Every day';
    if (this._mode === 'week') return this._sel === 'wd' ? 'Mon – Fri' : this._sel === 'sat' ? 'Saturday' : 'Sunday';
    return LONG[this._sel];
  }

  _blocks() {
    return this._days[this._group()[0]];
  }

  _commitGroup(blocks) {
    blocks.sort((a, b) => a.s - b.s);
    for (const d of this._group()) this._days[d] = copyBlocks(blocks);
    this._dirty = true;
    if (this._note === 'Saved.') this._note = '';
  }

  _setMode(mode) {
    if (mode === this._mode) return;
    const shown = copyBlocks(this._blocks());
    const shownLabel = this._groupLabel();
    const today = dayIdx(new Date());
    this._note = '';
    if (mode === 'all') {
      if (!this._days.every((x) => sameBlocks(x, this._days[0]))) {
        for (let i = 0; i < 7; i++) this._days[i] = copyBlocks(shown);
        this._dirty = true;
        this._note = `Every day now uses the ${shownLabel} times. Press Save to keep this.`;
      }
      this._sel = 'all';
    } else if (mode === 'week') {
      if (![1, 2, 3, 4].every((i) => sameBlocks(this._days[i], this._days[0]))) {
        const src = this._mode === 'each' && this._sel < 5 ? this._sel : 0;
        const bl = copyBlocks(this._days[src]);
        for (let i = 0; i < 5; i++) this._days[i] = copyBlocks(bl);
        this._dirty = true;
        this._note = `Mon – Fri now use the ${LONG[src]} times. Press Save to keep this.`;
      }
      this._sel = today < 5 ? 'wd' : today === 5 ? 'sat' : 'sun';
    } else {
      this._sel = today;
    }
    this._mode = mode;
    this._render();
  }

  _render() {
    if (!this.shadowRoot) return;
    const title = esc(this._cfg.name || (this._item ? this._item.name : 'Heating schedule'));
    if (!this._item) {
      this.shadowRoot.innerHTML = `<style>${BASE_CSS}${SCHED_CSS}</style>
        <ha-card><div class="top"><div class="title">${title}</div></div>
        <div class="muted">${esc(this._err || 'Loading…')}</div></ha-card>`;
      return;
    }
    const segs = MODES.map(
      ([k, l]) => `<button class="sg ${this._mode === k ? 'on' : ''}" data-mode="${k}" aria-pressed="${this._mode === k}">${l}</button>`
    ).join('');
    let chips = '';
    if (this._mode === 'week') {
      chips = [
        ['wd', 'Mon – Fri'],
        ['sat', 'Sat'],
        ['sun', 'Sun'],
      ]
        .map(([k, l]) => `<button class="chip ${this._sel === k ? 'on' : ''}" data-sel="${k}">${l}</button>`)
        .join('');
    } else if (this._mode === 'each') {
      chips = SHORT.map(
        (l, i) => `<button class="chip ${this._sel === i ? 'on' : ''}" data-sel="${i}">${l}</button>`
      ).join('');
    }
    const hours = [0, 3, 6, 9, 12, 15, 18, 21, 24]
      .map((h) => `<span style="top:${((h / 24) * 100).toFixed(3)}%">${pad(h)}</span>`)
      .join('');
    let modeHtml = '';
    if (this._tab) {
      const cur = this._currentMode();
      const tabs = this._tabs()
        .map(
          (m) =>
            `<button class="mt ${m === this._tab ? 'on' : ''}" data-tab="${m}" aria-pressed="${m === this._tab}" style="--mc:${modeColor(m)}">${m}${m === cur ? '<span class="dot"></span>' : ''}</button>`
        )
        .join('');
      const inUse = this._tab === cur;
      modeHtml = `
        <div class="mtabs">${tabs}</div>
        <div class="mbanner" style="--mc:${modeColor(this._tab)}">Editing the <b>${this._tab} schedule</b> · ${
          inUse ? 'in use now' : `used when the heating is set to ${this._tab}`
        }</div>`;
    }
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${SCHED_CSS}</style>
      <ha-card>
        <div class="top">
          <div class="title">${title}</div>
          <button class="save" ${this._dirty ? '' : 'disabled'}>${this._saving ? 'Saving…' : 'Save'}</button>
        </div>
        ${modeHtml}
        <div class="segs">${segs}</div>
        ${chips ? `<div class="chips ${this._mode === 'each' ? 'days' : ''}">${chips}</div>` : ''}
        ${this._note ? `<div class="note">${esc(this._note)}</div>` : ''}
        ${this._err ? `<div class="err">${esc(this._err)}</div>` : ''}
        <div class="tlwrap">
          <div class="hours">${hours}</div>
          <div class="tl"></div>
        </div>
        <button class="add">${icon('plus')}${this._cfg.on_off ? 'Add period' : 'Add heating period'}</button>
        <div class="hint">Drag the white handles to change times (15-minute steps) · tap a period to ${this._cfg.on_off ? 'delete it' : 'set its temperature'}</div>
        ${this._dirty ? `<div class="dirty"><span>Unsaved changes</span><button class="undo">Undo</button><button class="save2">Save</button></div>` : ''}
        <dialog class="sheet"></dialog>
      </ha-card>`;
    this._buildTl();
    this._wire();
  }

  _wire() {
    const r = this.shadowRoot;
    r.querySelectorAll('.sg').forEach((b) => b.addEventListener('click', () => this._setMode(b.dataset.mode)));
    r.querySelectorAll('.mt').forEach((b) => b.addEventListener('click', () => this._switchTab(b.dataset.tab)));
    r.querySelectorAll('.chip').forEach((b) =>
      b.addEventListener('click', () => {
        this._sel = this._mode === 'each' ? Number(b.dataset.sel) : b.dataset.sel;
        this._note = '';
        this._render();
      })
    );
    r.querySelector('.add').addEventListener('click', () => this._add());
    r.querySelectorAll('.save, .save2').forEach((b) => b.addEventListener('click', () => this._save()));
    const undo = r.querySelector('.undo');
    if (undo)
      undo.addEventListener('click', () => {
        this._note = '';
        this._load(false);
      });
    const dlg = r.querySelector('.sheet');
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
    dlg.addEventListener('close', () => {
      this._open = null;
      this._buildTl();
    });
  }

  /* timeline */
  _bounds(blocks) {
    const out = [];
    blocks.forEach((b, i) => {
      const last = out[out.length - 1];
      if (i > 0 && last && last.left === i - 1 && blocks[i - 1].e === b.s) last.right = i;
      else out.push({ left: null, right: i });
      out.push({ left: i, right: null });
    });
    return out;
  }

  _bPos(bd, blocks) {
    return bd.right !== null ? blocks[bd.right].s : blocks[bd.left].e;
  }

  _buildTl() {
    const tl = this.shadowRoot.querySelector('.tl');
    if (!tl) return;
    const blocks = this._blocks();
    this._bd = this._bounds(blocks);
    const pc = (m) => ((m / 1440) * 100).toFixed(3);
    let html = '';
    for (let h = 3; h < 24; h += 3) html += `<div class="grid" style="top:${pc(h * 60)}%"></div>`;
    // off labels in gaps of an hour or more
    let prev = 0;
    [...blocks, { s: 1440, e: 1440 }].forEach((b) => {
      if (b.s - prev >= 60) html += `<div class="off" style="top:${pc((prev + b.s) / 2)}%">Off</div>`;
      prev = Math.max(prev, b.e);
    });
    if (this._group().includes(dayIdx(new Date()))) {
      const n = new Date();
      html += `<div class="now" style="top:${pc(n.getHours() * 60 + n.getMinutes())}%"></div>`;
    }
    blocks.forEach((b, i) => {
      html += `<button class="blk ${this._open === i ? 'sel' : ''}" data-i="${i}"><span class="bt"></span><span class="tt">${this._cfg.on_off ? '' : deg(b.t)}</span></button>`;
    });
    this._bd.forEach((bd, j) => {
      html += `<div class="hdl" data-j="${j}" role="slider" aria-label="Drag to change time"></div>`;
    });
    html += `<div class="bubble" hidden></div>`;
    tl.innerHTML = html;
    this._layout();
    tl.querySelectorAll('.blk').forEach((el) => el.addEventListener('click', () => this._openSheet(Number(el.dataset.i))));
    tl.querySelectorAll('.hdl').forEach((el) => {
      el.addEventListener('pointerdown', (e) => this._hDown(e, el));
      el.addEventListener('pointermove', (e) => this._hMove(e));
      el.addEventListener('pointerup', (e) => this._hUp(e));
      el.addEventListener('pointercancel', (e) => this._hUp(e));
    });
  }

  _layout() {
    const tl = this.shadowRoot.querySelector('.tl');
    const blocks = this._blocks();
    const pc = (m) => ((m / 1440) * 100).toFixed(3);
    const H = tl.getBoundingClientRect().height || 720;
    tl.querySelectorAll('.blk').forEach((el) => {
      const b = blocks[Number(el.dataset.i)];
      el.style.top = `${pc(b.s)}%`;
      el.style.height = `${pc(b.e - b.s)}%`;
      el.classList.toggle('compact', ((b.e - b.s) / 1440) * H < 24);
      el.querySelector('.bt').textContent = `${hhmm(b.s)} – ${hhmm(b.e)}`;
    });
    tl.querySelectorAll('.hdl').forEach((el) => {
      el.style.top = `${pc(this._bPos(this._bd[Number(el.dataset.j)], blocks))}%`;
    });
  }

  _minuteAt(e) {
    const r = this.shadowRoot.querySelector('.tl').getBoundingClientRect();
    return Math.round((((e.clientY - r.top) / r.height) * 1440) / SNAP) * SNAP;
  }

  _hDown(e, el) {
    e.preventDefault();
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const j = Number(el.dataset.j);
    const blocks = this._blocks();
    const bd = this._bd[j];
    const lo = bd.left !== null ? blocks[bd.left].s + SNAP : bd.right > 0 ? blocks[bd.right - 1].e : 0;
    const hi =
      bd.right !== null ? blocks[bd.right].e - SNAP : bd.left < blocks.length - 1 ? blocks[bd.left + 1].s : 1440;
    this._drag = { j, bd, lo, hi, y0: e.clientY, moved: false, start: this._bPos(bd, blocks) };
    el.classList.add('active');
  }

  _hMove(e) {
    const d = this._drag;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientY - d.y0) < 4) return;
    d.moved = true;
    const m = clamp(this._minuteAt(e), d.lo, d.hi);
    const blocks = this._blocks();
    if (d.bd.left !== null) blocks[d.bd.left].e = m;
    if (d.bd.right !== null) blocks[d.bd.right].s = m;
    this._layout();
    const bub = this.shadowRoot.querySelector('.bubble');
    bub.hidden = false;
    bub.textContent = hhmm(m);
    bub.style.top = `${((m / 1440) * 100).toFixed(3)}%`;
  }

  _hUp() {
    const d = this._drag;
    if (!d) return;
    this._drag = null;
    if (!d.moved) {
      this._openSheet(d.bd.right !== null ? d.bd.right : d.bd.left);
      return;
    }
    const blocks = this._blocks();
    if (this._bPos(d.bd, blocks) !== d.start) {
      this._commitGroup(blocks);
      this._render();
    } else this._buildTl();
  }

  /* add / sheet */
  _add() {
    const blocks = this._blocks();
    let best = null;
    let prev = 0;
    [...blocks, { s: 1440, e: 1440 }].forEach((b) => {
      const gap = b.s - prev;
      if (!best || gap > best.len) best = { from: prev, len: gap };
      prev = Math.max(prev, b.e);
    });
    if (!best || best.len < 30) {
      this._note = 'There is no free time left for another period.';
      this._render();
      return;
    }
    const len = Math.min(120, best.len);
    const s = Math.floor((best.from + (best.len - len) / 2) / SNAP) * SNAP;
    const t = blocks.length ? blocks[blocks.length - 1].t : 20;
    const nb = { s: Math.max(s, best.from), e: Math.max(s, best.from) + len, t, data: {} };
    blocks.push(nb);
    this._commitGroup(blocks);
    this._note = '';
    this._render();
    this._openSheet(this._blocks().findIndex((b) => b.s === nb.s));
  }

  _openSheet(i) {
    const blocks = this._blocks();
    const b = blocks[i];
    if (!b) return;
    this._open = i;
    this._buildTl();
    const dlg = this.shadowRoot.querySelector('.sheet');
    const paint = () => {
      dlg.innerHTML = `
        <div class="grab"></div>
        <div class="sh-head"><h2>${hhmm(b.s)} – ${hhmm(b.e)}</h2><span class="muted">${esc(this._groupLabel())}</span></div>
        ${this._cfg.on_off ? '' : `<div class="tbox">
          <button class="tb" data-d="-0.5" aria-label="Half a degree cooler" ${b.t <= T_MIN ? 'disabled' : ''}>−</button>
          <div class="tv"><span class="muted">Temperature</span><span class="tnum">${b.t.toFixed(1)}°</span></div>
          <button class="tb" data-d="0.5" aria-label="Half a degree warmer" ${b.t >= T_MAX ? 'disabled' : ''}>+</button>
        </div>`}
        <div class="muted sh-note">To change the times, drag the white handles on the timeline.</div>
        <div class="sh-btns"><button class="del">Delete</button><button class="done">Done</button></div>`;
      dlg.querySelectorAll('.tb').forEach((x) =>
        x.addEventListener('click', () => {
          b.t = clamp(Math.round((b.t + Number(x.dataset.d)) * 2) / 2, T_MIN, T_MAX);
          this._commitGroup(blocks);
          this._markDirty();
          paint();
        })
      );
      dlg.querySelector('.del').addEventListener('click', () => {
        blocks.splice(i, 1);
        this._commitGroup(blocks);
        this._open = null;
        dlg.close();
        this._render();
      });
      dlg.querySelector('.done').addEventListener('click', () => {
        dlg.close();
        this._render();
      });
    };
    paint();
    if (!dlg.open) dlg.showModal();
  }

  _markDirty() {
    const r = this.shadowRoot;
    r.querySelector('.save').disabled = false;
    this._layout();
    const el = r.querySelector(`.blk[data-i="${this._open}"] .tt`);
    if (el) el.textContent = deg(this._blocks()[this._open].t);
  }

  /* save */
  async _save() {
    if (!this._dirty || this._saving) return;
    this._saving = true;
    this._err = null;
    this._render();
    const item = this._item;
    const msg = { type: 'schedule/update', schedule_id: item.id, name: item.name };
    if (item.icon) msg.icon = item.icon;
    DAYS.forEach((d, i) => {
      const merged = [];
      for (const b of [...this._days[i]].sort((x, y) => x.s - y.s)) {
        const last = merged[merged.length - 1];
        if (last && last.e === b.s && last.t === b.t) last.e = b.e;
        else merged.push({ ...b });
      }
      msg[d] = merged.map((b) => ({
        from: `${hhmm(b.s)}:00`,
        to: b.e >= 1440 ? '24:00:00' : `${hhmm(b.e)}:00`,
        data: this._cfg.on_off ? withoutTemp(b.data) : { ...(b.data || {}), temperature: b.t },
      }));
    });
    try {
      await this._hass.callWS(msg);
      this._saving = false;
      this._note = 'Saved.';
      const keep = { mode: this._mode, sel: this._sel };
      this._item = await scheduleItem(this._hass, this._sid(), true);
      this._days = toDays(this._item);
      this._dirty = false;
      this._detectMode();
      if (keep.mode === 'each' || (keep.mode === 'week' && this._mode !== 'all')) {
        this._mode = keep.mode;
        this._sel = keep.sel;
      }
    } catch (e) {
      this._saving = false;
      this._err = `Couldn't save: ${(e && e.message) || e}`;
    }
    this._render();
  }
}

const SCHED_CSS = `
  .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .title { font-size: 18px; font-weight: 500; }
  .save, .save2 { height: 36px; padding: 0 18px; border-radius: 18px; border: 0; background: var(--hc-heat); color: var(--hc-on-heat); font-weight: 500; font-size: 14px; }
  .mtabs { display: flex; gap: 6px; }
  .mt { flex: 1; height: 38px; border-radius: 19px; border: 1px solid var(--hc-line); background: transparent; font-size: 14px; color: var(--secondary-text-color); display: flex; align-items: center; justify-content: center; gap: 6px; }
  .mt.on { border-color: var(--mc); color: var(--mc); background: color-mix(in srgb, var(--mc) 14%, transparent); font-weight: 500; }
  .mt .dot { width: 7px; height: 7px; border-radius: 4px; background: var(--mc); }
  .mbanner { font-size: 13px; border-radius: 0 10px 10px 0; padding: 8px 12px; background: color-mix(in srgb, var(--mc) 14%, transparent); border-left: 3px solid var(--mc); }
  .mbanner b { color: var(--mc); font-weight: 500; }
  .segs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); background: var(--hc-panel); border-radius: 12px; padding: 4px; gap: 4px; }
  .sg { height: 36px; border: 0; border-radius: 9px; background: transparent; font-size: 13px; color: var(--secondary-text-color); }
  .sg.on { background: var(--ha-card-background, var(--card-background-color)); color: var(--primary-text-color); font-weight: 500; box-shadow: 0 1px 3px rgba(0,0,0,.25); }
  .chips { display: flex; gap: 6px; flex-wrap: wrap; }
  .chip { height: 34px; padding: 0 12px; border-radius: 17px; border: 1px solid var(--hc-line); background: transparent; font-size: 13px; color: var(--secondary-text-color); }
  .chips.days { flex-wrap: nowrap; gap: 4px; }
  .chips.days .chip { flex: 1; min-width: 0; padding: 0; }
  .chip.on { background: var(--hc-heat); border-color: transparent; color: var(--hc-on-heat); font-weight: 500; }
  .note { font-size: 13px; color: var(--secondary-text-color); background: var(--hc-panel); border-radius: 10px; padding: 8px 12px; }
  .err { font-size: 13px; color: var(--error-color, #db4437); }
  .tlwrap { display: flex; padding-top: 8px; }
  .hours { position: relative; width: 34px; flex: none; font-size: 11px; color: var(--secondary-text-color); }
  .hours span { position: absolute; right: 8px; transform: translateY(-50%); }
  .tl { position: relative; flex: 1; height: 720px; background: var(--hc-panel); border-radius: 12px; user-select: none; -webkit-user-select: none; }
  .grid { position: absolute; left: 0; right: 0; height: 1px; background: var(--hc-line); }
  .off { position: absolute; left: 0; right: 0; transform: translateY(-50%); text-align: center; font-size: 13px; color: var(--secondary-text-color); pointer-events: none; }
  .now { position: absolute; left: -4px; right: 0; height: 2px; margin-top: -1px; background: var(--hc-now); z-index: 1; pointer-events: none; }
  .now::before { content: ''; position: absolute; left: -2px; top: -4px; width: 10px; height: 10px; border-radius: 5px; background: var(--hc-now); }
  .blk { position: absolute; left: 8px; right: 8px; border: 0; border-radius: 8px; background: var(--hc-heat); color: var(--hc-on-heat); font-size: 13px; font-weight: 500; display: flex; align-items: center; justify-content: space-between; padding: 0 12px; box-sizing: border-box; overflow: visible; z-index: 2; }
  .blk .tt { font-size: 15px; }
  .blk.compact { font-size: 11px; }
  .blk.compact .tt { font-size: 12px; }
  .blk.sel { outline: 2px solid #fff; outline-offset: -2px; box-shadow: 0 4px 16px rgba(0,0,0,.45); }
  .hdl { position: absolute; left: 50%; width: 72px; height: 32px; margin: -16px 0 0 -36px; z-index: 3; touch-action: none; cursor: ns-resize; display: flex; align-items: center; justify-content: center; }
  .hdl::after { content: ''; width: 34px; height: 8px; border-radius: 4px; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.5); }
  .hdl.active::after { width: 42px; height: 10px; }
  .bubble { position: absolute; right: 10px; margin-top: -40px; background: #fff; color: #1c1d20; font-size: 13px; font-weight: 500; border-radius: 8px; padding: 5px 9px; box-shadow: 0 2px 8px rgba(0,0,0,.5); z-index: 4; pointer-events: none; }
  .add { height: 48px; border-radius: 12px; border: 1px dashed var(--hc-line); background: transparent; font-weight: 500; font-size: 14px; display: flex; align-items: center; justify-content: center; gap: 6px; margin-top: 4px; }
  .add svg { width: 18px; height: 18px; }
  .hint { font-size: 12px; color: var(--secondary-text-color); text-align: center; }
  .dirty { position: sticky; bottom: 8px; display: flex; align-items: center; gap: 8px; background: var(--ha-card-background, var(--card-background-color)); border: 1px solid var(--hc-heat); border-radius: 14px; padding: 8px 8px 8px 14px; box-shadow: 0 4px 16px rgba(0,0,0,.35); z-index: 5; }
  .dirty span { flex: 1; font-size: 14px; }
  .undo { height: 36px; padding: 0 14px; border-radius: 18px; border: 1px solid var(--hc-line); background: transparent; font-size: 14px; }
  dialog.sheet { margin: auto auto 0; width: 100%; max-width: 480px; box-sizing: border-box; border: 0; border-radius: 20px 20px 0 0; padding: 10px 20px 24px; background: var(--ha-card-background, var(--card-background-color, #1c1d20)); color: var(--primary-text-color); font-family: inherit; }
  dialog.sheet[open] { display: flex; flex-direction: column; gap: 18px; }
  dialog.sheet::backdrop { background: rgba(0,0,0,.55); }
  .grab { width: 40px; height: 5px; border-radius: 3px; background: var(--hc-line); align-self: center; }
  .sh-head { display: flex; align-items: baseline; justify-content: space-between; }
  .sh-head h2 { margin: 0; font-size: 20px; font-weight: 500; }
  .sh-head span { font-size: 13px; }
  .tbox { background: var(--hc-panel); border-radius: 14px; padding: 14px 16px; display: flex; align-items: center; justify-content: space-between; }
  .tb { width: 56px; height: 56px; border-radius: 28px; border: 0; background: var(--hc-track); font-size: 26px; font-weight: 500; }
  .tv { display: flex; flex-direction: column; align-items: center; }
  .tv .muted { font-size: 13px; }
  .tnum { font-size: 44px; line-height: 1.1; color: var(--hc-heat); }
  .sh-note { font-size: 13px; text-align: center; }
  .sh-btns { display: flex; gap: 10px; }
  .del { flex: 1; height: 48px; border-radius: 12px; border: 1px solid color-mix(in srgb, var(--error-color, #db4437) 50%, transparent); background: transparent; color: var(--error-color, #db4437); font-weight: 500; font-size: 15px; }
  .done { flex: 2; height: 48px; border-radius: 12px; border: 0; background: var(--hc-heat); color: var(--hc-on-heat); font-weight: 500; font-size: 15px; }
`;

/* ======================================================================
 * Hot water card (on/off schedule with a temporary override)
 * ==================================================================== */

class HeatingHotWaterCard extends HTMLElement {
  static getStubConfig() {
    return { entity: '', schedule: '', override_timer: '' };
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error('Set "entity" to the hot water on/off entity');
    this._cfg = { adjust_script: 'script.heating_override_adjust', boost_minutes: 60, ...config };
    this._room =
      config.room ||
      String(config.override_timer || '')
        .replace(/^timer\./, '')
        .replace(/_heating_override$/, '');
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    if (this._hass) this._render();
  }

  set hass(hass) {
    const old = this._hass;
    this._hass = hass;
    const c = this._cfg;
    const sid = activeSchedule(hass, c);
    const sidChanged = sid !== this._schedId;
    this._schedId = sid;
    const ids = [c.entity, sid, c.override_timer, c.mode_entity];
    if (old && !sidChanged && !ids.some((id) => id && old.states[id] !== hass.states[id])) return;
    const sch = sid && hass.states[sid];
    const stamp = sch && sch.last_updated;
    if (sid && (sidChanged || stamp !== this._schedStamp || !this._days)) {
      this._schedStamp = stamp;
      if (sidChanged) this._days = null;
      this._loadSchedule(!!old);
    }
    this._render();
  }

  connectedCallback() {
    this._lastTick = Date.now();
    this._tick = setInterval(() => {
      if (!this._hass) return;
      if (this._overrideActive() || Date.now() - this._lastTick > 60000) {
        this._lastTick = Date.now();
        this._render();
      }
    }, 15000);
    this._onList = () => this._schedId && this._hass && this._loadSchedule(false);
    store.listeners.add(this._onList);
  }

  disconnectedCallback() {
    clearInterval(this._tick);
    store.listeners.delete(this._onList);
  }

  getCardSize() {
    return this._cfg && this._cfg.compact ? 3 : 5;
  }

  getGridOptions() {
    return this._cfg && this._cfg.compact ? { columns: 6, min_columns: 4 } : { columns: 12, min_columns: 6 };
  }

  async _loadSchedule(force) {
    const sid = this._schedId;
    let days = null;
    try {
      days = toDays(await scheduleItem(this._hass, sid, force));
    } catch (e) {
      days = null; // non-admin users: fall back to the entity's attributes
    }
    if (sid !== this._schedId) return; // the mode changed while loading
    this._days = days;
    this._render();
  }

  _boostMs() {
    return (Number(this._cfg.boost_minutes) || 60) * 60000;
  }
  _timerObj() {
    return this._cfg.override_timer && this._hass.states[this._cfg.override_timer];
  }
  _timerActive() {
    const t = this._timerObj();
    return !!t && t.state === 'active';
  }
  _overrideActive() {
    // Just ended from the compact tile: treat it as over while HA catches up.
    if (this._ending && Date.now() - this._ending < 10000) return false;
    this._ending = null;
    if (this._timerActive()) {
      this._optOvr = null;
      return true;
    }
    if (this._optOvr && Date.now() - this._optOvr.at > 15000) this._optOvr = null;
    return !!this._optOvr;
  }
  _overrideEnd() {
    if (this._timerActive()) return new Date(this._timerObj().attributes.finishes_at);
    return new Date(this._optOvr ? this._optOvr.until : Date.now() + this._boostMs());
  }
  _overrideDurMs() {
    if (!this._timerActive()) return this._boostMs();
    const dur = String(this._timerObj().attributes.duration || '1:00:00').split(':').map(Number);
    return ((dur[0] || 0) * 3600 + (dur[1] || 0) * 60 + (dur[2] || 0)) * 1000 || this._boostMs();
  }

  _schedNow() {
    const now = new Date();
    if (this._days) return { cur: stateAt(this._days, now), next: nextChange(this._days, now) };
    const s = this._schedId && this._hass.states[this._schedId];
    if (!s) return null;
    const ne = s.attributes.next_event ? new Date(s.attributes.next_event) : null;
    return { cur: { on: s.state === 'on' }, next: ne ? { at: ne, state: { on: s.state !== 'on' } } : null };
  }

  _statusLine(sn) {
    if (!sn) return '';
    const now = new Date();
    const mode = modeOf(this._hass, this._cfg);
    const w = schedWord(mode);
    if (sn.cur.on) return sn.next ? `${w}: <b>on until ${when(sn.next.at, now)}</b>` : `${w}: <b>on</b>`;
    if (sn.next) return `${w}: off until <b>${when(sn.next.at, now)}</b>`;
    return mode ? `${w}: <b>off</b>` : 'No hot water scheduled';
  }

  _durText() {
    const m = Math.round(this._boostMs() / 60000);
    return m % 60 === 0 ? `${m / 60} h` : `${m} min`;
  }

  _render() {
    if (!this._hass || !this._cfg || !this.shadowRoot) return;
    const s = this._hass.states[this._cfg.entity];
    const name = esc(this._cfg.name || (s && s.attributes.friendly_name) || 'Hot water');
    // If the on/off entity is unavailable (e.g. the boiler controller's cloud is down),
    // the schedule is still known, so keep showing it. Boost / Turn off only start
    // the override timer, so they still work; the automation catches up later.
    const offline = !s || s.state === 'unavailable' || s.state === 'unknown';
    const on = !offline && ['on', 'heat'].includes(s.state);
    const ovr = this._overrideActive();
    const sn = this._schedNow();
    if (this._cfg.compact) return this._renderMini(name, offline, on, ovr, sn);

    let chip;
    if (ovr) chip = `<div class="chip amber">${icon('hand')}Manual</div>`;
    else if (offline) chip = `<div class="chip muted">${esc(this._cfg.offline_label || 'Offline')}</div>`;
    else if (on) chip = `<div class="chip heat">${icon('flame')}Heating</div>`;
    else chip = `<div class="chip muted">Off</div>`;

    let lower;
    if (ovr) {
      const fin = this._overrideEnd();
      const rem = Math.max(0, fin - Date.now());
      const mins = Math.ceil(rem / 60000);
      const left = `${Math.floor(mins / 60)}:${pad(mins % 60)}`;
      const back = this._days ? (stateAt(this._days, fin).on ? ' (on)' : ' (off)') : '';
      lower = `
        <div class="ovr">
          <div class="ovr-row"><div class="ovr-lbl">${icon('timer')}Back to schedule in</div><div class="ovr-left">${left}</div></div>
          <div class="bar"><div style="width:${clamp((rem / this._overrideDurMs()) * 100, 0, 100).toFixed(1)}%"></div></div>
          <div class="ovr-txt">At ${clock(fin)} the hot water returns to its ${esc(schedWord(modeOf(this._hass, this._cfg)).replace('On schedule', 'schedule'))}${back}.</div>
          <div class="ovr-btns">
            <button class="ob" data-act="minus30">−30 min</button>
            <button class="ob" data-act="plus30">+30 min</button>
            <button class="ob main" data-act="end">Back to schedule</button>
          </div>
        </div>`;
    } else {
      const schedOn = sn && sn.cur.on;
      lower = `
        <div class="status">${this._statusLine(sn)}</div>
        <button class="act">${schedOn ? `Turn off for ${this._durText()}` : `Boost for ${this._durText()}`}</button>`;
    }

    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${THERMO_CSS}${HW_CSS}</style>
      <ha-card class="${ovr ? 'override' : ''}">
        <div class="head"><div class="name">${name}</div>${chip}</div>
        <div class="hero ${on ? 'on' : 'off'}">
          <div class="hw-ic">${icon(on ? 'flame' : 'drop')}</div>
          <div class="hw-state">${offline ? 'Unknown' : on ? 'On' : 'Off'}</div>
          ${ovr && sn ? `<div class="sub">Schedule: ${sn.cur.on ? 'on' : 'off'}</div>` : ''}
        </div>
        ${lower}
        ${stripHtml(this._days, ovr ? this._overrideEnd() : null, this._cfg.schedule_path, false, modeOf(this._hass, this._cfg))}
      </ha-card>`;
    this._wire();
  }

  // Compact tile: icon, one button and a short status line. The button boosts
  // (or turns off, during a period) for boost_minutes, or ends a running override.
  _renderMini(name, offline, on, ovr, sn) {
    const now = new Date();
    const link = this._cfg.schedule_path;
    const schedOn = !!(sn && sn.cur.on);
    let stat;
    let btn;
    if (ovr) {
      const fin = this._overrideEnd();
      stat = `${schedOn ? 'Off' : 'Boost'} until ${when(fin, now)}${MINI_CHIP}`;
      btn = schedOn ? 'Turn on' : 'Turn off';
    } else {
      const nx = sn && sn.next ? when(sn.next.at, now) : null;
      if (offline) stat = `Unknown · ${esc(this._cfg.offline_label || 'Offline')}`;
      else if (on) stat = nx && schedOn ? `On until ${nx}` : 'On';
      else stat = nx && !schedOn ? `Off · on at ${nx}` : 'Off';
      btn = schedOn ? `Turn off ${this._durText()}` : `Boost ${this._durText()}`;
    }
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${MINI_CSS}</style>
      <ha-card class="mini ${ovr ? 'override' : ''} ${link ? 'link' : ''}" ${link ? 'role="button" tabindex="0"' : ''} aria-label="${name}">
        <div class="mspace">
          <div class="mhw ${on ? 'on' : ''}">${icon(on ? 'flame' : 'drop')}</div>
          <button class="mact">${btn}</button>
        </div>
        <div class="mname">${name}</div>
        <div class="mstat">${stat}</div>
      </ha-card>`;
    const root = this.shadowRoot;
    const card = root.querySelector('ha-card');
    if (link) {
      card.addEventListener('click', () => navigate(link));
      card.addEventListener('keydown', (e) => e.target === card && e.key === 'Enter' && navigate(link));
    }
    const end = () => {
      this._optOvr = null;
      this._ending = Date.now();
      this._render();
      this._overrideAct('end');
    };
    root.querySelector('.mact').addEventListener('click', (e) => {
      e.stopPropagation();
      if (this._overrideActive()) end();
      else this._start();
    });
    wireMiniChip(root, end);
  }

  _wire() {
    const root = this.shadowRoot;
    const act = root.querySelector('.act');
    if (act) act.addEventListener('click', () => this._start());
    root.querySelectorAll('.ob').forEach((b) => b.addEventListener('click', () => this._overrideAct(b.dataset.act)));
    const strip = root.querySelector('.strip.link');
    if (strip) {
      strip.addEventListener('click', () => navigate(this._cfg.schedule_path));
      strip.addEventListener('keydown', (e) => e.key === 'Enter' && navigate(this._cfg.schedule_path));
    }
  }

  // Boost (or turn off, during a scheduled period) for boost_minutes. The card only
  // starts the override timer; an automation switches the hot water to match.
  _start() {
    const ms = this._boostMs();
    this._ending = null;
    this._optOvr = { at: Date.now(), until: Date.now() + ms };
    this._render();
    const secs = Math.round(ms / 1000);
    const duration = `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
    this._hass.callService('timer', 'start', { entity_id: this._cfg.override_timer, duration }).catch((err) => {
      this._optOvr = null;
      this._render();
      alert(`Couldn't change the hot water: ${err.message || err}`);
    });
  }

  _overrideAct(act) {
    const timer = this._cfg.override_timer;
    if (act === 'end') {
      this._hass.callService('timer', 'finish', { entity_id: timer });
      return;
    }
    const [domain, service] = this._cfg.adjust_script.split('.');
    this._hass.callService(domain, service, { room: this._room, minutes: act === 'plus30' ? 30 : -30 });
  }
}

const HW_CSS = `
  .hero { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 8px 0 4px; }
  .hw-ic { width: 64px; height: 64px; border-radius: 32px; display: flex; align-items: center; justify-content: center; background: var(--hc-panel); color: var(--secondary-text-color); }
  .hero.on .hw-ic { background: color-mix(in srgb, var(--hc-heat) 20%, transparent); color: var(--hc-heat); }
  .hw-ic svg { width: 32px; height: 32px; }
  .hw-state { font-size: 40px; line-height: 1.1; }
  .hero.off .hw-state { color: var(--secondary-text-color); }
  .act { height: 44px; border-radius: 10px; border: 0; background: var(--hc-panel); font-weight: 500; font-size: 14px; }
`;

/* ======================================================================
 * House card: a two-storey house with each floor's average temperature,
 * and the outside temperature beside it.
 * ==================================================================== */

// Cold blue (15 °C and below), cool teal (18), warm amber (20-21), hot orange (24+).
const HUE_STOPS = [[15, 215], [18, 182], [20, 50], [21.5, 36], [24, 16]];
function tempHue(t) {
  if (t <= HUE_STOPS[0][0]) return HUE_STOPS[0][1];
  for (let i = 1; i < HUE_STOPS.length; i++) {
    const [t1, h1] = HUE_STOPS[i];
    const [t0, h0] = HUE_STOPS[i - 1];
    if (t <= t1) return h0 + ((t - t0) * (h1 - h0)) / (t1 - t0);
  }
  return HUE_STOPS[HUE_STOPS.length - 1][1];
}

const WX = {
  sun: '<circle cx="0" cy="0" r="9"/><path d="M0-17v-5M0 17v5M-17 0h-5M17 0h5M-12-12l-3.5-3.5M12 12l3.5 3.5M-12 12l-3.5 3.5M12-12l3.5-3.5"/>',
  moon: '<path d="M6-14a14 14 0 1 0 9 22 11 11 0 0 1-9-22z"/>',
  cloud: '<path d="M-14 10h26a9 9 0 0 0 0-18 13 13 0 0 0-25-3 8 8 0 0 0-1 21z"/>',
  partly:
    '<circle cx="-7" cy="-7" r="7"/><path d="M-7-20v-3M-20-7h-3M-16-16l-2-2M2-16l2-2"/><path d="M-10 14h24a8 8 0 0 0 0-16 12 12 0 0 0-23-2 7 7 0 0 0-1 18z" class="fillbg"/>',
  rain: '<path d="M-14 4h26a9 9 0 0 0 0-18 13 13 0 0 0-25-3 8 8 0 0 0-1 21z"/><path d="M-8 10l-3 7M0 10l-3 7M8 10l-3 7"/>',
  snow: '<path d="M-14 4h26a9 9 0 0 0 0-18 13 13 0 0 0-25-3 8 8 0 0 0-1 21z"/><path d="M-8 12v.5M0 16v.5M8 12v.5"/>',
};
const WX_OF = {
  sunny: 'sun', 'clear-night': 'moon', partlycloudy: 'partly', cloudy: 'cloud', fog: 'cloud', windy: 'cloud',
  'windy-variant': 'cloud', rainy: 'rain', pouring: 'rain', 'lightning-rainy': 'rain', lightning: 'rain',
  hail: 'rain', snowy: 'snow', 'snowy-rainy': 'snow', exceptional: 'cloud',
};
const WX_TEXT = {
  sunny: 'Sunny', 'clear-night': 'Clear', partlycloudy: 'Partly cloudy', cloudy: 'Cloudy', fog: 'Fog', windy: 'Windy',
  'windy-variant': 'Windy', rainy: 'Rain', pouring: 'Heavy rain', 'lightning-rainy': 'Storms', lightning: 'Lightning',
  hail: 'Hail', snowy: 'Snow', 'snowy-rainy': 'Sleet', exceptional: '',
};

class HeatingHouseCard extends HTMLElement {
  static getStubConfig() {
    return { outside: '', floors: [{ name: 'Upstairs', entities: [] }, { name: 'Downstairs', entities: [] }] };
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.floors) || config.floors.length < 1)
      throw new Error('Set "floors" (top floor first), each with "name" and "entities"');
    this._cfg = { ...config, floors: config.floors.slice(0, 2) };
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this._sig = null;
    if (this._hass) this._render();
  }

  set hass(hass) {
    this._hass = hass;
    const sig = JSON.stringify(this._ids().map((id) => {
      const s = hass.states[id];
      return s ? [s.state, s.attributes.current_temperature, s.attributes.hvac_action] : null;
    }));
    if (sig === this._sig) return;
    this._sig = sig;
    this._render();
  }

  getCardSize() {
    return 4;
  }

  getGridOptions() {
    return { columns: 'full' };
  }

  _ids() {
    const c = this._cfg;
    return [...c.floors.flatMap((f) => f.entities || []), c.outside, c.weather].filter(Boolean);
  }

  _temp(id) {
    const s = this._hass.states[id];
    if (!s) return NaN;
    return Number(id.startsWith('climate.') || id.startsWith('weather.') ? s.attributes.current_temperature ?? s.attributes.temperature : s.state);
  }

  _floor(f) {
    const ts = (f.entities || []).map((id) => this._temp(id)).filter(Number.isFinite);
    const heating = (f.entities || []).filter((id) => {
      const s = this._hass.states[id];
      return s && s.attributes.hvac_action === 'heating';
    }).length;
    return { name: f.name || '', avg: ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length : NaN, n: ts.length, heating };
  }

  _render() {
    if (!this._hass || !this._cfg || !this.shadowRoot) return;
    const c = this._cfg;
    const floors = c.floors.map((f) => this._floor(f));
    if (floors.length === 1) floors.push(null);
    const out = c.outside ? this._temp(c.outside) : NaN;
    const w = c.weather && this._hass.states[c.weather];
    const cond = w ? w.state : null;
    const wx = WX[WX_OF[cond] || 'cloud'];
    const fmt = (t) => (Number.isFinite(t) ? `${t.toFixed(1)}°` : '–');

    const floorSvg = (f, i, y) => {
      if (!f) return `<rect x="68" y="${y}" width="174" height="52" rx="6" class="room empty"/>`;
      const hue = Number.isFinite(f.avg) ? tempHue(f.avg) : 0;
      const col = Number.isFinite(f.avg) ? `hsl(${hue.toFixed(0)} 85% 55%)` : 'var(--hc-track)';
      const heat = f.heating
        ? `<g class="flame" transform="translate(222 ${y + 16})"><path d="M0-9c1 3 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z"/></g>
           <text x="222" y="${y + 42}" class="heatn">${f.heating} on</text>`
        : '';
      return `
        <defs><linearGradient id="g${i}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${col}" stop-opacity="0.42"/><stop offset="1" stop-color="${col}" stop-opacity="0.12"/>
        </linearGradient></defs>
        <rect x="68" y="${y}" width="174" height="52" rx="6" fill="url(#g${i})" class="room"/>
        <text x="160" y="${y + 17}" class="fname">${esc(f.name)}</text>
        <text x="160" y="${y + 43}" class="ftemp" style="fill:${Number.isFinite(f.avg) ? col : 'var(--secondary-text-color)'}">${fmt(f.avg)}</text>
        ${heat}`;
    };

    const outCol = Number.isFinite(out) ? `hsl(${tempHue(out).toFixed(0)} 85% 60%)` : 'var(--secondary-text-color)';
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${HOUSE_CSS}</style>
      <ha-card>
        <svg viewBox="0 0 400 226" role="img" aria-label="${esc(
          floors.filter(Boolean).map((f) => `${f.name} ${fmt(f.avg)}`).join(', ') + (Number.isFinite(out) ? `, outside ${fmt(out)}` : '')
        )}">
          <path d="M10 212H390" class="ground"/>
          <path d="M300 212c-2-6-4-8-8-9M306 212c1-5 3-7 6-8M150 212c-1-4-3-6-6-6M372 212c1-4 3-6 6-6" class="grass"/>
          <rect x="205" y="34" width="16" height="40" rx="2" class="wall"/>
          <path d="M44 94L155 22L266 94Z" class="roof"/>
          <rect x="60" y="92" width="190" height="120" rx="4" class="wall"/>
          ${floorSvg(floors[0], 0, 98)}
          <path d="M64 153H246" class="slab"/>
          ${floorSvg(floors[1], 1, 156)}
          <rect x="78" y="178" width="18" height="30" rx="2" class="door"/>
          <rect x="78" y="110" width="18" height="18" rx="2" class="win"/>
          <path d="M87 110v18M78 119h18" class="winbar"/>
          <g transform="translate(332 62)" class="wx">${wx}</g>
          <text x="332" y="128" class="otemp" style="fill:${outCol}">${fmt(out)}</text>
          <text x="332" y="148" class="olbl">Outside${cond && WX_TEXT[cond] ? ` · ${WX_TEXT[cond]}` : ''}</text>
        </svg>
      </ha-card>`;
  }
}

const HOUSE_CSS = `
  ha-card { padding: 12px 16px; align-items: center; }
  svg { width: 100%; max-width: 560px; display: block; overflow: visible; }
  text { font-family: inherit; text-anchor: middle; }
  .ground { stroke: var(--hc-line); stroke-width: 2; stroke-linecap: round; }
  .grass { fill: none; stroke: color-mix(in srgb, #4caf50 70%, var(--primary-text-color)); stroke-width: 1.6; stroke-linecap: round; opacity: .7; }
  .wall { fill: var(--ha-card-background, var(--card-background-color, #1c1d20)); stroke: var(--primary-text-color); stroke-opacity: .55; stroke-width: 2; }
  .roof { fill: var(--hc-panel); stroke: var(--primary-text-color); stroke-opacity: .55; stroke-width: 2; stroke-linejoin: round; }
  .slab { stroke: var(--primary-text-color); stroke-opacity: .35; stroke-width: 2; }
  .room { stroke: none; }
  .room.empty { fill: var(--hc-track); }
  .door { fill: none; stroke: var(--primary-text-color); stroke-opacity: .35; stroke-width: 1.5; }
  .win { fill: color-mix(in srgb, var(--hc-hum) 18%, transparent); stroke: var(--primary-text-color); stroke-opacity: .35; stroke-width: 1.5; }
  .winbar { stroke: var(--primary-text-color); stroke-opacity: .3; stroke-width: 1; }
  .fname { font-size: 11px; fill: var(--secondary-text-color); }
  .ftemp { font-size: 24px; font-weight: 500; }
  .flame path { fill: var(--hc-heat); }
  .heatn { font-size: 9px; fill: var(--hc-heat); }
  .wx { fill: none; stroke: var(--primary-text-color); stroke-opacity: .8; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .wx .fillbg { fill: var(--ha-card-background, var(--card-background-color, #1c1d20)); }
  .otemp { font-size: 32px; font-weight: 500; }
  .olbl { font-size: 11px; fill: var(--secondary-text-color); }
`;

const ROW_CSS = `
  :host { display: block; }
  .trow { border: 1px solid var(--hc-line); border-radius: 12px; padding: 10px 12px; }
  .trow.man { border-color: var(--hc-amber); }
  .tr { display: flex; align-items: center; gap: 10px; }
  .tn { flex: 1; min-width: 0; }
  .tn b { font-weight: 500; font-size: 14.5px; }
  .tn small { display: block; color: var(--secondary-text-color); font-size: 12.5px; line-height: 1.35; }
  .tn small b { font-size: inherit; color: var(--primary-text-color); }
  .air { color: var(--hc-air); }
  .pill { font-size: 11.5px; padding: 1px 7px; border-radius: 999px; background: var(--hc-track); color: var(--secondary-text-color); margin-left: 6px; vertical-align: 1px; white-space: nowrap; }
  .pill.h { background: color-mix(in srgb, var(--hc-heat) 25%, transparent); color: var(--hc-heat); }
  .pill.m { background: var(--hc-amber); color: #1c1d20; }
  .pill.w { background: var(--hc-air); color: var(--hc-on-air); }
  .pm { display: flex; align-items: center; gap: 4px; flex: none; }
  .pm button { width: 40px; height: 40px; border-radius: 50%; border: 1px solid var(--hc-line); background: transparent; font-size: 20px; line-height: 1; padding: 0; }
  .pm output { min-width: 3em; text-align: center; font-size: 20px; font-variant-numeric: tabular-nums; }
  .back { margin-top: 8px; width: 100%; min-height: 40px; border-radius: 10px; border: 1px solid var(--hc-amber); background: transparent; color: var(--hc-amber); font-size: 14px; }
  .back[hidden] { display: none; }
`;

/* ======================================================================
 * Floor plan card: each floor drawn from above, with every room's temperature
 * and dew point, windows and doors in the walls, lights and heating; tapping
 * a room opens its sheet (24-hour graph, thermostat, lights, openings).
 *
 * Everything about the house (shapes, positions, entities) comes from the
 * card's config; the code knows nothing about any particular house.
 * ==================================================================== */

const dewPoint = (t, rh) => {
  if (!(rh > 0) || !Number.isFinite(t)) return NaN;
  const a = 17.62;
  const b = 243.12;
  const g = Math.log(rh / 100) + (a * t) / (b + t);
  return (b * g) / (a - g);
};
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '–');
const FP_FLAME = 'M0-15c2 5 9 9 9 17a9 9 0 0 1-18 0c0-4 2-6 4-8 0 4 2 5 4 5 0-5-2-9 1-14z';
const FP_DROP = 'M0-14C5-6 9-1 9 4a9 9 0 0 1-18 0c0-5 4-10 9-18z'; // spans x -9..9, y -14..13
const BAD = ['unavailable', 'unknown'];

// "70,225 118,225" or [[70,225],[118,225]] -> [[70,225],[118,225]]
function fpPoints(p) {
  if (Array.isArray(p)) return p.map((q) => [Number(q[0]), Number(q[1])]);
  const n = String(p || '').trim().split(/[\s,]+/).map(Number);
  const out = [];
  for (let i = 0; i + 1 < n.length; i += 2) out.push([n[i], n[i + 1]]);
  return out;
}
const fpPts = (p) => p.map((q) => q.join(',')).join(' ');
const fpBox = (p) => {
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const fpList = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const fpEnt = (e) => (typeof e === 'string' ? { entity: e } : e || {});

class FloorPlanCard extends HTMLElement {
  static getStubConfig() {
    return {
      floors: [
        {
          name: 'Ground floor',
          view_box: [0, 0, 400, 300],
          outline: '0,0 400,0 400,300 0,300',
          rooms: [{ name: 'Living Room', shape: '0,0 400,0 400,300 0,300', temperature: '', humidity: '' }],
        },
      ],
    };
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.floors) || !config.floors.length)
      throw new Error('Set "floors", each with "view_box", "outline" and "rooms"');
    const thermostats = config.thermostats || {};
    const floors = config.floors.map((f, fi) => {
      const vb = (Array.isArray(f.view_box) ? f.view_box : String(f.view_box || '').split(/[\s,]+/)).map(Number);
      if (vb.length !== 4 || vb.some((v) => !Number.isFinite(v)) || vb[2] <= 0 || vb[3] <= 0)
        throw new Error(`Floor ${fi + 1}: "view_box" must be [x, y, width, height]`);
      const u = vb[2] / 414; // sizes below are for a plan about 414 units wide
      const rooms = (f.rooms || []).map((r, ri) => {
        const shape = fpPoints(r.shape);
        if (shape.length < 3) throw new Error(`Floor ${fi + 1}, room ${ri + 1}: "shape" needs at least 3 points`);
        const box = fpBox(shape);
        if (r.thermostat && !thermostats[r.thermostat]) throw new Error(`Room "${r.name}": no thermostat called "${r.thermostat}" under "thermostats"`);
        return {
          ...r,
          id: `r${fi}_${ri}`,
          fi,
          name: r.name || `Room ${ri + 1}`,
          shape,
          box: r.text_box ? r.text_box.map(Number) : box,
          at: r.text_at ? r.text_at.map(Number) : [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
          size: Number(r.size) || 40 * u,
          lampAt: r.lamp_at || [box[0] + 30 * u, box[1] + 30 * u],
          flameAt: r.flame_at || [box[2] - 30 * u, box[1] + 30 * u],
          lights: fpList(r.lights).map(fpEnt),
          openings: fpList(r.openings).map((o) => ({ ...fpEnt(o), at: (o.at || []).map(Number) })),
          entities: fpList(r.entities).map(fpEnt),
        };
      });
      return {
        name: f.name || (fi === 0 ? 'Ground floor' : `Floor ${fi + 1}`),
        vb,
        u,
        outline: fpPoints(f.outline),
        stairs: fpList(f.stairs).filter(Array.isArray),
        hatched: fpList(f.hatched).filter(Array.isArray),
        rooms,
      };
    });
    this._cfg = { second_line: 'dew_point', color_by: 'none', show_names: false, ...config, thermostats };
    this._floors = floors;
    this._rooms = floors.flatMap((f) => f.rooms);
    const tIds = Object.values(thermostats).flatMap((t) => [t.entity, t.heating]);
    this._ids = [
      config.outside, config.outside_humidity, config.weather,
      ...tIds,
      ...this._rooms.flatMap((r) => [r.temperature, r.humidity, ...r.lights.map((l) => l.entity), ...r.openings.map((o) => o.entity)]),
    ].filter(Boolean);
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this._sig = null;
    if (this._hass) this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (this._dlg) this._dlg.update(hass);
    if (!this._cfg) return;
    // Home Assistant replaces a state object whenever it changes.
    const now = this._ids.map((id) => hass.states[id]);
    if (this._sig && now.every((s, i) => s === this._sig[i])) return;
    this._sig = now;
    this._render();
  }

  connectedCallback() {
    // Open windows show how long they've been open; refresh once a minute.
    this._tick = setInterval(() => this._hass && this._render(), 60000);
    if (this._hass && this._cfg) this._render();
  }

  disconnectedCallback() {
    clearInterval(this._tick);
    if (this._ro) this._ro.disconnect();
    this._ro = null;
    if (this._dlg) this._dlg.close(); // e.g. after going to another view
  }

  getCardSize() {
    return 9;
  }

  getGridOptions() {
    return { columns: 'full' };
  }

  /* readings */
  _num(id, attr) {
    const s = id && this._hass.states[id];
    if (!s) return NaN;
    if (attr !== undefined) return Number(s.attributes[attr]);
    return BAD.includes(s.state) ? NaN : Number(s.state);
  }

  _reading(r) {
    if (!r.temperature) return null;
    const s = this._hass.states[r.temperature];
    const climate = isClimate(r.temperature);
    const t = climate ? this._num(r.temperature, 'current_temperature') : this._num(r.temperature);
    let rh = NaN;
    if (r.humidity) rh = isClimate(r.humidity) ? this._num(r.humidity, 'current_humidity') : this._num(r.humidity);
    else if (climate) rh = this._num(r.temperature, 'current_humidity');
    const off = !s || BAD.includes(s.state) || !Number.isFinite(t);
    return { t: off ? NaN : t, rh, dp: off ? NaN : dewPoint(t, rh), off, since: s ? new Date(s.last_changed) : null };
  }

  _thermo(r) {
    return r.thermostat ? this._cfg.thermostats[r.thermostat] : null;
  }

  _heating(r) {
    const t = this._thermo(r);
    if (!t) return false;
    const id = t.heating || t.entity;
    const s = id && this._hass.states[id];
    if (!s) return false;
    return isClimate(id) ? s.attributes.hvac_action === 'heating' : s.state === 'on' || s.state === 'heating';
  }

  _lightsOn(r) {
    return r.lights.some((l) => {
      const s = this._hass.states[l.entity];
      return s && s.state === 'on';
    });
  }

  _counts(r) {
    return r.temperature && r.average !== false;
  }

  // The average dew point of the other rooms that count towards the averages.
  _houseDp(except) {
    const v = this._rooms.filter((r) => r !== except && this._counts(r)).map((r) => this._reading(r).dp).filter(Number.isFinite);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  }

  _floorAvg(f) {
    const v = f.rooms.filter((r) => this._counts(r)).map((r) => this._reading(r).t).filter(Number.isFinite);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  }

  _openSince(o) {
    const s = o.entity && this._hass.states[o.entity];
    return s && s.state === 'on' ? new Date(s.last_changed).getTime() : null;
  }

  /* drawing */
  _tempCol(t, fill) {
    const h = tempHue(t).toFixed(0);
    return fill ? `hsl(${h} 70% 50% / .32)` : `color-mix(in srgb, hsl(${h} 85% 58%) 72%, var(--primary-text-color))`;
  }

  _roomFill(r, rd) {
    const by = this._cfg.color_by;
    if (by === 'temperature' && rd && Number.isFinite(rd.t)) return this._tempCol(rd.t, true);
    if (by === 'damp' && rd && Number.isFinite(rd.dp)) {
      const e = rd.dp - this._houseDp(r);
      if (e > 1) return `hsl(212 85% 58% / ${Math.min(0.62, 0.08 + (e - 1) * 0.12).toFixed(2)})`;
    }
    if (this._heating(r)) return 'color-mix(in srgb, var(--hc-heat) 18%, var(--fp-room))';
    return 'var(--fp-room)';
  }

  _roomSvg(r, f) {
    const c = this._cfg;
    const u = f.u;
    const rd = this._reading(r);
    const [cx, cy] = r.at;
    const sub = c.second_line;
    const showSub = rd && sub !== 'none';
    const showName = c.show_names && r.show_name !== false;
    const nameFs = Number(r.name_size) || 30 * u;
    const subFs = 31 * u;
    const parts = [showName ? nameFs : 0, rd ? r.size : 0, showSub ? subFs : 0].filter(Boolean);
    const steps = parts.slice(1).map((h, i) => 0.64 * (parts[i] + h) + 2 * u);
    let y = cy - steps.reduce((a, b) => a + b, 0) / 2;
    let k = 0;
    let txt = '';
    if (showName) {
      txt += `<text class="n" x="${cx}" y="${y}" style="font-size:${nameFs}px">${esc(r.label || r.name)}</text>`;
      y += steps[k++] || 0;
    }
    if (rd) {
      const col = c.color_by === 'temperature' && Number.isFinite(rd.t) ? this._tempCol(rd.t) : 'var(--primary-text-color)';
      txt += `<text class="t" x="${cx}" y="${y}" style="font-size:${r.size}px;fill:${col}">${rd.off ? '–' : `${f1(rd.t)}°`}</text>`;
      y += steps[k++] || 0;
      if (showSub) {
        const v = rd.off ? 'offline' : sub === 'humidity' ? (Number.isFinite(rd.rh) ? `${Math.round(rd.rh)}%` : '–') : `${f1(rd.dp)}°`;
        const damp = !rd.off && rd.dp - this._houseDp(r) > 2;
        const drop = rd.off ? '' : `<path class="drop" d="${FP_DROP}"/>`;
        txt += `<g class="sub${damp ? ' damp' : ''}" data-cx="${cx}" data-cy="${y}" data-fs="${subFs}">${drop}<text class="s" style="font-size:${subFs}px">${v}</text></g>`;
      }
    }
    if (txt) txt = `<g class="tx" data-cx="${cx}" data-cy="${cy}">${txt}</g>`;
    const lamp = this._lightsOn(r) ? `<circle class="lamp" cx="${r.lampAt[0]}" cy="${r.lampAt[1]}" r="${11 * u}"/>` : '';
    const flame = this._heating(r)
      ? `<path class="flame" transform="translate(${r.flameAt[0]} ${r.flameAt[1] + 3 * u}) scale(${1.15 * u})" d="${FP_FLAME}"/>`
      : '';
    const lbl = `${r.name}${rd ? `, ${rd.off ? 'sensor offline' : `${f1(rd.t)} degrees`}` : ''}${this._heating(r) ? ', heating' : ''}${
      this._lightsOn(r) ? ', a light is on' : ''
    }`;
    return `<g class="room${this._sel === r.id ? ' sel' : ''}" data-id="${r.id}" tabindex="0" role="button" aria-label="${esc(lbl)}">
      <polygon class="bg" points="${fpPts(r.shape)}" style="fill:${this._roomFill(r, rd)};stroke-width:${3 * u}px"/>${lamp}${flame}${txt}</g>`;
  }

  _floorSvg(f) {
    const u = f.u;
    let s = '';
    for (const [x, y, w, h] of f.hatched)
      s += `<rect class="hatch" x="${x}" y="${y}" width="${w}" height="${h}" style="stroke-width:${2 * u}px"/>`;
    s += f.rooms.map((r) => this._roomSvg(r, f)).join('');
    for (const [x1, x2, y1, y2] of f.stairs)
      for (let y = y1; y <= y2 + 0.01; y += 15 * u)
        s += `<line class="stairs" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" style="stroke-width:${2 * u}px"/>`;
    if (f.outline.length > 2) s += `<polygon class="outline" points="${fpPts(f.outline)}" style="stroke-width:${11 * u}px"/>`;
    for (const r of f.rooms)
      r.openings.forEach((o, i) => {
        if (o.at.length !== 4) return;
        const open = this._openSince(o) !== null;
        const [x1, y1, x2, y2] = o.at;
        s += `<line class="win${o.door ? ' door' : ''}${open ? ' open' : ''}" data-id="${r.id}-${i}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" style="stroke-width:${(open ? 17 : 11) * u}px"/>`;
      });
    const vb = f.vb.join(' ');
    return `<svg viewBox="${vb}" role="group" aria-label="${esc(f.name)}" style="--fp-glow:${7 * u}px">
      <defs><pattern id="fph" width="${14 * u}" height="${14 * u}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="${14 * u}" class="hl" stroke-width="${2 * u}"/></pattern></defs>${s}</svg>`;
  }

  _render() {
    if (!this._hass || !this._cfg || !this.shadowRoot) return;
    const c = this._cfg;
    const hass = this._hass;
    const w = c.weather && hass.states[c.weather];
    const outT = c.outside ? this._num(c.outside) : w ? Number(w.attributes.temperature) : NaN;
    const outH = c.outside_humidity ? this._num(c.outside_humidity) : w ? Number(w.attributes.humidity) : NaN;
    const cond = w ? w.state : null;
    const outDp = dewPoint(outT, outH);
    const showOut = c.outside || c.weather;

    const caps = this._floors.map((f) => {
      const a = this._floorAvg(f);
      const n = f.rooms.filter((r) => this._heating(r)).map((r) => r.thermostat);
      const heatN = new Set(n).size;
      const col = c.color_by === 'temperature' && Number.isFinite(a) ? this._tempCol(a) : 'var(--primary-text-color)';
      return `<div class="cap"><span>${esc(f.name)} <b style="color:${col}">${f1(a)}°</b></span>${heatN ? `<span class="hn">· ${heatN} heating</span>` : ''}</div>`;
    });
    const anyDoor = this._rooms.some((r) => r.openings.some((o) => o.door && o.entity));
    const anyWin = this._rooms.some((r) => r.openings.some((o) => !o.door && o.entity));
    let key = `<div class="legend">${c.thermostats && Object.keys(c.thermostats).length ? '<span><i class="kh"></i>Heating</span>' : ''}${
      this._rooms.some((r) => r.lights.length) ? '<span><i class="kl"></i>Light on</span>' : ''
    }${anyWin ? '<span><i class="kw"></i>Window open</span>' : ''}${anyDoor ? '<span><i class="kd"></i>Door open</span>' : ''}</div>`;
    if (c.color_by === 'temperature')
      key += `<div class="scale" style="background:linear-gradient(90deg,${[15, 17, 18, 19, 20, 21, 22, 24]
        .map((t) => `hsl(${tempHue(t).toFixed(0)} 70% 50%)`)
        .join(',')})"></div><div class="sl"><span>15°</span><span>18°</span><span>20°</span><span>22°</span><span>24°</span></div>`;
    else if (c.color_by === 'damp') key += `<div class="legend"><span><i class="kdamp"></i>Dew point above the rest of the house</span></div>`;

    const focused = this.shadowRoot.activeElement && this.shadowRoot.activeElement.dataset ? this.shadowRoot.activeElement.dataset.id : null;
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${FLOOR_CSS}</style>
      <ha-card>
        ${showOut ? `<div class="out">
          <svg class="wx" viewBox="-24 -24 48 48" aria-hidden="true">${WX[WX_OF[cond] || 'cloud']}</svg>
          <div class="ot"><b>${f1(outT)}°</b><small>Outside${cond && WX_TEXT[cond] ? ` · ${WX_TEXT[cond]}` : ''}</small></div>
          <div class="od">${Number.isFinite(outH) ? `Humidity <b>${Math.round(outH)}%</b><br>` : ''}${Number.isFinite(outDp) ? `Dew point <b>${f1(outDp)}°</b>` : ''}</div>
        </div>` : ''}
        <div class="plans" style="grid-template-columns:repeat(${this._floors.length},minmax(0,1fr))">
          ${this._floors.map((f, i) => `<div class="fl">${this._floorSvg(f)}${caps[i]}</div>`).join('')}
        </div>
        ${key}
      </ha-card>`;
    const root = this.shadowRoot;
    root.querySelectorAll('.room').forEach((g) => {
      g.addEventListener('click', () => this._open(g.dataset.id));
      g.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        this._open(g.dataset.id);
      });
    });
    if (focused) {
      const g = root.querySelector(`.room[data-id="${focused}"]`);
      if (g) g.focus({ preventScroll: true });
    }
    this._layout();
    // getBBox is empty while the card is hidden (another tab): lay out again once it shows.
    if (!this._ro) {
      this._ro = new ResizeObserver(() => this._laidOut === false && this._layout());
      this._ro.observe(this);
    }
  }

  // Put each drop beside its number, measured, and shrink any room's writing that
  // would come within a margin of its walls.
  _layout() {
    const root = this.shadowRoot;
    const svgs = [...root.querySelectorAll('.fl > svg')];
    if (!svgs.length || !svgs[0].getBoundingClientRect().width) {
      this._laidOut = false;
      return;
    }
    this._laidOut = true;
    for (const g of root.querySelectorAll('.sub')) {
      const t = g.querySelector('text');
      const d = g.querySelector('path');
      const cx = +g.dataset.cx;
      const cy = +g.dataset.cy;
      const fs = +g.dataset.fs;
      t.setAttribute('y', (cy + 0.355 * fs).toFixed(1)); // puts the digits' middle on cy
      const len = t.getComputedTextLength();
      if (!d) {
        t.setAttribute('x', (cx - len / 2).toFixed(1));
        continue;
      }
      const s = (0.76 * fs) / 27;
      const dw = 18 * s;
      const gap = 0.16 * fs;
      const x0 = cx - (dw + gap + len) / 2;
      d.setAttribute('transform', `translate(${(x0 + dw / 2).toFixed(1)} ${(cy + 0.5 * s).toFixed(1)}) scale(${s.toFixed(3)})`);
      t.setAttribute('x', (x0 + dw + gap).toFixed(1));
    }
    for (const g of root.querySelectorAll('.room')) {
      const tx = g.querySelector('.tx');
      if (!tx) continue;
      tx.removeAttribute('transform');
      const r = this._rooms.find((x) => x.id === g.dataset.id);
      const u = this._floors[r.fi].u;
      const [x1, y1, x2, y2] = r.box;
      const cx = +tx.dataset.cx;
      const cy = +tx.dataset.cy;
      const b = tx.getBBox();
      if (!b.width) continue;
      const m = 14 * u;
      const hx = Math.max(cx - b.x, b.x + b.width - cx);
      const hy = Math.max(cy - b.y, b.y + b.height - cy);
      const k = Math.min(1, (Math.min(cx - x1, x2 - cx) - m) / hx, (Math.min(cy - y1, y2 - cy) - m) / hy);
      if (k < 1) tx.setAttribute('transform', `translate(${cx} ${cy}) scale(${Math.max(0.2, k).toFixed(3)}) translate(${-cx} ${-cy})`);
    }
  }

  _open(id) {
    const r = this._rooms.find((x) => x.id === id);
    if (!r) return;
    if (this._dlg) this._dlg.close();
    this._sel = id;
    this._render();
    const dlg = document.createElement('floor-plan-room-dialog');
    this._dlg = dlg;
    dlg.addEventListener('closed', () => {
      if (this._dlg !== dlg) return;
      this._dlg = null;
      this._sel = null;
      this._render();
      const g = this.shadowRoot.querySelector(`.room[data-id="${id}"]`);
      if (g) g.focus({ preventScroll: true });
    });
    dlg.show(this._hass, this, r);
  }

  // More info opens from the card (inside Home Assistant), after the sheet closes.
  _moreInfo(entityId) {
    if (this._dlg) this._dlg.close();
    this.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId }, bubbles: true, composed: true }));
  }
}

const FLOOR_CSS = `
  :host {
    display: block;
    --fp-room: color-mix(in srgb, var(--primary-text-color) 7%, var(--ha-card-background, var(--card-background-color, #1c1c1c)));
    --fp-wall: color-mix(in srgb, var(--primary-text-color) 52%, transparent);
    --fp-glass: #9cc3dc;
    --fp-door: #c4a27a;
    --fp-lamp: #ffd54f;
  }
  ha-card { padding: 12px 10px 10px; gap: 0; }
  .out { display: flex; align-items: center; gap: 10px; padding: 0 6px 10px; border-bottom: 1px solid var(--hc-line); }
  .out .wx { width: 34px; height: 34px; flex: none; fill: none; stroke: var(--primary-text-color); stroke-opacity: .85; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .out .wx .fillbg { fill: var(--ha-card-background, var(--card-background-color, #1c1c1c)); }
  .ot { display: flex; flex-direction: column; line-height: 1.25; }
  .ot b { font-size: 26px; font-weight: 500; line-height: 1; }
  .ot small, .od { color: var(--secondary-text-color); font-size: 12.5px; }
  .od { margin-left: auto; text-align: right; line-height: 1.35; }
  .od b { font-size: 14px; font-weight: 500; color: var(--primary-text-color); }
  .plans { display: grid; gap: 8px; margin-top: 10px; }
  .fl > svg { display: block; width: 100%; height: auto; overflow: visible; }
  .cap { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: center; gap: 0 6px; margin-top: 4px; font-size: 12.5px; color: var(--secondary-text-color); text-align: center; }
  .cap span { white-space: nowrap; }
  .cap b { font-size: 16px; font-weight: 500; }
  .cap .hn { color: var(--hc-heat); }
  .room { cursor: pointer; -webkit-tap-highlight-color: transparent; outline: none; }
  .room .bg { stroke: var(--fp-wall); stroke-linejoin: round; transition: fill .25s; }
  .room:hover .bg { stroke: color-mix(in srgb, var(--primary-text-color) 80%, transparent); }
  .room:focus-visible .bg, .room.sel .bg { stroke: var(--primary-color, #03a9f4); stroke-width: 6px !important; }
  .outline { fill: none; stroke: var(--fp-wall); stroke-linejoin: round; pointer-events: none; }
  .stairs { stroke: var(--fp-wall); stroke-opacity: .55; pointer-events: none; }
  .hatch { fill: url(#fph); stroke: var(--fp-wall); stroke-opacity: .6; pointer-events: none; }
  .hl { stroke: var(--fp-wall); stroke-opacity: .5; }
  .win { stroke: var(--fp-glass); stroke-linecap: butt; pointer-events: none; }
  .win.door { stroke: var(--fp-door); }
  .win.open { stroke: var(--hc-air); filter: drop-shadow(0 0 var(--fp-glow) var(--hc-air)); }
  .win.door.open { stroke: var(--hc-amber); filter: drop-shadow(0 0 var(--fp-glow) var(--hc-amber)); }
  text { font-family: inherit; pointer-events: none; }
  .t { font-weight: 500; text-anchor: middle; dominant-baseline: middle; }
  .n { fill: var(--secondary-text-color); text-anchor: middle; dominant-baseline: middle; }
  .s { fill: var(--secondary-text-color); text-anchor: start; dominant-baseline: alphabetic; }
  .sub.damp .s { fill: var(--hc-hum); font-weight: 700; }
  .drop { fill: var(--hc-hum); opacity: .85; pointer-events: none; }
  .sub.damp .drop { opacity: 1; }
  .lamp { fill: var(--fp-lamp); filter: drop-shadow(0 0 var(--fp-glow) var(--fp-lamp)); pointer-events: none; }
  .flame { fill: var(--hc-heat); pointer-events: none; }
  .legend { display: flex; flex-wrap: wrap; gap: 4px 14px; justify-content: center; margin-top: 8px; font-size: 12px; color: var(--secondary-text-color); }
  .legend span { white-space: nowrap; }
  .legend i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 5px; vertical-align: -1px; }
  .legend .kh { background: var(--hc-heat); }
  .legend .kl { background: var(--fp-lamp); }
  .legend .kw, .legend .kd { width: 14px; height: 5px; border-radius: 1px; vertical-align: 2px; background: var(--hc-air); box-shadow: 0 0 6px var(--hc-air); }
  .legend .kd { background: var(--hc-amber); box-shadow: 0 0 6px var(--hc-amber); }
  .legend .kdamp { background: hsl(212 85% 58% / .35); }
  .scale { height: 6px; border-radius: 3px; margin: 8px 6px 0; }
  .sl { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--secondary-text-color); margin: 2px 6px 0; }
  @media (prefers-reduced-motion: reduce) { .room .bg { transition: none; } }
`;

/* The sheet a room opens: readings, a 24-hour graph, thermostat, lights, windows and the rest. */
class FloorPlanRoomDialog extends HTMLElement {
  show(hass, card, room) {
    this._hass = hass;
    this._card = card;
    this._room = room;
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${GRAPH_CSS}${FP_SHEET_CSS}</style>
      <div class="scrim"></div>
      <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(room.name)}">
        <div class="top"><div><div class="ttl">${esc(room.name)}</div><div class="fln">${esc(card._floors[room.fi].name)}</div></div>
          <button class="x" aria-label="Close">${icon('close')}</button></div>
        <div class="head"></div>
        <div class="graph"></div>
        <div class="therm"></div>
        <div class="rest"></div>
      </div>`;
    const r = this.shadowRoot;
    r.querySelector('.scrim').addEventListener('click', () => this.close());
    r.querySelector('.x').addEventListener('click', () => this.close());
    this._onKey = (e) => e.key === 'Escape' && this.close();
    document.addEventListener('keydown', this._onKey);
    r.querySelector('.rest').addEventListener('click', (e) => this._click(e));
    r.querySelector('.graph').addEventListener('click', (e) => {
      if (e.target.closest('.more')) this._moreHistory();
    });
    const t = card._thermo(room);
    if (t) {
      const el = document.createElement('heating-thermostat-card');
      const { heating, demand, ...tc } = t;
      el.setConfig({ mode_entity: card._cfg.mode_entity, ...tc, row: true, note: room.thermostat_note });
      r.querySelector('.therm').innerHTML = '<h4>Heating</h4>';
      r.querySelector('.therm').appendChild(el);
      this._th = el;
    }
    document.body.appendChild(this);
    if (this._th) this._th.hass = hass;
    this._render();
    this._loadGraph();
    this._tick = setInterval(() => this._render(), 30000);
    r.querySelector('.x').focus();
  }

  update(hass) {
    const old = this._hass;
    this._hass = hass;
    if (this._th) this._th.hass = hass;
    const ids = this._ids();
    if (ids.some((id) => old.states[id] !== hass.states[id])) this._render();
  }

  close() {
    clearInterval(this._tick);
    document.removeEventListener('keydown', this._onKey);
    if (this._ro) this._ro.disconnect();
    this.remove();
    this.dispatchEvent(new Event('closed'));
  }

  _ids() {
    const r = this._room;
    return [r.temperature, r.humidity, ...r.lights.map((l) => l.entity), ...r.openings.map((o) => o.entity), ...r.entities.map((e) => e.entity)].filter(Boolean);
  }

  _name(id, given) {
    if (given) return given;
    const s = this._hass.states[id];
    let n = String((s && s.attributes.friendly_name) || id);
    const room = this._room.name;
    if (n.toLowerCase().startsWith(`${room.toLowerCase()} `) && n.length > room.length + 1) n = n.slice(room.length + 1);
    return n.charAt(0).toUpperCase() + n.slice(1);
  }

  _stateText(id) {
    const s = this._hass.states[id];
    if (!s) return 'Not found';
    if (this._hass.formatEntityState) return this._hass.formatEntityState(s);
    const unit = s.attributes.unit_of_measurement;
    return unit ? `${s.state} ${unit}` : s.state;
  }

  _render() {
    const card = this._card;
    const room = this._room;
    const rd = card._reading(room);
    const r = this.shadowRoot;
    let head = '';
    if (rd && rd.off) {
      head = `<p class="warn off">The room's temperature sensor has been unavailable${rd.since ? ` since ${clock(rd.since)}` : ''}.</p>`;
    } else if (rd) {
      head = `<div class="big"><b>${f1(rd.t)}°</b>${Number.isFinite(rd.rh) ? `<span>Humidity <em>${Math.round(rd.rh)}%</em></span>` : ''}${
        Number.isFinite(rd.dp) ? `<span>Dew point <em>${f1(rd.dp)}°</em></span>` : ''
      }</div>`;
      if (room.compare_dew_point && Number.isFinite(rd.dp)) {
        const e = rd.dp - card._houseDp(room);
        if (Number.isFinite(e))
          head +=
            e > 2
              ? `<p class="warn">Dew point ${f1(e)}° above the other rooms.</p>`
              : `<p class="cmp">Dew point ${e >= 0 ? `${f1(e)}° above` : `${f1(-e)}° below`} the other rooms.</p>`;
      }
    } else head = '<p class="empty">No temperature sensor in this room.</p>';
    r.querySelector('.head').innerHTML = head;
    if (!rd) r.querySelector('.graph').innerHTML = '';
    else if (!r.querySelector('.graph .fig')) {
      r.querySelector('.graph').innerHTML = `<div class="gl"><span><i class="lt"></i>Temperature</span>${
        room.humidity || isClimate(room.temperature) ? '<span><i class="ld"></i>Dew point</span>' : ''
      }${card._thermo(room) ? '<span><i class="lb"></i>Heating</span>' : ''}<button class="more">Last 10 days ${icon('chev')}</button></div>
        <div class="ro"></div><div class="fig"><div class="msg muted">Loading…</div></div>`;
      this._ro = new ResizeObserver(() => this._draw());
      this._ro.observe(r.querySelector('.fig'));
    }

    let rest = '';
    if (room.lights.length)
      rest += `<div class="sec"><h4>Lights</h4>${room.lights
        .map((l) => {
          const s = this._hass.states[l.entity];
          const on = !!s && s.state === 'on';
          const dis = !s || BAD.includes(s.state);
          const nm = this._name(l.entity, l.name);
          return `<div class="row"><button class="nm link" data-info="${esc(l.entity)}">${esc(nm)}${dis ? '<small>Unavailable</small>' : ''}</button>
            <button class="sw" role="switch" aria-checked="${on}" aria-label="${esc(nm)}" data-toggle="${esc(l.entity)}" ${dis ? 'disabled' : ''}></button></div>`;
        })
        .join('')}</div>`;
    const ops = room.openings;
    if (ops.length) {
      const now = Date.now();
      rest += `<div class="sec"><h4>${ops.some((o) => o.door) ? (ops.every((o) => o.door) ? 'Doors' : 'Windows and doors') : 'Windows'}</h4>${ops
        .map((o) => {
          const s = o.entity && this._hass.states[o.entity];
          const since = card._openSince(o);
          let st = ['', 'Closed'];
          if (o.fixed) st = ['', 'Doesn’t open'];
          else if (!o.entity) st = ['', 'No sensor'];
          else if (!s || BAD.includes(s.state)) st = ['', 'Unavailable'];
          else if (since !== null) st = [o.door ? ' open door' : ' open', `Open · ${minsText(now - since)}`];
          const nm = esc(o.name || (o.entity ? this._name(o.entity) : o.door ? 'Door' : 'Window'));
          const mark = `<i class="wk${o.door ? ' d' : ''}${since !== null ? ' o' : ''}"></i>`;
          return `<div class="row">${o.entity ? `<button class="nm link" data-info="${esc(o.entity)}">${mark}${nm}</button>` : `<span class="nm">${mark}${nm}</span>`}<span class="st${st[0]}">${st[1]}</span></div>`;
        })
        .join('')}</div>`;
    }
    if (room.entities.length)
      rest += `<div class="sec"><h4>Also here</h4>${room.entities
        .map(
          (e) => `<button class="row link" data-info="${esc(e.entity)}"><span class="nm">${esc(this._name(e.entity, e.name))}${
            e.note ? `<small>${esc(e.note)}</small>` : ''
          }</span><span class="st">${esc(this._stateText(e.entity))}</span></button>`
        )
        .join('')}</div>`;
    if (!rd && !card._thermo(room) && !rest) rest = '<p class="empty">Nothing else in this room yet.</p>';
    r.querySelector('.rest').innerHTML = rest;
  }

  _click(e) {
    const t = e.target.closest('[data-toggle]');
    if (t && !t.disabled) {
      const id = t.dataset.toggle;
      const domain = id.split('.')[0];
      const on = t.getAttribute('aria-checked') === 'true';
      t.setAttribute('aria-checked', String(!on)); // show it at once; HA's state follows
      const svc = ['light', 'switch', 'fan', 'input_boolean'].includes(domain) ? [domain, on ? 'turn_off' : 'turn_on'] : ['homeassistant', 'toggle'];
      this._hass.callService(svc[0], svc[1], { entity_id: id }).catch((err) => {
        t.setAttribute('aria-checked', String(on));
        alert(`Couldn't switch it: ${err.message || err}`);
      });
      return;
    }
    const i = e.target.closest('[data-info]');
    if (i) this._card._moreInfo(i.dataset.info);
  }

  _moreHistory() {
    const room = this._room;
    const t = this._card._thermo(room);
    const c = this._card._cfg;
    openHistory(
      this._hass,
      {
        entity: room.temperature,
        graph: {
          temperature: room.temperature,
          humidity: room.humidity || (isClimate(room.temperature) ? room.temperature : null),
          heating: t ? t.heating || t.entity : null,
          demand: t ? t.demand : null,
          outside: c.outside || null,
          weather: c.weather || null,
        },
      },
      room.name
    );
  }

  async _loadGraph() {
    const room = this._room;
    if (!room.temperature) return;
    const t = this._card._thermo(room);
    const end = Date.now();
    const start = end - 24 * 3600000;
    const src = {
      temperature: room.temperature,
      humidity: room.humidity || (isClimate(room.temperature) ? room.temperature : null),
      heating: t ? t.heating || t.entity : null,
      demand: t ? t.demand || null : null,
      windows: [],
    };
    try {
      const d = await loadGraphDay(this._hass, src, start, end);
      const pts = d.temp.map(([ts, v], i) => {
        const h = d.hum ? d.hum[i][1] : null;
        return { ts, t: v, rh: h, dp: v !== null && h !== null ? dewPoint(v, h) : null };
      });
      this._data = { start, end, pts, segs: d.segs };
    } catch (err) {
      this._data = { error: err.message || String(err) };
    }
    this._draw();
  }

  _draw() {
    const r = this.shadowRoot;
    const fig = r.querySelector('.fig');
    const d = this._data;
    if (!fig || !d) return;
    const ro = r.querySelector('.ro');
    if (d.error) {
      fig.innerHTML = `<div class="msg muted">Couldn't load the history: ${esc(d.error)}</div>`;
      return;
    }
    const W = fig.clientWidth;
    const H = fig.clientHeight;
    if (!W || !H) return;
    const P = d.pts;
    const vals = P.flatMap((p) => [p.t, p.dp]).filter((v) => v !== null && Number.isFinite(v));
    if (!vals.length) {
      fig.innerHTML = '<div class="msg muted">No readings in the last 24 hours</div>';
      ro.textContent = '';
      return;
    }
    const L = 30;
    const Rm = 6;
    const T = 8;
    const B = 20;
    const lo = Math.floor(Math.min(...vals) - 0.5);
    const hi = Math.ceil(Math.max(...vals) + 0.5);
    const x = (ts) => L + ((ts - d.start) / (d.end - d.start)) * (W - L - Rm);
    const y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B);
    const step = hi - lo > 12 ? 4 : 2;
    let g = '';
    for (const s of d.segs || [])
      g += `<rect class="hb" x="${x(s.a).toFixed(1)}" y="${T}" width="${Math.max(0.5, x(s.b) - x(s.a)).toFixed(1)}" height="${H - T - B}" style="fill-opacity:${(heatOpacity(s.d) * 0.45).toFixed(2)}"/>`;
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step)
      g += `<line class="gr" x1="${L}" x2="${W - Rm}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 5}" y="${y(v) + 4}" text-anchor="end">${v}°</text>`;
    const day0 = new Date(d.start);
    day0.setMinutes(0, 0, 0);
    const every = W < 360 ? 12 : 6;
    for (let ts = day0.getTime(); ts <= d.end; ts += 3600000) {
      const h = new Date(ts).getHours();
      if (ts < d.start || h % every) continue;
      g += `<line class="gr faint" x1="${x(ts)}" x2="${x(ts)}" y1="${T}" y2="${H - B}"/><text x="${x(ts)}" y="${H - 5}" text-anchor="middle">${pad(h)}:00</text>`;
    }
    const line = (k) => {
      let s = '';
      let pen = false;
      for (const p of P) {
        if (p[k] === null || !Number.isFinite(p[k])) {
          pen = false;
          continue;
        }
        s += `${pen ? 'L' : 'M'}${x(p.ts).toFixed(1)} ${y(p[k]).toFixed(1)}`;
        pen = true;
      }
      return s;
    };
    const tl = line('t');
    const fin = P.filter((p) => p.t !== null);
    const area = fin.length ? `${tl}L${x(fin[fin.length - 1].ts).toFixed(1)} ${H - B}L${x(fin[0].ts).toFixed(1)} ${H - B}Z` : '';
    g += `<path class="ar" d="${area}"/><path class="dl" d="${line('dp')}"/><path class="tl2" d="${tl}"/>
      <g class="cur" style="display:none"><line class="cl" y1="${T}" y2="${H - B}"/><circle class="ct" r="4"/><circle class="cd2" r="4"/></g>`;
    fig.innerHTML = `<svg width="${W}" height="${H}" aria-label="Temperature and dew point, last 24 hours">${g}</svg>`;
    const svg = fig.querySelector('svg');
    const ts = fin.map((p) => p.t);
    const idle = () => {
      svg.querySelector('.cur').style.display = 'none';
      ro.innerHTML = ts.length ? `Last 24 hours: low <b>${f1(Math.min(...ts))}°</b>, high <b>${f1(Math.max(...ts))}°</b>` : '';
    };
    idle();
    const at = (ev) => {
      const b = svg.getBoundingClientRect();
      const m = d.start + clamp((ev.clientX - b.left - L) / (W - L - Rm), 0, 1) * (d.end - d.start);
      let p = P[0];
      for (const q of P) {
        if (q.ts > m) break;
        p = q;
      }
      const heat = (d.segs || []).some((s) => m >= s.a && m < s.b);
      svg.querySelector('.cur').style.display = '';
      const cl = svg.querySelector('.cl');
      cl.setAttribute('x1', x(m));
      cl.setAttribute('x2', x(m));
      const ct = svg.querySelector('.ct');
      const cd = svg.querySelector('.cd2');
      ct.setAttribute('cx', x(m));
      ct.setAttribute('cy', p.t !== null ? y(p.t) : -99);
      cd.setAttribute('cx', x(m));
      cd.setAttribute('cy', p.dp !== null && Number.isFinite(p.dp) ? y(p.dp) : -99);
      ro.innerHTML = `<b>${clock(new Date(m))}</b> · <b>${p.t !== null ? f1(p.t) : '–'}°</b>${
        p.dp !== null && Number.isFinite(p.dp) ? ` · dew point <b>${f1(p.dp)}°</b>` : ''
      }${p.rh !== null && Number.isFinite(p.rh) ? ` · ${Math.round(p.rh)}%` : ''}${heat ? ' · <span class="hh">heating</span>' : ''}`;
    };
    svg.addEventListener('pointerdown', at);
    svg.addEventListener('pointermove', (e) => (e.pointerType === 'mouse' || e.buttons) && at(e));
    svg.addEventListener('pointerleave', idle);
    svg.addEventListener('pointerup', (e) => e.pointerType !== 'mouse' && setTimeout(() => svg.isConnected && idle(), 1600));
  }
}

const FP_SHEET_CSS = `
  .sheet { width: min(480px, 100%); gap: 0; max-height: 88vh; overscroll-behavior: contain; }
  @media (min-width: 640px) { .sheet { max-height: 90vh; } }
  .top { align-items: flex-start; }
  .fln { color: var(--secondary-text-color); font-size: 13px; }
  .big { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 16px; margin: 8px 0 4px; }
  .big b { font-size: 38px; font-weight: 400; line-height: 1; }
  .big span { color: var(--secondary-text-color); font-size: 14px; white-space: nowrap; }
  .big em { font-style: normal; color: var(--primary-text-color); }
  .warn { margin: 8px 0 0; padding: 8px 10px; border-radius: 10px; font-size: 13.5px; background: color-mix(in srgb, var(--hc-hum) 16%, transparent); }
  .warn.off { background: color-mix(in srgb, var(--error-color, #db4437) 16%, transparent); }
  .cmp { margin: 4px 0 0; font-size: 13px; color: var(--secondary-text-color); }
  .empty { color: var(--secondary-text-color); font-size: 14px; margin: 12px 0 0; }
  .gl { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; font-size: 12.5px; color: var(--secondary-text-color); margin: 12px 0 2px; }
  .gl i { display: inline-block; width: 16px; height: 0; vertical-align: 3px; margin-right: 5px; }
  .gl .lt { border-top: 2px solid var(--primary-text-color); }
  .gl .ld { border-top: 2px dashed var(--hc-hum); }
  .gl .lb { height: 10px; width: 12px; border-radius: 2px; background: color-mix(in srgb, var(--hc-heat) 40%, transparent); vertical-align: -1px; }
  .more { margin-left: auto; border: 0; background: none; color: var(--primary-color, #03a9f4); font-size: 12.5px; padding: 6px 0 6px 6px; display: inline-flex; align-items: center; gap: 2px; }
  .more svg { width: 14px; height: 14px; }
  .ro { font-size: 13px; min-height: 20px; color: var(--secondary-text-color); font-variant-numeric: tabular-nums; }
  .ro b { font-weight: 500; color: var(--primary-text-color); }
  .ro .hh { color: var(--hc-heat); }
  .fig { position: relative; height: 190px; margin-top: 2px; touch-action: pan-y; }
  .fig svg { position: absolute; inset: 0; display: block; user-select: none; -webkit-user-select: none; cursor: crosshair; }
  .fig text { font-size: 11.5px; fill: var(--secondary-text-color); }
  .fig .msg { height: 100%; display: flex; align-items: center; justify-content: center; text-align: center; font-size: 14px; }
  .gr { stroke: color-mix(in srgb, var(--primary-text-color) 10%, transparent); }
  .gr.faint { stroke: color-mix(in srgb, var(--primary-text-color) 6%, transparent); }
  .hb { fill: var(--hc-heat); }
  .ar { fill: color-mix(in srgb, var(--primary-text-color) 6%, transparent); }
  .dl { fill: none; stroke: var(--hc-hum); stroke-width: 2; stroke-dasharray: 5 4; }
  .tl2 { fill: none; stroke: var(--primary-text-color); stroke-width: 2.2; stroke-linejoin: round; }
  .cl { stroke: var(--primary-text-color); stroke-opacity: .5; }
  .ct { fill: var(--primary-text-color); }
  .cd2 { fill: var(--hc-hum); }
  h4 { margin: 0 0 6px; font-size: 13px; font-weight: 500; color: var(--secondary-text-color); }
  .therm:not(:empty), .sec { margin-top: 16px; }
  .row { display: flex; align-items: center; gap: 10px; min-height: 44px; border: 0; border-top: 1px solid var(--hc-line); padding: 4px 0; background: none; width: 100%; text-align: left; font-size: 14.5px; }
  h4 + .row { border-top: 0; }
  .nm { flex: 1; min-width: 0; font-size: 14.5px; text-align: left; }
  button.nm { border: 0; background: none; padding: 6px 0; }
  .nm small { display: block; color: var(--secondary-text-color); font-size: 12.5px; line-height: 1.3; }
  .st { color: var(--secondary-text-color); font-size: 13.5px; white-space: nowrap; }
  .st.open { color: var(--hc-air); font-weight: 500; }
  .st.open.door { color: var(--hc-amber); }
  .wk { display: inline-block; width: 14px; height: 5px; border-radius: 1px; background: #9cc3dc; margin-right: 9px; vertical-align: 3px; }
  .wk.d { background: #c4a27a; }
  .wk.o { background: var(--hc-air); box-shadow: 0 0 6px var(--hc-air); }
  .wk.d.o { background: var(--hc-amber); box-shadow: 0 0 6px var(--hc-amber); }
  .sw { width: 46px; height: 28px; border-radius: 14px; border: 0; background: var(--hc-track); position: relative; flex: none; padding: 0; }
  .sw::after { content: ""; position: absolute; top: 3px; left: 3px; width: 22px; height: 22px; border-radius: 50%; background: var(--secondary-text-color); transition: left .15s; }
  .sw[aria-checked=true] { background: color-mix(in srgb, #ffd54f 70%, transparent); }
  .sw[aria-checked=true]::after { left: 21px; background: #fff7d6; }
  @media (prefers-reduced-motion: reduce) { .sw::after { transition: none; } }
`;

if (!customElements.get('floor-plan-card')) customElements.define('floor-plan-card', FloorPlanCard);
if (!customElements.get('floor-plan-room-dialog')) customElements.define('floor-plan-room-dialog', FloorPlanRoomDialog);
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === 'floor-plan-card')) {
  window.customCards.push({
    type: 'floor-plan-card',
    name: 'Floor plan',
    description: "Each floor drawn from above with every room's temperature and dew point, windows, lights and heating; tap a room for its graph and controls.",
  });
}

/* ======================================================================
 * Mode card: Home / Away / Holiday, with a return time for Holiday
 * ==================================================================== */

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longWhen = (d) => `${SHORT[dayIdx(d)]} ${d.getDate()} ${MONTH[d.getMonth()]} at ${clock(d)}`;
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

class HeatingModeCard extends HTMLElement {
  static getStubConfig() {
    return { entity: 'input_select.heating_mode', holiday_until: 'input_datetime.heating_holiday_until' };
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error('Set "entity" to the heating mode input_select');
    this._cfg = { ...config };
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    if (this._hass) this._render();
  }

  set hass(hass) {
    const old = this._hass;
    this._hass = hass;
    const c = this._cfg;
    const ids = [c.entity, c.holiday_until, c.presence];
    if (old && !ids.some((id) => id && old.states[id] !== hass.states[id])) return;
    if (old && old.states[c.entity] && hass.states[c.entity] && old.states[c.entity].state !== hass.states[c.entity].state) {
      this._holOpen = false; // the mode changed: close the holiday picker
      this._draft = null;
    }
    this._render();
  }

  connectedCallback() {
    this._tick = setInterval(() => this._hass && !this._holOpen && this._render(), 60000);
  }

  disconnectedCallback() {
    clearInterval(this._tick);
  }

  getCardSize() {
    return 3;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  _mode() {
    const s = this._hass.states[this._cfg.entity];
    return s ? s.state : null;
  }

  _until() {
    const s = this._cfg.holiday_until && this._hass.states[this._cfg.holiday_until];
    if (!s || !s.attributes.has_date) return null;
    const a = s.attributes;
    if (a.timestamp) return new Date(a.timestamp * 1000);
    const d = new Date(String(s.state).replace(' ', 'T'));
    return isNaN(d) ? null : d;
  }

  _defaultDraft() {
    const u = this._until();
    if (u && u > new Date()) return { date: ymd(u), time: clock(u) };
    const t = new Date();
    t.setDate(t.getDate() + 1);
    return { date: ymd(t), time: '12:00' };
  }

  _subtitle(mode) {
    const s = this._hass.states[this._cfg.entity];
    if (mode === 'Away') {
      const since = s ? new Date(s.last_changed) : null;
      return `${since ? `Since ${when(since, new Date())}. ` : ''}Rooms follow their Away schedules until someone comes home.`;
    }
    if (mode === 'Holiday') {
      const u = this._until();
      return `Heating and hot water follow their Holiday schedules.${u ? ` Back to Home on ${longWhen(u)}.` : ''}`;
    }
    const p = this._cfg.presence && this._hass.states[this._cfg.presence];
    if (p && p.state === '0') return "Nobody's home, but the heating is staying on its Home schedules.";
    return 'Rooms and hot water follow their Home schedules.';
  }

  _render() {
    if (!this._hass || !this._cfg || !this.shadowRoot) return;
    const mode = this._mode();
    const known = MODE_ORDER.includes(mode);
    const mc = modeColor(known ? mode : null);
    const ic = { Home: 'home', Away: 'away', Holiday: 'plane' }[mode] || 'home';
    const showHol = this._holOpen || mode === 'Holiday';
    if (showHol && !this._draft) this._draft = this._defaultDraft();
    const btns = MODE_ORDER.map((m) => {
      const pend = m === 'Holiday' && this._holOpen && mode !== 'Holiday'; // picking a return time
      return `<button class="mb ${m === mode ? 'on' : ''} ${pend ? 'pend' : ''}" data-m="${m}" aria-pressed="${m === mode}" style="--mc:${modeColor(m)}">${m}</button>`;
    }).join('');
    let hol = '';
    if (showHol && this._cfg.holiday_until) {
      const d = this._draft;
      hol = `
        <div class="hol">
          <div class="hrow"><span class="muted">Back home</span>
            <input type="date" class="hd" value="${esc(d.date)}">
            <input type="time" class="ht" value="${esc(d.time)}" step="900">
          </div>
          <div class="hhint muted">The heating and hot water switch back to Home at this time, so set it a few hours before you're due back.</div>
          ${this._err ? `<div class="herr">${esc(this._err)}</div>` : ''}
          <div class="hbtns">
            ${mode === 'Holiday' ? '' : '<button class="hc">Cancel</button>'}
            <button class="hs">${mode === 'Holiday' ? 'Change return time' : 'Start holiday'}</button>
          </div>
        </div>`;
    }
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${MODE_CSS}</style>
      <ha-card style="--mc:${mc}">
        <div class="mrow">
          <div class="mic">${icon(ic, 'i big')}</div>
          <div class="mtext">
            <div class="mname">${esc(known ? mode : mode || 'Unavailable')}</div>
            <div class="msub muted">${known ? esc(this._subtitle(mode)) : ''}</div>
          </div>
        </div>
        <div class="mbtns">${btns}</div>
        ${hol}
      </ha-card>`;
    this._wire();
  }

  _wire() {
    const r = this.shadowRoot;
    r.querySelectorAll('.mb').forEach((b) => b.addEventListener('click', () => this._pick(b.dataset.m)));
    const hd = r.querySelector('.hd');
    const ht = r.querySelector('.ht');
    if (hd) hd.addEventListener('input', () => ((this._draft.date = hd.value), this._clearErr()));
    if (ht) ht.addEventListener('input', () => ((this._draft.time = ht.value), this._clearErr()));
    const hc = r.querySelector('.hc');
    if (hc) hc.addEventListener('click', () => ((this._holOpen = false), (this._draft = null), (this._err = null), this._render()));
    const hs = r.querySelector('.hs');
    if (hs) hs.addEventListener('click', () => this._startHoliday());
  }

  _clearErr() {
    if (!this._err) return;
    this._err = null;
    const e = this.shadowRoot.querySelector('.herr');
    if (e) e.remove();
  }

  _pick(m) {
    const mode = this._mode();
    if (m === 'Holiday') {
      if (mode === 'Holiday' || !this._cfg.holiday_until) {
        if (mode !== 'Holiday') this._select('Holiday');
        return;
      }
      this._holOpen = true;
      this._draft = this._defaultDraft();
      this._err = null;
      this._render();
      return;
    }
    this._holOpen = false;
    this._draft = null;
    this._err = null;
    if (m !== mode) this._select(m);
    else this._render();
  }

  _select(option) {
    return this._hass.callService('input_select', 'select_option', { entity_id: this._cfg.entity, option }).catch((err) => {
      alert(`Couldn't change the heating mode: ${err.message || err}`);
    });
  }

  async _startHoliday() {
    const d = this._draft;
    const at = d && d.date && d.time ? new Date(`${d.date}T${d.time}`) : null;
    if (!at || isNaN(at)) {
      this._err = 'Pick the date and time you’ll be back.';
      return this._render();
    }
    if (at <= new Date()) {
      this._err = 'Pick a return time in the future.';
      return this._render();
    }
    try {
      await this._hass.callService('input_datetime', 'set_datetime', {
        entity_id: this._cfg.holiday_until,
        datetime: `${d.date} ${d.time.slice(0, 5)}:00`,
      });
      if (this._mode() !== 'Holiday') await this._select('Holiday');
      this._holOpen = false;
      this._draft = null;
      this._render();
    } catch (err) {
      this._err = `Couldn't start the holiday: ${err.message || err}`;
      this._render();
    }
  }
}

const MODE_CSS = `
  ha-card { border: 2px solid var(--mc); }
  .mrow { display: flex; align-items: center; gap: 14px; }
  .mic { width: 52px; height: 52px; border-radius: 26px; flex: none; display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, var(--mc) 16%, transparent); color: var(--mc); }
  svg.big { width: 28px; height: 28px; }
  .mname { font-size: 24px; font-weight: 500; color: var(--mc); line-height: 1.2; }
  .msub { font-size: 13px; margin-top: 2px; }
  .mbtns { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .mb { height: 40px; border-radius: 20px; border: 1px solid var(--hc-line); background: transparent; font-size: 14px; color: var(--secondary-text-color); }
  .mb.on { border-color: var(--mc); color: var(--mc); background: color-mix(in srgb, var(--mc) 14%, transparent); font-weight: 500; }
  .mb.pend { border: 1px dashed var(--mc); color: var(--mc); }
  .hol { display: flex; flex-direction: column; gap: 8px; background: var(--hc-panel); border-radius: 12px; padding: 12px; }
  .hrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14px; }
  .hrow input { font: inherit; color: var(--primary-text-color); background: var(--ha-card-background, var(--card-background-color)); border: 1px solid var(--hc-line); border-radius: 8px; height: 36px; padding: 0 8px; color-scheme: light dark; }
  .hhint { font-size: 12px; }
  .herr { font-size: 13px; color: var(--error-color, #db4437); }
  .hbtns { display: flex; gap: 8px; justify-content: flex-end; }
  .hc { height: 36px; padding: 0 16px; border-radius: 18px; border: 1px solid var(--hc-line); background: transparent; font-size: 14px; }
  .hs { height: 36px; padding: 0 18px; border-radius: 18px; border: 0; background: var(--mc); color: #fff; font-weight: 500; font-size: 14px; }
  .hol .hs { background: ${MODE_COLOR.Holiday}; }
`;

if (!customElements.get('heating-mode-card')) customElements.define('heating-mode-card', HeatingModeCard);
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === 'heating-mode-card')) {
  window.customCards.push({
    type: 'heating-mode-card',
    name: 'Heating mode',
    description: 'Shows and sets the heating mode (Home, Away, Holiday), with a return time for Holiday.',
  });
}

/* ------------------------------------------------------------------ */
/* Attention badge: Home Assistant repairs / devices waiting to be added */
/* ------------------------------------------------------------------ */

// Neither count is an entity, so a normal badge can't show them. This badge
// reads them live over the websocket (admin users only) and hides itself at 0,
// the same way a built-in badge with a visibility condition does.
const ATTENTION_KINDS = {
  repairs: { name: 'Repairs', icon: 'mdi:wrench-outline', color: 'amber', path: '/config/repairs' },
  discovered: { name: 'New devices', icon: 'mdi:devices', color: 'blue', path: '/config/integrations/dashboard' },
};
// Config flows that aren't "found on the network, waiting to be added".
const NOT_DISCOVERY = ['user', 'ignore', 'reauth', 'reconfigure', 'import'];

class AttentionBadge extends HTMLElement {
  constructor() {
    super();
    this.connectedWhileHidden = true; // hui-badge keeps us in the DOM, so the subscription survives
    this._count = 0;
    this._restart = false;
  }

  setConfig(config) {
    if (!config || !ATTENTION_KINDS[config.kind]) throw new Error("attention-badge: kind must be 'repairs' or 'discovered'");
    // Hidden until there's something to show. Not in the constructor: a custom
    // element made with createElement may not set attributes there.
    if (!this._config) this.hidden = true;
    const changed = this._config && this._config.kind !== config.kind;
    this._config = config;
    if (changed) this._subscribe();
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (this._conn !== hass.connection) {
      this._conn = hass.connection;
      this._subscribe();
    }
  }

  connectedCallback() {
    if (this._hass && !this._unsub) this._subscribe();
  }

  disconnectedCallback() {
    this._unsubscribe();
  }

  _unsubscribe() {
    if (this._unsub) {
      try { this._unsub(); } catch (e) { /* connection already gone */ }
    }
    this._unsub = null;
  }

  async _subscribe() {
    this._unsubscribe();
    const hass = this._hass;
    if (!hass || !this._config) return;
    if (!hass.user || !hass.user.is_admin) return this._set(0); // only admins can read these
    const conn = hass.connection;
    const token = (this._token = {});
    try {
      let unsub;
      if (this._config.kind === 'discovered') {
        const flows = new Map();
        unsub = await conn.subscribeMessage((msgs) => {
          for (const m of msgs) {
            if (m.type === 'removed') flows.delete(m.flow_id);
            else if (m.flow) flows.set(m.flow_id, m.flow);
          }
          const n = [...flows.values()].filter((f) => !NOT_DISCOVERY.includes(f.context && f.context.source)).length;
          this._set(n);
        }, { type: 'config_entries/flow/subscribe' });
      } else {
        const load = async () => {
          const r = await conn.sendMessagePromise({ type: 'repairs/list_issues' });
          const issues = (r.issues || []).filter((i) => !i.ignored);
          this._restart = issues.some((i) => /restart/i.test(`${i.issue_id} ${i.translation_key || ''}`));
          this._set(issues.length);
        };
        await load();
        unsub = await conn.subscribeEvents(() => load().catch(() => {}), 'repairs_issue_registry_updated');
      }
      if (token !== this._token) unsub(); // superseded while we were waiting
      else this._unsub = unsub;
    } catch (e) {
      this._set(0);
    }
  }

  _set(n) {
    this._count = n;
    this._render();
    const hide = !(n > 0);
    if (this.hidden !== hide) {
      this.hidden = hide;
      this.dispatchEvent(new Event('badge-visibility-changed'));
    }
  }

  _render() {
    if (!this._config) return;
    const kind = ATTENTION_KINDS[this._config.kind];
    const restart = this._config.kind === 'repairs' && this._restart;
    if (!this._badge) {
      const root = this.attachShadow({ mode: 'open' });
      this._badge = document.createElement('ha-badge');
      this._badge.type = 'button';
      this._badge.classList.add('active');
      this._icon = document.createElement('ha-icon');
      this._icon.slot = 'icon';
      this._text = document.createElement('span');
      this._badge.append(this._icon, this._text);
      this._badge.addEventListener('click', () => navigate(this._config.path || ATTENTION_KINDS[this._config.kind].path));
      root.append(this._badge);
    }
    const color = this._config.color || kind.color;
    this._badge.style.setProperty('--badge-color', color.startsWith('#') || color.startsWith('var(') ? color : `var(--${color}-color)`);
    this._badge.label = this._config.name || (restart ? 'Restart needed' : kind.name);
    this._icon.icon = this._config.icon || (restart ? 'mdi:restart-alert' : kind.icon);
    this._text.textContent = String(this._count);
  }

  static getStubConfig() {
    return { kind: 'repairs' };
  }
}

if (!customElements.get('attention-badge')) customElements.define('attention-badge', AttentionBadge);
window.customBadges = window.customBadges || [];
if (!window.customBadges.some((b) => b.type === 'attention-badge')) {
  window.customBadges.push({
    type: 'attention-badge',
    name: 'Attention',
    description: 'Shows Home Assistant repairs (e.g. restart needed) or devices waiting to be added; hidden when there are none.',
  });
}

/* ------------------------------------------------------------------ */
/* Openings badge: open windows (or doors), with a list of them        */
/* ------------------------------------------------------------------ */

// items: [{entity, name, room, label?, thermostat?, delay?, heating_name?}]
// `label` is what the badge says when only that one is open (default "Room name").
// `thermostat` (with `delay`, minutes) adds "Heating paused" / "pauses in m:ss" to
// that room in the list, for a thermostat that pauses while a window is open.
const OPEN_KINDS = { window: { icon: 'mdi:window-open-variant', svg: 'window', shut: 'windowShut' }, door: { icon: 'mdi:door-open', svg: 'door', shut: 'doorShut' } };
const cssColor = (c) => (!c ? 'var(--primary-color)' : c.startsWith('#') || c.startsWith('var(') ? c : `var(--${c}-color)`);

function openingItems(hass, cfg) {
  return (cfg.items || []).map((it) => {
    const st = hass.states[it.entity];
    const name = it.name || String((st && st.attributes.friendly_name) || it.entity).replace(/ Contact Sensor.*$/, '');
    return {
      ...it,
      name,
      label: it.label || (it.room ? `${it.room} ${lcFirst(name)}` : name),
      open: !!st && st.state === 'on',
      since: st ? new Date(st.last_changed).getTime() : null,
    };
  });
}

class OpeningsBadge extends HTMLElement {
  constructor() {
    super();
    this.connectedWhileHidden = true;
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.items) || !config.items.length) throw new Error('openings-badge: items is required');
    if (!this._config) this.hidden = true;
    this._config = config;
    this._render();
  }

  set hass(hass) {
    const old = this._hass;
    this._hass = hass;
    if (this._dlg) this._dlg.update(hass);
    if (old && !this._config.items.some((i) => old.states[i.entity] !== hass.states[i.entity])) return;
    this._render();
  }

  _render() {
    if (!this._config || !this._hass) return;
    const kind = OPEN_KINDS[this._config.kind] || OPEN_KINDS.window;
    const open = openingItems(this._hass, this._config).filter((i) => i.open);
    if (!this._badge) {
      const root = this.attachShadow({ mode: 'open' });
      this._badge = document.createElement('ha-badge');
      this._badge.type = 'button';
      this._badge.classList.add('active');
      this._icon = document.createElement('ha-icon');
      this._icon.slot = 'icon';
      this._text = document.createElement('span');
      this._badge.append(this._icon, this._text);
      this._badge.addEventListener('click', () => this._openList());
      root.append(this._badge);
    }
    this._badge.style.setProperty('--badge-color', cssColor(this._config.color));
    this._badge.label = this._config.name || 'Open';
    this._icon.icon = this._config.icon || kind.icon;
    this._text.textContent = open.length === 1 ? open[0].label : `${open.length} open`;
    const hide = open.length === 0;
    if (this.hidden !== hide) {
      this.hidden = hide;
      this.dispatchEvent(new Event('badge-visibility-changed'));
    }
  }

  _openList() {
    if (this._dlg) return;
    const d = document.createElement('openings-dialog');
    this._dlg = d;
    d.addEventListener('closed', () => (this._dlg = null));
    d.show(this._hass, this._config);
  }

  static getStubConfig() {
    return { name: 'Windows', kind: 'window', color: '#5bbcf0', items: [] };
  }
}

class OpeningsDialog extends HTMLElement {
  show(hass, cfg) {
    this._hass = hass;
    this._cfg = cfg;
    const plural = (cfg.name || 'Windows').toLowerCase();
    this._words = [plural.replace(/s$/, ''), plural];
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${GRAPH_CSS}${OPEN_CSS}</style>
      <div class="scrim"></div>
      <div class="sheet" role="dialog" aria-modal="true" style="--oc:${cssColor(cfg.color)}">
        <div class="top"><div class="ttl"></div><button class="x" aria-label="Close">${icon('close')}</button></div>
        <div class="body"></div>
      </div>`;
    const r = this.shadowRoot;
    r.querySelector('.scrim').addEventListener('click', () => this.close());
    r.querySelector('.x').addEventListener('click', () => this.close());
    this._onKey = (e) => e.key === 'Escape' && this.close();
    document.addEventListener('keydown', this._onKey);
    document.body.appendChild(this);
    this._tick = setInterval(() => this._render(), 1000);
    this._render();
    r.querySelector('.x').focus();
  }

  update(hass) {
    this._hass = hass;
  }

  close() {
    clearInterval(this._tick);
    document.removeEventListener('keydown', this._onKey);
    this.remove();
    this.dispatchEvent(new Event('closed'));
  }

  _render() {
    const r = this.shadowRoot;
    const hass = this._hass;
    const kind = OPEN_KINDS[this._cfg.kind] || OPEN_KINDS.window;
    const items = openingItems(hass, this._cfg);
    const open = items.filter((i) => i.open);
    const shut = items.filter((i) => !i.open);
    const now = Date.now();
    const [one, many] = this._words;
    r.querySelector('.ttl').textContent = open.length ? `${open.length} ${open.length === 1 ? one : many} open` : `${this._cfg.name || 'Windows'}`;
    r.querySelector('[role=dialog]').setAttribute('aria-label', r.querySelector('.ttl').textContent);

    // Heating note per thermostat: paused, or counting down to the pause from the
    // first of its windows to open (across every list item that names it).
    const heatNote = (therm, delay, heatName) => {
      const s = therm && hass.states[therm];
      if (!s || s.state !== 'heat') return '';
      const a = s.attributes;
      const label = heatName ? `${heatName} heating` : 'Heating';
      if (a.window_open === true || a.heating_blocked_by === 'window')
        return `<span class="heat paused">${icon('pause')}${esc(label)} paused</span>`;
      const opened = open.filter((i) => i.thermostat === therm).map((i) => i.since);
      if (!opened.length) return '';
      const at = Math.min(...opened) + (Number(delay) || 0) * 60000;
      if (at <= now) return ''; // past the delay but not paused: nothing useful to say
      return `<span class="heat soon">${icon('pause')}${esc(label)} pauses in ${mss(at - now)}</span>`;
    };

    let body = '';
    if (!open.length) body = `<div class="allshut">${icon('check')}<span>Everything is shut</span></div>`;
    else {
      const rooms = [...new Set(open.map((i) => i.room || ''))];
      body = rooms
        .map((room) => {
          const inRoom = open.filter((i) => (i.room || '') === room);
          const t = inRoom.find((i) => i.thermostat);
          const note = t ? heatNote(t.thermostat, t.delay, t.heating_name) : '';
          const rows = inRoom
            .map((i) => {
              const ms = i.since === null ? 0 : now - i.since;
              return `<div class="orow ${ms >= 3600000 ? 'old' : ''}"><span class="ri">${icon(kind.svg)}</span>
                <span class="rn"><b>${esc(i.name)}</b><span>Open</span></span><span class="since">${minsText(ms)}</span></div>`;
            })
            .join('');
          return `<div class="room">${room || note ? `<div class="room-h"><span>${esc(room)}</span>${note}</div>` : ''}${rows}</div>`;
        })
        .join('');
    }
    // Keep the "closed" section open/closed across the once-a-second redraw.
    const was = r.querySelector('details.closed');
    const openState = was ? was.open : !open.length;
    const closed = shut.length
      ? `<details class="closed"${openState ? ' open' : ''}><summary>${icon('chev')}${shut.length} closed</summary>
          <div class="clist">${shut.map((i) => `<span class="cpill">${icon(kind.shut)}${esc(i.label)}</span>`).join('')}</div></details>`
      : '';
    r.querySelector('.body').innerHTML = body + closed;
  }
}

const OPEN_CSS = `
  .sheet { gap: 14px; }
  .body { display: flex; flex-direction: column; gap: 14px; }
  .room { display: flex; flex-direction: column; gap: 6px; }
  .room-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--secondary-text-color); letter-spacing: .03em; text-transform: uppercase; padding: 0 2px; min-height: 18px; }
  .heat { text-transform: none; letter-spacing: 0; font-size: 11px; font-weight: 500; padding: 1px 8px; border-radius: 8px; display: inline-flex; align-items: center; gap: 4px; font-variant-numeric: tabular-nums; }
  .heat svg { width: 12px; height: 12px; }
  .heat.paused { background: var(--hc-air); color: var(--hc-on-air); }
  .heat.soon { color: var(--hc-air); background: color-mix(in srgb, var(--hc-air) 14%, transparent); }
  .orow { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 12px; background: var(--hc-panel); }
  .ri { width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; flex: none; background: color-mix(in srgb, var(--oc) 18%, transparent); color: var(--oc); }
  .ri svg { width: 18px; height: 18px; }
  .rn { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .rn b { font-weight: 500; }
  .rn span { font-size: 12px; color: var(--secondary-text-color); }
  .since { font-variant-numeric: tabular-nums; color: var(--oc); font-weight: 500; font-size: 13px; white-space: nowrap; }
  .orow.old .since { color: var(--warning-color, #ff9800); }
  .closed summary { cursor: pointer; color: var(--secondary-text-color); font-size: 13px; padding: 6px 2px; list-style: none; display: flex; align-items: center; gap: 6px; }
  .closed summary::-webkit-details-marker { display: none; }
  .closed summary svg { width: 16px; height: 16px; transition: transform .2s; }
  .closed[open] summary svg { transform: rotate(90deg); }
  .clist { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 4px; }
  .cpill { font-size: 12px; padding: 4px 10px; border-radius: 10px; background: var(--hc-panel); color: var(--secondary-text-color); display: inline-flex; gap: 5px; align-items: center; }
  .cpill svg { width: 13px; height: 13px; }
  .allshut { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 16px 0 4px; color: var(--secondary-text-color); }
  .allshut svg { width: 36px; height: 36px; color: var(--success-color, #43a047); }
  @media (prefers-reduced-motion: reduce) { .closed summary svg { transition: none; } }
`;

if (!customElements.get('openings-badge')) customElements.define('openings-badge', OpeningsBadge);
if (!customElements.get('openings-dialog')) customElements.define('openings-dialog', OpeningsDialog);
window.customBadges = window.customBadges || [];
if (!window.customBadges.some((b) => b.type === 'openings-badge')) {
  window.customBadges.push({
    type: 'openings-badge',
    name: 'Open windows or doors',
    description: 'Shows which windows (or doors) are open, hidden when none are; tapping lists them by room.',
  });
}

/* ======================================================================
 * Hold button: a tile you press and hold to run something (e.g. unlock a door)
 * ==================================================================== */

// The tile fills up while it's held; letting go early (or scrolling) does nothing.
// `last` (an event entity with an `actor`, e.g. UniFi Access) and the entity's own
// last press (with the person who pressed it) give the "Michal unlocked 08:41" line.
const HOLD_SERVICE = { button: 'press', input_button: 'press', script: 'turn_on', scene: 'turn_on', lock: 'unlock' };

function agoText(d, now = new Date()) {
  const a = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((b - a) / 86400000);
  if (diff === 0) return clock(d);
  if (diff === 1) return `yesterday ${clock(d)}`;
  if (diff < 7) return `${SHORT[dayIdx(d)]} ${clock(d)}`;
  return `${d.getDate()} ${MONTH[d.getMonth()]}`;
}

// Cubic Bézier easing, the same as CSS cubic-bezier(x1, y1, x2, y2).
function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t;
  const sy = (t) => ((ay * t + by) * t + cy) * t;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    let t = x;
    for (let i = 0; i < 32; i++) {
      t = (lo + hi) / 2;
      if (sx(t) < x) lo = t;
      else hi = t;
    }
    return sy(t);
  };
}

// The house style for hold buttons (Michal, 2026-12-03): a ring drawn round the
// icon, on a strongly smoothed curve (ease-in-out at 200%), held for 1.5 s.
// Since 2026-12-07 the ring takes the whole hold, with no solid fill inside it,
// and the tile turns green the moment the ring closes (Michal's choice).
const HOLD_DEFAULTS = { hold: 1.5, fill: 'ring', curve: [0.97, 0, 0.03, 1], effect: 1 };
const HOLD_CURVES = { linear: [0, 0, 1, 1], smooth: [0.65, 0, 0.35, 1], 'quick-start': [0.22, 0.8, 0.36, 1], 'build-up': [0.55, 0, 0.9, 0.45] };
const HOLD_DRAIN = cubicBezier(0.2, 0.7, 0.3, 1);
const RING_C = 2 * Math.PI * 20; // the ring's circumference (r = 20 in a 44 box)

class HoldButtonCard extends HTMLElement {
  static getStubConfig() {
    return { entity: '', name: '' };
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error('Set "entity" (a button, script, scene or lock)');
    this._cfg = { ...HOLD_DEFAULTS, verb: 'pressed', hint: 'Hold to press', done: 'Done', color: 'amber', ...config };
    const cv = this._cfg.curve;
    const pts = Array.isArray(cv) && cv.length === 4 ? cv.map(Number) : HOLD_CURVES[cv] || HOLD_DEFAULTS.curve;
    this._ease = cubicBezier(...pts);
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this._built = false;
    if (this._hass) this._build();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) this._build();
    else this._status();
  }

  getCardSize() {
    return 1;
  }

  getGridOptions() {
    return { columns: 6, rows: 1, min_columns: 4, min_rows: 1 };
  }

  connectedCallback() {
    // The status line picks its short form by measuring, which needs the tile laid out.
    requestAnimationFrame(() => this._status());
  }

  disconnectedCallback() {
    this._cancel(true);
    clearTimeout(this._msgT);
    cancelAnimationFrame(this._drainRaf);
  }

  _build() {
    if (!this._hass || !this._cfg || !this.shadowRoot) return;
    const c = this._cfg;
    const st = this._hass.states[c.entity];
    const name = c.name || (st && st.attributes.friendly_name) || c.entity;
    this._icon = c.icon || (st && st.attributes.icon) || 'mdi:gesture-tap-hold';
    const ring = c.fill !== 'sweep';
    const fx = Math.max(0.25, Number(c.effect) || 1);
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${HOLD_CSS}</style>
      <ha-card class="${ring ? 'ringstyle' : 'sweepstyle'}" tabindex="0" role="button" aria-label="${esc(`${name}: ${c.hint}`)}"
        style="--hb-base:${cssColor(c.color)};--hb-fx:${fx}">
        ${ring ? '' : '<span class="fill"></span>'}
        <span class="ic">
          ${ring ? `<span class="rfill"></span><svg class="ring" viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="20" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${RING_C.toFixed(2)}"/></svg>` : ''}
          <ha-icon icon="${esc(this._icon)}"></ha-icon>
        </span>
        <span class="tx"><span class="nm">${esc(name)}</span><span class="st"></span></span>
      </ha-card>`;
    this._built = true;
    const card = this.shadowRoot.querySelector('ha-card');
    this._card = card;
    this._fill = card.querySelector('.fill');
    this._rfill = card.querySelector('.rfill');
    this._circle = card.querySelector('.ring circle');
    this._haIcon = card.querySelector('ha-icon');
    this._st = card.querySelector('.st');
    this._p = 0;
    // iOS treats a finger held still as the start of a scroll or a long press and
    // cancels the pointer, so the tile takes the touch itself (touch-action: none
    // and preventDefault on touchstart). A finger that moves more than 12 px stops it.
    card.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    card.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this._x = e.clientX;
      this._y = e.clientY;
      try {
        card.setPointerCapture(e.pointerId);
      } catch (err) {
        /* not supported */
      }
      this._start();
    });
    card.addEventListener('pointermove', (e) => {
      if (this._timer && Math.hypot(e.clientX - this._x, e.clientY - this._y) > 12) this._cancel(true);
    });
    // Only letting go early shows the hint; moving away or a cancel just stops.
    card.addEventListener('pointerup', () => this._cancel());
    card.addEventListener('pointercancel', () => this._cancel(true));
    card.addEventListener('lostpointercapture', () => this._cancel(true));
    card.addEventListener('contextmenu', (e) => e.preventDefault());
    card.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
        e.preventDefault();
        this._start();
      }
    });
    card.addEventListener('keyup', (e) => {
      if (e.key === 'Enter' || e.key === ' ') this._cancel();
    });
    this._status();
  }

  // Progress 0..1 (already eased). Ring: the ring draws round the icon over the whole
  // hold; f (0..1) is the icon's solid circle, only filled once the hold is done.
  // Sweep: the tile fills from the left.
  _draw(p, f = 0) {
    this._p = p;
    this._f = f;
    if (this._fill) {
      this._fill.style.transform = `scaleX(${p})`;
      return;
    }
    this._circle.setAttribute('stroke-dashoffset', (RING_C * (1 - p)).toFixed(2));
    this._circle.style.opacity = p > 0.001 ? '1' : '0';
    this._rfill.style.transform = `scale(${f})`;
    this._card.classList.toggle('full', f > 0.6);
  }

  // Back to empty, smoothly (letting go early, or after the result has been shown).
  _drain(ms = 260, then) {
    cancelAnimationFrame(this._drainRaf);
    const from = this._p;
    const fromF = this._f || 0;
    const t0 = performance.now();
    const step = (now) => {
      const x = Math.min(1, (now - t0) / ms);
      const k = 1 - HOLD_DRAIN(x);
      this._draw(from * k, fromF * k);
      if (x < 1) this._drainRaf = requestAnimationFrame(step);
      else if (then) then();
    };
    this._drainRaf = requestAnimationFrame(step);
  }

  _start() {
    if (this._timer || this._busy) return;
    cancelAnimationFrame(this._drainRaf);
    clearTimeout(this._msgT);
    this._msg = null;
    this._card.classList.remove('done', 'err');
    this._haIcon.setAttribute('icon', this._icon);
    const ms = Math.max(300, Number(this._cfg.hold) * 1000 || 1500);
    this._card.classList.add('holding');
    this._st.textContent = 'Keep holding…';
    window.dispatchEvent(new CustomEvent('haptic', { detail: 'light' }));
    // Drawn frame by frame on the easing curve; a plain timer decides when the hold
    // is complete. A hold that starts while it's still draining carries on from there.
    const t0 = performance.now();
    const from = this._p;
    const fromF = this._f || 0;
    const step = (now) => {
      if (!this._timer) return;
      const x = Math.min(1, (now - t0) / ms);
      this._draw(Math.max(from * (1 - x), this._ease(x)), fromF * (1 - Math.min(1, x * 4)));
      this._timer.raf = requestAnimationFrame(step);
    };
    this._timer = {
      raf: requestAnimationFrame(step),
      to: setTimeout(() => {
        cancelAnimationFrame(this._timer.raf);
        this._timer = null;
        this._card.classList.remove('holding');
        this._draw(1, 1);
        this._run();
      }, ms),
    };
  }

  _cancel(silent) {
    if (!this._timer) return;
    cancelAnimationFrame(this._timer.raf);
    clearTimeout(this._timer.to);
    this._timer = null;
    this._card.classList.remove('holding');
    this._drain();
    if (!silent) this._flash(this._cfg.hint, null, 2000);
    else this._status();
  }

  async _run() {
    const c = this._cfg;
    const [domain] = c.entity.split('.');
    const [d, s] = (c.action || `${domain}.${HOLD_SERVICE[domain] || 'turn_on'}`).split('.');
    const pop = () => {
      this._card.classList.add('pop');
      setTimeout(() => this._card.classList.remove('pop'), 180);
    };
    // Green, with the tick, the pop and the success tap, the moment the hold is done,
    // in the same instant the action is sent, without waiting for Home Assistant's
    // reply. If the reply says it failed, it turns red with the reason.
    this._busy = true;
    this._card.classList.remove('err');
    this._card.classList.add('done');
    this._haIcon.setAttribute('icon', 'mdi:check');
    this._st.textContent = `${c.done} just now`;
    window.dispatchEvent(new CustomEvent('haptic', { detail: 'success' }));
    pop();
    let error = null;
    try {
      await this._hass.callService(d, s, { ...(c.data || {}), entity_id: c.entity });
    } catch (err) {
      error = err;
    }
    this._busy = false;
    if (error) {
      window.dispatchEvent(new CustomEvent('haptic', { detail: 'failure' }));
      pop();
      this._haIcon.setAttribute('icon', this._icon);
      this._drain(300);
      this._flash(`Didn't work: ${error.message || error}`, 'err', 10000);
    } else {
      this._haIcon.setAttribute('icon', 'mdi:check');
      this._flash(`${c.done} just now`, 'done', 6000, () => {
        this._haIcon.setAttribute('icon', this._icon);
        this._drain(300);
      });
    }
  }

  // A message for a few seconds, then back to the usual status line.
  _flash(text, cls, ms, then) {
    clearTimeout(this._msgT);
    this._msg = { text, cls };
    this._status();
    this._msgT = setTimeout(() => {
      this._msg = null;
      this._status();
      if (then) then();
    }, ms);
  }

  _last() {
    const c = this._cfg;
    const h = this._hass;
    const found = [];
    const ev = c.last && h.states[c.last];
    if (ev && ev.attributes.actor && !/denied/i.test(ev.attributes.event_type || '')) {
      const at = new Date(ev.state);
      if (!isNaN(at)) found.push({ at, who: String(ev.attributes.actor).split(' ')[0] });
    }
    const st = h.states[c.entity];
    const pressed = st && new Date(st.state);
    if (pressed && !isNaN(pressed)) {
      const uid = st.context && st.context.user_id;
      const person = uid && Object.values(h.states).find((p) => p.entity_id.startsWith('person.') && p.attributes.user_id === uid);
      const who = person ? String(person.attributes.friendly_name).split(' ')[0] : null;
      // A press shows up in the access log a moment later, under the integration's name.
      const echo = found[0] && Math.abs(found[0].at - pressed) < 60000;
      if (echo) found[0] = { at: pressed, who: who || found[0].who };
      else found.push({ at: pressed, who });
    }
    return found.sort((a, b) => b.at - a.at)[0] || null;
  }

  _status() {
    if (!this._built || this._timer || this._busy) return;
    const c = this._cfg;
    this._card.classList.toggle('done', !!this._msg && this._msg.cls === 'done');
    this._card.classList.toggle('err', !!this._msg && this._msg.cls === 'err');
    let text;
    let short = null;
    if (this._msg) text = this._msg.text;
    else {
      const st = this._hass.states[c.entity];
      // Who unlocked it last is opt-in: at rest the tile says what to do.
      const last = c.show_last ? this._last() : null;
      if (!st || st.state === 'unavailable') text = 'Unavailable';
      else if (last) {
        const t = agoText(last.at);
        text = `${last.who ? `${last.who} ${c.verb}` : `${c.verb.charAt(0).toUpperCase()}${c.verb.slice(1)}`} ${t}`;
        // On a narrow tile: "Michal · 08:41"
        if (last.who) short = `${last.who} · ${t}`;
      } else text = c.hint;
    }
    this._st.textContent = text;
    if (short && this._st.scrollWidth > this._st.clientWidth) this._st.textContent = short;
  }
}

const HOLD_CSS = `
  :host { display: block; height: 100%; }
  ha-card {
    height: 100%; min-height: 56px; box-sizing: border-box; padding: 0 10px; flex-direction: row; align-items: center; gap: 10px;
    position: relative; overflow: hidden; cursor: pointer; outline: none; --hb: var(--hb-base);
    user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; touch-action: none; -webkit-tap-highlight-color: transparent;
    transition: transform .18s ease-out, border-color .2s;
  }
  ha-card.pop { transform: scale(calc(1 + 0.04 * var(--hb-fx, 1))); }
  ha-card.holding { border-color: var(--hb); }
  ha-card.holding .st { color: var(--hb); font-weight: 500; }
  ha-card:focus-visible { box-shadow: 0 0 0 2px var(--hb); }
  ha-card.done { --hb: var(--success-color, #43a047); border-color: color-mix(in srgb, var(--hb) 70%, transparent); }
  ha-card.err { --hb: var(--error-color, #db4437); border-color: color-mix(in srgb, var(--hb) 70%, transparent); }
  .fill { position: absolute; inset: 0; background: color-mix(in srgb, var(--hb) min(calc(40% * var(--hb-fx, 1)), 100%), transparent); transform: scaleX(0); transform-origin: left; pointer-events: none; }
  .ic { width: 36px; height: 36px; border-radius: 50%; flex: none; display: grid; place-items: center; position: relative;
        background: color-mix(in srgb, var(--hb) 20%, transparent); color: var(--hb); --mdc-icon-size: 20px; }
  .ic ha-icon { position: relative; z-index: 1; transition: color .1s; }
  .rfill { position: absolute; inset: 0; border-radius: 50%; background: var(--hb); transform: scale(0); pointer-events: none; }
  .ring { position: absolute; inset: -4px; width: 44px; height: 44px; transform: rotate(-90deg); overflow: visible; pointer-events: none; }
  .ring circle { fill: none; stroke: var(--hb); stroke-width: calc(3px * var(--hb-fx, 1)); stroke-linecap: round; opacity: 0; }
  ha-card.full .ic ha-icon { color: var(--hc-on-heat, #1c1d20); }
  .tx { min-width: 0; display: flex; flex-direction: column; position: relative; }
  .nm { font-size: 14px; font-weight: 500; line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .st { font-size: 12px; line-height: 16px; color: var(--secondary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  ha-card.err .st { color: var(--error-color, #db4437); }
  @media (prefers-reduced-motion: reduce) { .fill { transition: none !important; } }
`;

if (!customElements.get('hold-button-card')) customElements.define('hold-button-card', HoldButtonCard);
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === 'hold-button-card')) {
  window.customCards.push({
    type: 'hold-button-card',
    name: 'Hold button',
    description: 'A tile you press and hold to run something, such as unlocking a door; a tap does nothing.',
  });
}

/* ------------------------------------------------------------------ */
/* Security: the Security tab card, the Home view tile and the badge   */
/* ------------------------------------------------------------------ */

// All three read the same config (entity IDs live in the dashboard, not here):
//   mode (input_select Disarmed/Away/Night), status (input_select Quiet/Warning/Alarm),
//   stage (input_select, "Shadow" = no chime or siren), armed_at (input_datetime),
//   trigger (input_text: what opened), warning_timer, siren_timer (timers),
//   arm_script, disarm_script (scripts taking mode/reason and reason).
// The tab card also takes: settings {...input_number / input_datetime / input_boolean},
// people [{entity, name, phone}], doors [{entity, name, floor: 'down' | 'up'}],
// front_door, unlock_event, last_activity, media [...], system [{entity, name, sub, kind}],
// settings_path, parts [status, checklist, doors, sources, system, log | settings].

const SEC_COL = { Disarmed: '#4caf50', Away: '#6fa8ff', Night: '#a48be0', Warning: '#f5b041', Alarm: '#ef5350', shadow: '#4db6ac', idle: '#8f8f8f' };
const SEC_ON = { Away: '#0d1a2b', Night: '#1b1430', Warning: '#1c1408', Alarm: '#ffffff' };
const SEC_SVG = {
  shield: '<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/>',
  shieldOk: '<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z"/>',
  away: '<path d="M13 4H6v16h7"/><path d="M16 8l4 4-4 4M20 12H10"/>',
  siren: '<path d="M7 18v-6a5 5 0 0 1 10 0v6"/><path d="M5 18h14v3H5z"/><path d="M12 3v2M4.2 6.2l1.4 1.4M19.8 6.2l-1.4 1.4"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.5"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
  pin: '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  wifi: '<path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r=".8" fill="currentColor"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/>',
  button: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
  bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
  tv: '<rect x="3" y="5" width="18" height="12" rx="1.5"/><path d="M8 21h8"/>',
  radio: '<circle cx="12" cy="12" r="2"/><path d="M8 8a5.5 5.5 0 0 0 0 8M16 8a5.5 5.5 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
  door: '<path d="M4 21h16"/><path d="M6 21V3h9v18"/><path d="M15 4l4 1.5V21"/>',
  doorShut: '<path d="M4 21h16"/><path d="M6 21V3h12v18"/><circle cx="15" cy="12" r=".6" fill="currentColor"/>',
  window: '<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M12 3v18"/><path d="M12 5l6.5 2.5v9L12 19"/>',
  windowShut: '<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M12 3v18M3 12h18"/>',
};
const secSvg = (n, cls = 'i') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${SEC_SVG[n] || ''}</svg>`;
const isDoorEnt = (e) => /door/.test(e);

function secState(hass, c) {
  const S = (e) => (e && hass.states[e]) || null;
  const val = (e) => (S(e) ? S(e).state : null);
  const mode = val(c.mode) || 'Disarmed';
  const status = val(c.status) || 'Quiet';
  const fin = (e) => {
    const s = S(e);
    return s && s.state === 'active' && s.attributes.finishes_at ? new Date(s.attributes.finishes_at).getTime() : null;
  };
  const armedAt = S(c.armed_at) && S(c.armed_at).attributes.timestamp ? S(c.armed_at).attributes.timestamp * 1000 : null;
  const modeSince = S(c.mode) ? new Date(S(c.mode).last_changed).getTime() : null;
  const statusSince = S(c.status) ? new Date(S(c.status).last_changed).getTime() : null;
  return {
    mode, status, stage: val(c.stage) || 'Shadow', shadow: (val(c.stage) || 'Shadow') === 'Shadow',
    armed: mode !== 'Disarmed', urgent: status === 'Warning' || status === 'Alarm',
    armedAt, modeSince, statusSince, trigger: val(c.trigger) || 'Something',
    warnEnd: fin(c.warning_timer), sirenEnd: fin(c.siren_timer),
  };
}

function secColor(st) {
  return st.status === 'Warning' ? SEC_COL.Warning : st.status === 'Alarm' ? SEC_COL.Alarm : SEC_COL[st.mode] || SEC_COL.Disarmed;
}

function sinceText(ms, now = Date.now()) {
  if (!ms) return '';
  const d = new Date(ms);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (ms >= today.getTime()) return clock(d);
  if (ms >= today.getTime() - 864e5) return `yesterday ${clock(d)}`;
  return `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })} ${clock(d)}`;
}

function mmss(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}:${pad(s % 60)}` : String(s);
}

function secCall(hass, script, data) {
  const [d, s] = String(script).split('.');
  return hass.callService(d, s, data);
}

const secs = (ms) => {
  const t = mmss(ms);
  return t.includes(':') ? t : `${t} s`;
};

const userName = (hass) => (hass.user && hass.user.name) || 'someone';

// Press-and-hold on any element with a ring circle inside: the house style (ring on
// the Smooth curve at 200%, 1.5 s). Calls done() when the hold completes.
function attachHold(el, done, ms = 1500) {
  const ease = cubicBezier(...HOLD_DEFAULTS.curve);
  const circle = el.querySelector('.hring circle');
  const label = el.querySelector('.hsub');
  const rest = label ? label.textContent : '';
  let t = null;
  let raf = 0;
  let x0 = 0;
  let y0 = 0;
  const draw = (p) => {
    if (circle) {
      circle.setAttribute('stroke-dashoffset', (RING_C * (1 - p)).toFixed(2));
      circle.style.opacity = p > 0.001 ? '1' : '0';
    }
  };
  const stop = (hint) => {
    if (!t) return;
    clearTimeout(t);
    cancelAnimationFrame(raf);
    t = null;
    el.classList.remove('holding');
    draw(0);
    if (label) label.textContent = hint ? 'Hold a moment longer' : rest;
    if (hint && label) setTimeout(() => { if (!t) label.textContent = rest; }, 1600);
  };
  el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || t || el.disabled) return;
    x0 = e.clientX;
    y0 = e.clientY;
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* not supported */ }
    el.classList.add('holding');
    if (label) label.textContent = 'Keep holding…';
    window.dispatchEvent(new CustomEvent('haptic', { detail: 'light' }));
    const t0 = performance.now();
    const step = (now) => {
      draw(ease(Math.min(1, (now - t0) / ms)));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    t = setTimeout(() => {
      cancelAnimationFrame(raf);
      t = null;
      draw(1);
      el.classList.remove('holding');
      window.dispatchEvent(new CustomEvent('haptic', { detail: 'success' }));
      if (label) label.textContent = '…';
      done();
    }, ms);
  });
  el.addEventListener('pointermove', (e) => { if (t && Math.hypot(e.clientX - x0, e.clientY - y0) > 12) stop(false); });
  el.addEventListener('pointerup', () => stop(true));
  el.addEventListener('pointercancel', () => stop(false));
  el.addEventListener('lostpointercapture', () => stop(false));
  el.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
      e.preventDefault();
      done();
    }
  });
}

const holdRing = (color) =>
  `<svg class="hring" viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="20" stroke="${color}" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${RING_C.toFixed(2)}"/></svg>`;

const SEC_CSS = `
  :host { display: block; }
  .stack { display: flex; flex-direction: column; gap: 12px; }
  ha-card { padding: 16px; display: flex; flex-direction: column; gap: 10px; }
  h2 { margin: 0; font-size: 16px; font-weight: 500; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  svg.i { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; flex: none; }
  svg.s { width: 16px; height: 16px; }
  .row { display: flex; align-items: center; gap: 12px; min-height: 44px; }
  .ic { width: 36px; height: 36px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex: none;
        background: color-mix(in srgb, var(--primary-text-color) 7%, transparent); color: var(--secondary-text-color); }
  .ic.warn { color: #f5b041; background: rgba(245,176,65,0.15); }
  .ic.bad { color: #ef5350; background: rgba(239,83,80,0.15); }
  .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .nm { font-size: 14px; }
  .b { font-weight: 500; }
  .sub { font-size: 12px; color: var(--secondary-text-color); line-height: 1.35; }
  .chip { font-size: 11px; line-height: 16px; padding: 2px 8px; border-radius: 999px; white-space: nowrap;
          background: color-mix(in srgb, var(--primary-text-color) 9%, transparent); color: var(--secondary-text-color); }
  .chip.ok { color: #4caf50; } .chip.warn { color: #f5b041; background: rgba(245,176,65,0.16); }
  .chip.bad { color: #ef5350; background: rgba(239,83,80,0.16); } .chip.on { color: var(--primary-text-color); }
  .grp { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--secondary-text-color); margin: 6px 0 0; }
  button { font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  /* status */
  .hero { display: flex; align-items: center; gap: 14px; }
  .badge { width: 56px; height: 56px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex: none; box-sizing: border-box; }
  .badge svg.i { width: 28px; height: 28px; }
  .title { margin: 0; font-size: 24px; font-weight: 500; }
  .gear { width: 44px; height: 44px; border-radius: 50%; border: 0; background: none; display: flex; align-items: center; justify-content: center; color: var(--secondary-text-color); }
  .bar { position: relative; height: 10px; border-radius: 5px; background: color-mix(in srgb, var(--primary-text-color) 9%, transparent); overflow: hidden; }
  .bar span { position: absolute; top: 0; bottom: 0; }
  .bar .now { width: 2px; top: -2px; bottom: -2px; background: var(--primary-text-color); }
  .ticks { display: flex; justify-content: space-between; font-size: 11px; color: var(--secondary-text-color); }
  .btns { display: flex; gap: 10px; }
  .hb { flex: 1; display: flex; align-items: center; gap: 10px; height: 64px; padding: 0 12px; border-radius: 12px; text-align: left;
        background: color-mix(in srgb, var(--primary-text-color) 5%, transparent); border: 1px solid var(--divider-color, rgba(127,127,127,0.25));
        user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; touch-action: none; }
  .hb.holding { border-color: var(--c); }
  .hb.holding .hsub { color: var(--c); font-weight: 500; }
  .hic { position: relative; width: 40px; height: 40px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex: none;
         background: color-mix(in srgb, var(--c) 16%, transparent); color: var(--c); }
  .hring { position: absolute; inset: -3px; width: 46px; height: 46px; transform: rotate(-90deg); pointer-events: none; overflow: visible; }
  .hring circle { fill: none; stroke-width: 3; stroke-linecap: round; opacity: 0; }
  .shadow { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border-radius: 10px; background: rgba(77,182,172,0.12); border: 1px solid rgba(77,182,172,0.35); }
  .shadow .sub { color: var(--primary-text-color); }
  .count { position: relative; width: 168px; height: 168px; align-self: center; }
  .count svg { width: 168px; height: 168px; transform: rotate(-90deg); }
  .count div { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .big { font-size: 52px; font-weight: 500; line-height: 1; font-variant-numeric: tabular-nums; }
  .act { height: 56px; border-radius: 12px; border: 0; font-size: 17px; font-weight: 500; }
  .act2 { height: 56px; border-radius: 12px; background: transparent; font-size: 15px; }
  .left { display: flex; align-items: baseline; justify-content: space-between; padding: 10px 12px; border-radius: 10px; background: rgba(239,83,80,0.14); }
  .step { display: flex; gap: 12px; align-items: flex-start; }
  .num { width: 24px; height: 24px; border-radius: 50%; flex: none; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 500; }
  /* log */
  .fl { display: flex; gap: 6px; flex-wrap: wrap; }
  .fc { font-size: 13px; height: 32px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--divider-color, rgba(127,127,127,0.3)); background: transparent; color: var(--primary-text-color); }
  .fc.on { background: var(--primary-text-color); color: var(--card-background-color, #1c1c1c); border-color: var(--primary-text-color); }
  .le { display: flex; gap: 12px; padding: 10px 0; border-top: 1px solid var(--divider-color, rgba(127,127,127,0.15)); }
  .lt { width: 64px; flex: none; display: flex; flex-direction: column; gap: 2px; font-variant-numeric: tabular-nums; }
  .dot { width: 10px; height: 10px; border-radius: 50%; margin-top: 4px; flex: none; }
  .more { align-self: flex-start; height: 36px; padding: 0 14px; border-radius: 18px; border: 1px solid var(--divider-color, rgba(127,127,127,0.3)); background: transparent; font-size: 13px; }
  /* settings */
  .srow { display: flex; align-items: center; gap: 10px; min-height: 52px; border-top: 1px solid var(--divider-color, rgba(127,127,127,0.15)); }
  .stp { width: 36px; height: 36px; border-radius: 50%; border: 1px solid var(--divider-color, rgba(127,127,127,0.35)); background: transparent; font-size: 18px; line-height: 1; display: flex; align-items: center; justify-content: center; }
  .stp:disabled { opacity: .35; cursor: default; }
  .val { min-width: 64px; text-align: center; font-size: 15px; font-variant-numeric: tabular-nums; }
  .seg { flex: 1; height: 40px; border-radius: 10px; border: 1px solid var(--divider-color, rgba(127,127,127,0.3)); background: transparent; font-size: 13px; }
  .seg.on { background: #4db6ac; border-color: #4db6ac; color: #0d1f1d; font-weight: 500; }
  .seg:disabled { opacity: .45; cursor: default; }
  .tg { width: 52px; height: 32px; border-radius: 16px; border: 0; position: relative; flex: none; background: color-mix(in srgb, var(--primary-text-color) 18%, transparent); }
  .tg.on { background: #4caf50; }
  .tg span { position: absolute; top: 4px; left: 4px; width: 24px; height: 24px; border-radius: 50%; background: #fff; transition: left .15s; }
  .tg.on span { left: 24px; }
`;

const SEC_PARTS = ['status', 'checklist', 'doors', 'sources', 'system', 'log'];

class SecurityCard extends HTMLElement {
  setConfig(config) {
    if (!config || !config.mode || !config.status) throw new Error('security-card: mode and status are required');
    this._cfg = { parts: SEC_PARTS, ...config };
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this._filter = this._filter || 'all';
    this._logN = this._logN || 12;
    this._sig = null;
    this._render(true);
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    const c = this._cfg;
    if (!c) return;
    const watch = [c.mode, c.status, c.trigger, c.warning_timer, c.siren_timer, c.stage, c.armed_at].map((e) => hass.states[e] && hass.states[e].last_updated).join('|');
    if (first || watch !== this._watch) {
      this._watch = watch;
      if (this._has('log')) this._loadLog();
      if (this._has('status')) this._loadToday();
    }
    this._render();
  }

  connectedCallback() {
    clearInterval(this._tick);
    this._tick = setInterval(() => {
      if (!this._hass) return;
      const st = secState(this._hass, this._cfg);
      if (st.urgent || this._has('checklist')) this._render();
    }, 1000);
    clearInterval(this._slow);
    this._slow = setInterval(() => {
      if (!this._hass) return;
      if (this._has('log')) this._loadLog();
      if (this._has('status')) this._loadToday();
    }, 120000);
  }

  disconnectedCallback() {
    clearInterval(this._tick);
    clearInterval(this._slow);
  }

  getCardSize() {
    return 12;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  _has(p) {
    return (this._cfg.parts || SEC_PARTS).includes(p);
  }

  async _loadLog() {
    const c = this._cfg;
    const start = new Date(Date.now() - (c.log_days || 3) * 864e5);
    try {
      const r = await this._hass.callWS({ type: 'logbook/get_events', start_time: start.toISOString(), end_time: new Date().toISOString(), entity_ids: [c.mode] });
      this._logRows = (r || []).filter((e) => e.message && !('state' in e)).map((e) => ({ when: e.when * 1000, text: e.message })).sort((a, b) => b.when - a.when);
    } catch (e) {
      this._logRows = [];
    }
    this._render(true);
  }

  async _loadToday() {
    const c = this._cfg;
    const mid = new Date();
    mid.setHours(0, 0, 0, 0);
    try {
      const r = await this._hass.callWS({ type: 'history/history_during_period', start_time: mid.toISOString(), end_time: new Date().toISOString(), entity_ids: [c.mode], minimal_response: true, no_attributes: true, include_start_time_state: true });
      this._today = ((r && r[c.mode]) || []).map((x) => ({ s: x.s, t: Math.max(mid.getTime(), (x.lc || x.lu) * 1000) }));
    } catch (e) {
      this._today = [];
    }
    this._render(true);
  }

  _render(force) {
    if (!this._hass || !this._cfg || !this.shadowRoot) return;
    if (this.shadowRoot.querySelector('.hb.holding')) return; // never redraw under a finger
    const parts = this._cfg.parts || SEC_PARTS;
    const html = parts.map((p) => (this[`_${p}`] ? this[`_${p}`]() : '')).join('');
    if (!force && html === this._last) return;
    this._last = html;
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${SEC_CSS}</style><div class="stack">${html}</div>`;
    this._wire();
  }

  _wire() {
    const root = this.shadowRoot;
    root.querySelectorAll('[data-hold]').forEach((el) => attachHold(el, () => this._act(el.dataset.hold)));
    root.querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', () => this._act(el.dataset.act, el.dataset)));
  }

  async _act(what, data = {}) {
    const c = this._cfg;
    const h = this._hass;
    const who = userName(h);
    const where = c.where || 'the Security tab';
    try {
      if (what === 'night') await secCall(h, c.arm_script, { mode: 'Night', reason: `Held on ${where} (${who}).` });
      else if (what === 'away') await secCall(h, c.arm_script, { mode: 'Away', reason: `Armed by hand on ${where} (${who}).` });
      else if (what === 'disarm') await secCall(h, c.disarm_script, { reason: `Held Disarm on ${where} (${who}).` });
      else if (what === 'stop') await secCall(h, c.disarm_script, { reason: `Disarm tapped on ${where} (${who}).` });
      else if (what === 'silence') await h.callService('timer', 'finish', { entity_id: c.siren_timer });
      else if (what === 'settings') navigate(c.settings_path || `${location.pathname.replace(/\/[^/]*$/, '')}/security-settings`);
      else if (what === 'filter') { this._filter = data.f; this._render(true); }
      else if (what === 'more') { this._logN += 20; this._render(true); }
      else if (what === 'num') {
        const s = h.states[data.e];
        if (!s) return;
        const a = s.attributes;
        const v = Math.min(Number(a.max), Math.max(Number(a.min), Number(s.state) + Number(data.d) * Number(a.step || 1)));
        await h.callService('input_number', 'set_value', { entity_id: data.e, value: v });
      } else if (what === 'time') {
        const s = h.states[data.e];
        if (!s) return;
        const m = (parseHM(s.state) + Number(data.d) * 15 + 1440) % 1440;
        await h.callService('input_datetime', 'set_datetime', { entity_id: data.e, time: `${hhmm(m)}:00` });
      } else if (what === 'toggle') await h.callService('input_boolean', 'toggle', { entity_id: data.e });
    } catch (e) {
      this._err = `Didn't work: ${e.message || e}`;
      this._render(true);
      setTimeout(() => { this._err = null; this._render(true); }, 6000);
    }
  }

  /* ---------- status ---------- */

  _todayBar(st) {
    const mid = new Date();
    mid.setHours(0, 0, 0, 0);
    const t0 = mid.getTime();
    const now = Date.now();
    const pts = (this._today || []).slice();
    if (!pts.length) pts.push({ s: st.mode, t: t0 });
    const segs = [];
    const tot = { Away: 0, Night: 0 };
    pts.forEach((p, i) => {
      const end = i + 1 < pts.length ? pts[i + 1].t : now;
      if (p.s === 'Away' || p.s === 'Night') {
        tot[p.s] += end - p.t;
        segs.push(`<span style="left:${((p.t - t0) / 864e3).toFixed(2)}%;width:${(((end - p.t) / 864e3) || 0).toFixed(2)}%;background:${SEC_COL[p.s]}"></span>`);
      }
    });
    const dur = (ms) => {
      const m = Math.round(ms / 60000);
      return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} m` : `${m} m`;
    };
    const sum = ['Away', 'Night'].filter((k) => tot[k] > 60000).map((k) => `${k} ${dur(tot[k])}`).join(' · ') || 'Disarmed all day';
    return `<div style="display:flex;flex-direction:column;gap:6px">
      <div class="sub" style="display:flex;justify-content:space-between"><span>Today</span><span>${esc(sum)}</span></div>
      <div class="bar">${segs.join('')}<span class="now" style="left:${((now - t0) / 864e3).toFixed(2)}%"></span></div>
      <div class="ticks"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div></div>`;
  }

  _status() {
    const h = this._hass;
    const c = this._cfg;
    const st = secState(h, c);
    const col = secColor(st);
    const err = this._err ? `<div class="sub" style="color:#ef5350">${esc(this._err)}</div>` : '';
    const shadow = st.shadow
      ? `<div class="shadow">${secSvg('eye', 'i s')}<div class="sub"><b>Shadow mode.</b> The siren and chime stay silent. Whenever they'd go off, both phones get a critical alert instead.</div></div>`
      : '';
    const people = (c.people || []).filter((p) => h.states[p.entity]);
    const home = people.filter((p) => h.states[p.entity].state === 'home').map((p) => p.name);
    const homeText = !people.length ? '' : home.length === people.length ? "You're both home" : home.length ? `${home.join(' and ')} is home` : "You're both out";
    if (st.status === 'Warning') {
      const total = Number((h.states[c.settings && c.settings[`${st.mode.toLowerCase()}_warning_time`]] || {}).state) || 20;
      const left = st.warnEnd ? st.warnEnd - Date.now() : 0;
      const C = 2 * Math.PI * 74;
      const off = C * (1 - clamp(left / (total * 1000), 0, 1));
      return `<ha-card style="border:1px solid ${col};text-align:center;gap:16px;align-items:center">
        <span class="chip warn">Warning · ${esc(st.mode)}</span>
        <div class="count"><svg viewBox="0 0 168 168" aria-hidden="true"><circle cx="84" cy="84" r="74" fill="none" stroke="rgba(245,176,65,0.18)" stroke-width="10"/>
          <circle cx="84" cy="84" r="74" fill="none" stroke="${col}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"/></svg>
          <div><span class="big">${mmss(left)}</span><span class="sub">${left >= 60000 ? 'minutes' : 'seconds'}</span></div></div>
        <div><div class="title" style="font-size:22px">${esc(st.trigger)} opened</div>
          <div class="sub" style="font-size:13px">${st.statusSince ? clock(new Date(st.statusSince)) : ""} · full alarm in ${secs(left)} unless disarmed</div></div>
        <button class="act" data-act="stop" style="align-self:stretch;background:${col};color:${SEC_ON.Warning}">Disarm</button>
        <div class="sub">One tap during a warning or alarm.</div>${shadow}${err}</ha-card>`;
    }
    if (st.status === 'Alarm') {
      const left = st.sirenEnd ? st.sirenEnd - Date.now() : 0;
      return `<ha-card style="border:1px solid ${col};gap:16px">
        <div class="hero"><div class="badge" style="background:${col};color:#fff;box-shadow:0 0 0 8px rgba(239,83,80,0.22)">${secSvg('siren')}</div>
          <div class="grow"><h1 class="title" style="font-weight:700">Alarm</h1><div class="sub" style="font-size:13px">${esc(st.trigger)} · not disarmed in time</div></div></div>
        <div class="left"><span class="nm">${st.shadow ? 'Siren would stop in' : 'Siren stops in'}</span><span style="font-size:22px;font-weight:500;font-variant-numeric:tabular-nums">${mmss(left)}</span></div>
        <div class="btns"><button class="act" data-act="stop" style="flex:1;background:${col};color:#fff">Disarm</button>
          <button class="act2" data-act="silence" style="flex:1;border:1px solid rgba(239,83,80,0.6);color:#ef7a77">Silence siren</button></div>
        <div class="sub">Silence ends the alarm but stays armed.</div>${shadow}${err}</ha-card>`;
    }
    let head;
    let btns;
    if (!st.armed) {
      head = `<div class="badge" style="border:3px solid ${col};color:${col}">${secSvg('shieldOk')}</div>
        <div class="grow"><h1 class="title">Disarmed</h1><div class="sub" style="font-size:13px">${esc([homeText, st.modeSince ? `since ${sinceText(st.modeSince)}` : ''].filter(Boolean).join(' · '))}</div></div>`;
      btns = `<div class="btns">
        <button class="hb" data-hold="night" style="--c:${SEC_COL.Night}" aria-label="Night: hold to arm"><span class="hic">${holdRing(SEC_COL.Night)}${secSvg('moon')}</span><span class="grow"><span class="nm b">Night</span><span class="sub hsub">Hold to arm</span></span></button>
        <button class="hb" data-hold="away" style="--c:${SEC_COL.Away}" aria-label="Away: hold to arm"><span class="hic">${holdRing(SEC_COL.Away)}${secSvg('away')}</span><span class="grow"><span class="nm b">Away</span><span class="sub hsub">Hold to arm now</span></span></button></div>`;
    } else {
      const sub = st.mode === 'Night' ? 'Downstairs armed' : homeText;
      head = `<div class="badge" style="background:${col};color:${SEC_ON[st.mode]}">${secSvg(st.mode === 'Night' ? 'moon' : 'shield')}</div>
        <div class="grow"><h1 class="title">${st.mode === 'Night' ? 'Night' : 'Armed · Away'}</h1><div class="sub" style="font-size:13px">${esc([sub, st.modeSince ? `since ${sinceText(st.modeSince)}` : ''].filter(Boolean).join(' · '))}</div></div>`;
      btns = `<button class="hb" data-hold="disarm" style="--c:${SEC_COL.Disarmed}" aria-label="Disarm: hold"><span class="hic">${holdRing(SEC_COL.Disarmed)}${secSvg('shield')}</span><span class="grow"><span class="nm b">Disarm</span><span class="sub hsub">Hold${st.mode === 'Away' ? ' · or just come home: it disarms by itself' : ''}</span></span></button>`;
    }
    const nightEnd = c.settings && h.states[c.settings.night_end] ? h.states[c.settings.night_end].state.slice(0, 5) : null;
    const note = st.mode === 'Night' && nightEnd ? `<div class="sub">Ends at ${nightEnd} at the latest, or as soon as one of you is up.</div>` : '';
    return `<ha-card style="gap:14px${st.armed ? `;border:1px solid color-mix(in srgb, ${col} 50%, transparent)` : ''}">
      <div class="hero">${head}<button class="gear" data-act="settings" aria-label="Security settings">${secSvg('gear')}</button></div>
      ${this._todayBar(st)}${note}${btns}${shadow}${err}</ha-card>`;
  }

  /* ---------- arming checklist / what's watched ---------- */

  _doorItems() {
    const h = this._hass;
    return (this._cfg.doors || []).map((d) => {
      const s = h.states[d.entity];
      return { ...d, open: !!s && s.state === 'on', off: !s || s.state === 'unavailable', since: s ? new Date(s.last_changed).getTime() : null };
    });
  }

  _checklist() {
    const h = this._hass;
    const c = this._cfg;
    const st = secState(h, c);
    const doors = this._doorItems();
    if (st.armed) {
      const watched = doors.filter((d) => st.mode === 'Away' || d.floor === 'down');
      const leftOut = watched.filter((d) => d.open && st.armedAt && d.since < st.armedAt);
      const opened = watched.filter((d) => d.open && !leftOut.includes(d));
      const free = st.mode === 'Night' ? doors.filter((d) => d.floor !== 'down') : [];
      const wt = (m) => Number((h.states[c.settings && c.settings[`${m}_warning_time`]] || {}).state) || 20;
      const m = st.mode.toLowerCase();
      const ws = Number((h.states[c.settings && c.settings[`${m}_warning_siren`]] || {}).state) || 0;
      const wc = Number((h.states[c.settings && c.settings[`${m}_warning_chime`]] || {}).state) || 0;
      const as = Number((h.states[c.settings && c.settings[`${m}_alarm_siren`]] || {}).state) || 100;
      const mins = Number((h.states[c.settings && c.settings.siren_minutes] || {}).state) || 10;
      const lights = h.states[c.settings && c.settings.alarm_lights] && h.states[c.settings.alarm_lights].state === 'on';
      const col = SEC_COL[st.mode];
      return `<ha-card><h2>Watching <span class="chip">${watched.length - leftOut.length} of ${watched.length}</span></h2>
        <div class="row"><span class="ic" style="color:${col};background:color-mix(in srgb, ${col} 16%, transparent)">${secSvg('doorShut')}</span>
          <span class="grow"><span class="nm">${st.mode === 'Night' ? `Downstairs, ${watched.length}` : `Every door and window, ${watched.length}`}</span><span class="sub">${opened.length ? `Open now: ${esc(opened.map((d) => d.name).join(', '))}` : leftOut.length === 1 ? `All shut except ${esc(leftOut[0].name)}, left out below` : leftOut.length ? `All shut except ${leftOut.length}, left out below` : 'All shut'}</span></span></div>
        ${leftOut.map((d) => `<div class="row"><span class="ic warn">${secSvg(isDoorEnt(d.entity) ? 'door' : 'window')}</span><span class="grow"><span class="nm">${esc(d.name)}</span><span class="sub" style="color:#f5b041">Left out: open when it armed. It joins as soon as it's shut.</span></span></div>`).join('')}
        ${free.length ? `<div class="row"><span class="ic">${secSvg('window')}</span><span class="grow"><span class="nm">Upstairs, ${free.length}</span><span class="sub">Not armed at night: free to open on a hot night</span></span><span class="chip">Not armed</span></div>` : ''}
        <h2 style="margin-top:8px">If something opens</h2>
        <div class="step"><span class="num" style="background:rgba(245,176,65,0.18);color:#f5b041">1</span><div class="grow"><span class="nm">Warning, ${wt(m)} s</span><span class="sub">${wc ? `Chime at ${wc}%` : 'No chime'}${ws ? `, siren at ${ws}%` : ', no siren'}, and a critical alert to both phones with Disarm.${st.shadow ? ' Shadow mode: the alert only.' : ''}</span></div></div>
        <div class="step"><span class="num" style="background:rgba(239,83,80,0.2);color:#ef7a77">2</span><div class="grow"><span class="nm">Alarm</span><span class="sub">Siren at ${as}%${lights ? ' and every light on' : ''}. The siren stops after ${mins} min.${st.shadow ? ' Shadow mode: a critical alert instead.' : ''}</span></div></div>
        <div class="step"><span class="num">3</span><div class="grow"><span class="nm">Stays armed</span><span class="sub">Anything still open is left out until it's shut.</span></div></div></ha-card>`;
    }
    // Disarmed: what Away is waiting for.
    const people = (c.people || []).filter((p) => h.states[p.entity]);
    const zoneOutSince = (() => {
      const z = h.states['zone.home'];
      return z && Number(z.state) === 0 ? new Date(z.last_changed).getTime() : null;
    })();
    const fd = h.states[c.front_door];
    const fdAt = fd ? new Date(fd.last_changed).getTime() : null;
    const la = h.states[c.last_activity];
    const laAt = la && la.attributes.timestamp ? la.attributes.timestamp * 1000 : 0;
    const onNow = (c.media || []).filter((e) => h.states[e] && !["off", "standby", "unavailable", "unknown"].includes(h.states[e].state)).concat((c.sonos || []).filter((e) => h.states[e] && h.states[e].state === "playing"));
    const openNow = doors.filter((d) => d.open);
    const armAfter = Number((h.states[c.settings && c.settings.arm_after] || {}).state) || 3;
    const row = (icon, name, sub, chip, cls = '', icls = '') =>
      `<div class="row"><span class="ic ${icls}">${secSvg(icon)}</span><span class="grow"><span class="nm">${esc(name)}</span><span class="sub">${esc(sub)}</span></span><span class="chip ${cls}">${esc(chip)}</span></div>`;
    const rows = people.map((p) => {
      const out = h.states[p.entity].state !== 'home';
      return row('phone', `${p.name} is out`, `${out ? 'Out' : 'Home'} · ${p.phone || 'phone'} (GPS)`, out ? 'Yes' : 'Not yet', out ? 'ok' : '');
    });
    const doorOk = zoneOutSince && fdAt && zoneOutSince - fdAt < 600000;
    rows.push(row('door', 'You left through the front door', fdAt ? `Last used ${sinceText(fdAt)} · must be in the 10 min before you're both out` : 'No reading', doorOk ? 'Yes' : 'Waiting', doorOk ? 'ok' : ''));
    const actOk = zoneOutSince ? laAt < zoneOutSince : null;
    rows.push(row('bulb', 'Nothing switched by hand since', laAt ? `Last switched by hand ${sinceText(laAt)}` : 'Nothing switched by hand yet', actOk ? 'Yes' : zoneOutSince ? 'No' : 'Waiting', actOk ? 'ok' : ''));
    const names = onNow.map((e) => (h.states[e].attributes.friendly_name || e));
    rows.push(row('tv', 'TV, PS5 and Sonos off', names.length ? `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} on` : 'All off', names.length ? 'Not yet' : 'Yes', names.length ? '' : 'ok'));
    rows.push(row(openNow.length ? 'window' : 'windowShut', 'Doors and windows shut', openNow.length ? `${openNow.map((d) => d.name).join(', ')} open: ${openNow.length > 1 ? 'they' : 'it'}'d be left out until shut` : 'All shut', openNow.length ? 'Left out' : 'Yes', openNow.length ? 'warn' : 'ok', openNow.length ? 'warn' : ''));
    return `<ha-card><h2>Arms Away by itself when…</h2>${rows.join('')}
      <div class="sub">Once you've both been out for ${armAfter} min with everything ticked, it arms and tells both phones. If the phones say you're out but something's missing, it asks instead.</div></ha-card>`;
  }

  /* ---------- doors and windows ---------- */

  _doors() {
    const h = this._hass;
    const st = secState(h, this._cfg);
    const doors = this._doorItems();
    const open = doors.filter((d) => d.open).length;
    const item = (d) => {
      const left = st.armed && d.open && st.armedAt && d.since < st.armedAt && (st.mode === 'Away' || d.floor === 'down');
      const sub = d.off ? 'Offline' : `${d.open ? 'Open' : 'Closed'} · ${d.open ? `since ${sinceText(d.since)}` : sinceText(d.since)}${left ? ' · left out' : ''}`;
      const icls = d.off ? 'bad' : d.open ? 'warn' : '';
      const icon = isDoorEnt(d.entity) ? (d.open ? 'door' : 'doorShut') : d.open ? 'window' : 'windowShut';
      return `<div class="row"><span class="ic ${icls}">${secSvg(icon)}</span><span class="grow"><span class="nm">${esc(d.name)}</span><span class="sub"${d.open ? ' style="color:#f5b041"' : ''}>${esc(sub)}</span></span></div>`;
    };
    const down = doors.filter((d) => d.floor === 'down');
    const up = doors.filter((d) => d.floor !== 'down');
    return `<ha-card style="gap:4px"><h2 style="margin-bottom:4px">Doors and windows ${open ? `<span class="chip warn">${open} open</span>` : '<span class="chip ok">All shut</span>'}</h2>
      <p class="grp">Downstairs · Away and Night</p>${down.map(item).join('')}
      <p class="grp" style="margin-top:10px">Upstairs · Away only</p>${up.map(item).join('')}</ha-card>`;
  }

  /* ---------- how it knows it's you ---------- */

  _sources() {
    const h = this._hass;
    const c = this._cfg;
    const ue = h.states[c.unlock_event];
    const uAt = ue && !['unknown', 'unavailable'].includes(ue.state) ? new Date(ue.state).getTime() : null;
    const people = (c.people || []).filter((p) => h.states[p.entity]);
    const la = h.states[c.last_activity];
    const laAt = la && la.attributes.timestamp ? la.attributes.timestamp * 1000 : 0;
    const row = (icon, name, sub, chip, cls = '', icls = '') =>
      `<div class="row"><span class="ic ${icls}">${secSvg(icon)}</span><span class="grow"><span class="nm">${esc(name)}</span><span class="sub">${esc(sub)}</span></span><span class="chip ${cls}">${esc(chip)}</span></div>`;
    return `<ha-card><h2>How it knows it's you</h2>
      ${row('key', 'Front door unlocked', `Access app, NFC tag, Darya's fingerprint or the Home view button${uAt ? ` · last ${sinceText(uAt)}` : ''}`, 'Disarms')}
      ${row('pin', 'A phone arrives home', people.map((p) => `${p.name}: ${h.states[p.entity].state === 'home' ? 'home' : 'out'}`).join(' · ') + ' · GPS', 'Disarms')}
      ${row('wifi', 'A phone joins the home Wi-Fi', 'Not set up yet: needs the Wi-Fi sensor turned on in both phone apps', 'Later', '')}
      ${row('button', 'Hidden button', 'Not paired yet · double press disarms, hold arms Night', 'To do', 'warn', 'warn')}
      ${row('bulb', "Someone's busy inside", `A wall switch or the TV (Away, if nothing opened since arming); also the PS5, a Sonos or a phone off charge after 05:00 (Night)${laAt ? ` · last ${sinceText(laAt)}` : ''}`, 'Disarms')}
      ${row('alert', 'Disarm in the alert', 'Both phones, during a warning or alarm', 'Disarms')}</ha-card>`;
  }

  /* ---------- system health ---------- */

  _system() {
    const h = this._hass;
    const c = this._cfg;
    const rows = (c.system || []).map((s) => {
      let ok;
      let sub = s.sub || '';
      if (s.kind === 'doors') {
        const d = this._doorItems();
        const up = d.filter((x) => !x.off).length;
        ok = up === d.length;
        sub = `${up} of ${d.length} reporting`;
      } else {
        const st = h.states[s.entity];
        ok = !!st && st.state !== 'unavailable' && (s.kind !== 'bridge' || st.state === 'on');
        if (!ok) sub = 'Offline';
      }
      return `<div class="row"><span class="ic ${ok ? '' : 'bad'}">${secSvg(s.icon || 'radio')}</span><span class="grow"><span class="nm">${esc(s.name)}</span><span class="sub">${esc(sub)}</span></span><span class="chip ${ok ? 'ok' : 'bad'}">${ok ? 'OK' : 'Offline'}</span></div>`;
    });
    return `<ha-card><h2>System</h2>${rows.join('')}<div class="sub">If any of these goes offline for 5 min while armed, both phones are told.</div></ha-card>`;
  }

  /* ---------- log ---------- */

  _logKind(text) {
    if (/^Armed Away/.test(text)) return ['arm', SEC_COL.Away];
    if (/^Armed Night/.test(text)) return ['arm', SEC_COL.Night];
    if (/^(Disarmed|Night ended)/.test(text)) return [/during the/.test(text) ? 'warn' : 'arm', SEC_COL.Disarmed];
    if (/^Warning|also opened/.test(text)) return ['warn', SEC_COL.Warning];
    if (/^(Alarm|Siren)/.test(text)) return ['warn', SEC_COL.Alarm];
    if (/offline/.test(text)) return ['warn', SEC_COL.Warning];
    if (/^Didn't/.test(text)) return ['skip', SEC_COL.idle];
    return ['arm', SEC_COL.idle];
  }

  _log() {
    const f = this._filter;
    const all = (this._logRows || []).map((e) => {
      const [kind, color] = this._logKind(e.text);
      const i = e.text.indexOf(': ');
      return { ...e, kind, color, title: i > 0 ? e.text.slice(0, i) : e.text, reason: i > 0 ? e.text.slice(i + 2) : '' };
    });
    const list = f === 'all' ? all : all.filter((e) => e.kind === f);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dayOf = (t) => (t >= today.getTime() ? 'Today' : t >= today.getTime() - 864e5 ? 'Yesterday' : new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }));
    const chips = [['all', 'All'], ['arm', 'Arming'], ['warn', 'Warnings'], ['skip', 'Skipped']]
      .map(([k, l]) => `<button class="fc ${f === k ? 'on' : ''}" data-act="filter" data-f="${k}">${l}</button>`).join('');
    const rows = list.slice(0, this._logN).map((e) => `<div class="le"><div class="lt"><span class="nm">${clock(new Date(e.when))}</span><span class="sub">${dayOf(e.when)}</span></div>
      <span class="dot" style="background:${e.color}"></span><div class="grow"><span class="nm b">${esc(e.title)}</span>${e.reason ? `<span class="sub">${esc(e.reason)}</span>` : ''}</div></div>`).join('');
    const empty = this._logRows ? '<div class="sub" style="padding:8px 0">Nothing yet. Arming, disarming and anything that happens while armed will show here, with why.</div>' : '<div class="sub">Loading…</div>';
    return `<ha-card><h2>Log</h2><div class="fl">${chips}</div><div style="display:flex;flex-direction:column">${rows || empty}</div>
      ${list.length > this._logN ? '<button class="more" data-act="more">Show more</button>' : ''}</ha-card>`;
  }

  /* ---------- settings ---------- */

  _settings() {
    const h = this._hass;
    const c = this._cfg;
    const S = c.settings || {};
    const st = secState(h, c);
    const num = (key, label, hint, fmt) => {
      const e = S[key];
      const s = h.states[e];
      if (!s) return '';
      const v = Number(s.state);
      const a = s.attributes;
      return `<div class="srow"><div class="grow"><span class="nm">${esc(label)}</span><span class="sub">${esc(hint)}</span></div>
        <button class="stp" data-act="num" data-e="${e}" data-d="-1" aria-label="Less" ${v <= a.min ? 'disabled' : ''}>−</button>
        <span class="val">${esc(fmt(v))}</span>
        <button class="stp" data-act="num" data-e="${e}" data-d="1" aria-label="More" ${v >= a.max ? 'disabled' : ''}>+</button></div>`;
    };
    const pct = (v) => (v === 0 ? 'Off' : `${v}%`);
    const sec = (v) => `${v} s`;
    const min = (v) => `${v} min`;
    const ne = h.states[S.night_end];
    const lights = h.states[S.alarm_lights];
    const section = (title, body) => `<ha-card style="gap:4px"><h2 style="margin-bottom:6px">${title}</h2>${body}</ha-card>`;
    const stages = [['Shadow', 'Shadow'], ['Chime only', 'Chime only'], ['Live', 'Live']]
      .map(([v, l]) => `<button class="seg ${st.stage === v ? 'on' : ''}" ${st.stage === v ? '' : 'disabled'}>${l}</button>`).join('');
    return `<ha-card style="gap:10px"><h2>Stage</h2><div style="display:flex;gap:6px">${stages}</div>
        <div class="sub" style="font-size:13px">${st.shadow ? "Shadow: nothing makes a sound. Whenever the siren or chime would go off, both phones get a critical alert instead, and the log says so. Chime only and Live come later." : 'Everything as set below.'}</div></ha-card>
      ${section('Away', num('away_warning_time', 'Warning time', 'Before the full alarm', sec) + num('away_warning_siren', 'Warning siren', 'Quiet siren during the warning', pct) + num('away_warning_chime', 'Warning chime', 'Indoor beeps during the warning', pct) + num('away_alarm_siren', 'Alarm siren', 'Full alarm volume', pct))}
      ${section('Night', num('night_warning_time', 'Warning time', 'Before the full alarm', sec) + num('night_warning_siren', 'Warning siren', 'Off: chime and phones only', pct) + num('night_warning_chime', 'Warning chime', 'Indoor beeps during the warning', pct) + num('night_alarm_siren', 'Alarm siren', 'Full alarm volume', pct)
        + (ne ? `<div class="srow"><div class="grow"><span class="nm">Night ends at</span><span class="sub">If nothing has ended it sooner</span></div>
          <button class="stp" data-act="time" data-e="${S.night_end}" data-d="-1" aria-label="Earlier">−</button><span class="val">${esc(ne.state.slice(0, 5))}</span>
          <button class="stp" data-act="time" data-e="${S.night_end}" data-d="1" aria-label="Later">+</button></div>` : ''))}
      ${section('Both', num('siren_minutes', 'Siren rings for', 'Then it stops and stays armed', min) + num('arm_after', 'Arm Away after', "You've both been out for", min)
        + (lights ? `<div class="srow"><div class="grow"><span class="nm">Every light on in an alarm</span><span class="sub">All the lights, full brightness</span></div>
          <button class="tg ${lights.state === 'on' ? 'on' : ''}" data-act="toggle" data-e="${S.alarm_lights}" aria-label="Every light on in an alarm"><span></span></button></div>` : ''))}
      ${this._err ? `<div class="sub" style="color:#ef5350">${esc(this._err)}</div>` : ''}`;
  }
}

/* ---------- Home view tile: hold to arm Night / disarm, tap in a warning ---------- */

class SecurityTile extends HoldButtonCard {
  setConfig(config) {
    if (!config || !config.mode || !config.status) throw new Error('security-tile: mode and status are required');
    this._sec = config;
    super.setConfig({ ...config, entity: config.mode, name: 'Night', icon: 'mdi:weather-night', hint: 'Hold to arm', color: SEC_COL.Night });
  }

  connectedCallback() {
    super.connectedCallback();
    clearInterval(this._tickT);
    this._tickT = setInterval(() => {
      if (this._hass && secState(this._hass, this._sec).urgent) this._status();
    }, 1000);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearInterval(this._tickT);
  }

  _view() {
    const st = secState(this._hass, this._sec);
    if (st.status === 'Warning') return { st, name: `${st.trigger} opened`, text: `Full alarm in ${secs((st.warnEnd || Date.now()) - Date.now())} · tap to disarm`, icon: 'mdi:alert-circle-outline', color: SEC_COL.Warning, tap: true };
    if (st.status === 'Alarm') return { st, name: `Alarm · ${st.trigger}`, text: `${st.shadow ? 'Siren would stop' : 'Siren stops'} in ${mmss((st.sirenEnd || Date.now()) - Date.now())} · tap to disarm`, icon: 'mdi:alarm-light-outline', color: SEC_COL.Alarm, tap: true };
    if (st.mode === 'Away') return { st, name: 'Away', text: `Armed since ${sinceText(st.modeSince)} · hold to disarm`, icon: 'mdi:shield-lock-outline', color: SEC_COL.Away };
    if (st.mode === 'Night') return { st, name: 'Night', text: `Armed since ${sinceText(st.modeSince)} · hold to disarm`, icon: 'mdi:weather-night', color: SEC_COL.Night };
    return { st, name: 'Night', text: 'Hold to arm', icon: 'mdi:weather-night', color: SEC_COL.Night };
  }

  _status() {
    if (!this._built || this._timer || this._busy) return;
    const v = this._view();
    this._icon = v.icon;
    this._haIcon.setAttribute('icon', v.icon);
    this._card.style.setProperty('--hb-base', v.color);
    const armed = v.st.armed || v.st.urgent;
    this._card.style.borderColor = armed ? `color-mix(in srgb, ${v.color} 55%, transparent)` : '';
    this._card.style.background = v.st.status === 'Warning' ? '#241f15' : v.st.status === 'Alarm' ? '#2a1514' : '';
    const nm = this.shadowRoot.querySelector('.nm');
    if (nm) nm.textContent = v.name;
    this._card.setAttribute('aria-label', `${v.name}: ${v.text}`);
    this._st.textContent = this._msg ? this._msg.text : v.text;
    this._card.classList.toggle('done', !!this._msg && this._msg.cls === 'done');
    this._card.classList.toggle('err', !!this._msg && this._msg.cls === 'err');
  }

  _start() {
    // In a warning or alarm one tap is enough.
    if (this._hass && secState(this._hass, this._sec).urgent) {
      if (!this._busy) this._run();
      return;
    }
    super._start();
  }

  async _run() {
    const c = this._sec;
    const st = secState(this._hass, c);
    const who = userName(this._hass);
    const where = c.where || 'the Home view';
    this._busy = true;
    this._st.textContent = '…';
    let error = null;
    let done = 'Done';
    try {
      if (st.urgent) {
        await secCall(this._hass, c.disarm_script, { reason: `Disarm tapped on ${where} (${who}).` });
        done = 'Disarmed';
      } else if (st.armed) {
        await secCall(this._hass, c.disarm_script, { reason: `Held Disarm on ${where} (${who}).` });
        done = st.mode === 'Night' ? 'Night ended' : 'Disarmed';
      } else {
        await secCall(this._hass, c.arm_script, { mode: 'Night', reason: `Held on ${where} (${who}).` });
        done = 'Night armed';
      }
    } catch (err) {
      error = err;
    }
    this._busy = false;
    window.dispatchEvent(new CustomEvent('haptic', { detail: error ? 'failure' : 'success' }));
    this._card.classList.add('pop');
    setTimeout(() => this._card.classList.remove('pop'), 180);
    this._drain(300);
    if (error) this._flash(`Didn't work: ${error.message || error}`, 'err', 10000);
    else this._flash(`${done} just now`, 'done', 4000);
  }
}

/* ---------- badge ---------- */

class SecurityBadge extends HTMLElement {
  constructor() {
    super();
    this.connectedWhileHidden = true;
  }

  setConfig(config) {
    if (!config || !config.mode || !config.status) throw new Error('security-badge: mode and status are required');
    this._config = config;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  connectedCallback() {
    clearInterval(this._t);
    this._t = setInterval(() => this._hass && secState(this._hass, this._config).urgent && this._render(), 1000);
  }

  disconnectedCallback() {
    clearInterval(this._t);
  }

  _render() {
    if (!this._config || !this._hass) return;
    const st = secState(this._hass, this._config);
    if (!this._badge) {
      const root = this.attachShadow({ mode: 'open' });
      this._badge = document.createElement('ha-badge');
      this._badge.type = 'button';
      this._icon = document.createElement('ha-icon');
      this._icon.slot = 'icon';
      this._text = document.createElement('span');
      this._badge.append(this._icon, this._text);
      this._badge.addEventListener('click', () => navigate(this._config.path || '/home-dashboard/security'));
      root.append(this._badge);
    }
    const label = st.status === 'Warning' ? `Warning ${secs((st.warnEnd || Date.now()) - Date.now())}` : st.status === 'Alarm' ? 'Alarm' : st.mode;
    const icon = st.status === 'Warning' ? 'mdi:alert-circle' : st.status === 'Alarm' ? 'mdi:alarm-light' : st.mode === 'Night' ? 'mdi:weather-night' : st.mode === 'Away' ? 'mdi:shield-lock' : 'mdi:shield-check-outline';
    this._badge.style.setProperty('--badge-color', secColor(st));
    this._badge.classList.toggle('active', st.armed || st.urgent);
    this._badge.label = 'Security';
    this._icon.icon = icon;
    this._text.textContent = label;
    const hide = !!this._config.hide_disarmed && !st.armed && !st.urgent;
    if (this.hidden !== hide) {
      this.hidden = hide;
      this.dispatchEvent(new Event('badge-visibility-changed'));
    }
  }
}

if (!customElements.get('security-card')) customElements.define('security-card', SecurityCard);
if (!customElements.get('security-tile')) customElements.define('security-tile', SecurityTile);
if (!customElements.get('security-badge')) customElements.define('security-badge', SecurityBadge);
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === 'security-card')) {
  window.customCards.push(
    { type: 'security-card', name: 'Security', description: 'Security tab: status, arming checklist, doors and windows, log and settings.' },
    { type: 'security-tile', name: 'Security tile', description: 'Hold to arm Night or disarm; one tap stops a warning or alarm.' }
  );
}
window.customBadges = window.customBadges || [];
if (!window.customBadges.some((b) => b.type === 'security-badge')) {
  window.customBadges.push({ type: 'security-badge', name: 'Security', description: 'Security state, coloured; opens the Security tab.' });
}

/* ======================================================================
 * Chores: who's done what, with points from both people's scores
 *
 * The data lives in this integration (custom_components/hearth),
 * which keeps it in Home Assistant's own storage. The card subscribes to
 * hearth/chores/subscribe, which sends everything again after each change:
 *   chores  [{key, name, size, group, scores: {michal: 3, darya: 4}, added_by, added_at}]
 *   log     [{id, chore, label, group, who, points (null until scored), time, by}]
 * and writes with the hearth.* actions (log_chore, remove_entry, add_chore,
 * set_score, delete_chore). Points for a chore are the sum of everyone's scores,
 * once all have scored it.
 * ==================================================================== */

const CH_COLORS = ['#6fa8ff', '#f2a65a', '#81c784', '#ba68c8'];
const CH_GROUPS = ['Kitchen', 'Cleaning', 'Laundry', 'Pets', 'Errands'];
const CH_UNDO_MS = 15 * 60000;
const CH_DAY = 864e5;

// One live subscription, shared by every chores card and dialog.
const chUnsub = (u) => {
  try {
    Promise.resolve(u()).catch(() => {});
  } catch (e) {}
};
const chStore = { data: null, subs: new Set(), unsub: null, starting: false, error: null, gen: 0 };
function chStart(hass) {
  const l = chStore;
  const gen = ++l.gen;
  l.starting = true;
  // If nothing has come back in 8 s (e.g. the page was reconnecting when it asked), ask again.
  clearTimeout(l.watch);
  l.watch = setTimeout(() => {
    if (gen !== l.gen || l.data || !l.subs.size) return;
    if (l.unsub) chUnsub(l.unsub);
    l.unsub = null;
    chStart(l.hass || hass);
  }, 8000);
  hass.connection
    .subscribeMessage(
      (msg) => {
        if (gen !== l.gen) return;
        l.data = { chores: msg.chores || [], log: msg.log || [], words: msg.words || [] };
        l.error = null;
        l.subs.forEach((f) => f());
      },
      { type: 'hearth/chores/subscribe' }
    )
    .then((u) => {
      if (gen !== l.gen) return chUnsub(u);
      l.unsub = u;
      l.starting = false;
    })
    .catch((e) => {
      if (gen !== l.gen) return;
      l.starting = false;
      l.error = (e && e.message) || String(e);
      l.subs.forEach((f) => f());
    });
}
function chSubscribe(hass, cb) {
  const l = chStore;
  l.hass = hass;
  clearTimeout(l.idle);
  l.subs.add(cb);
  if (!l.unsub && !l.starting) chStart(hass);
  if (l.data) setTimeout(cb);
  return () => {
    l.subs.delete(cb);
    if (l.subs.size) return;
    // Moving between the Chores pages drops and picks up a card: keep it for a bit.
    l.idle = setTimeout(() => {
      if (l.subs.size || (!l.unsub && !l.starting)) return;
      l.gen++; // drops a subscription still on its way
      if (l.unsub) chUnsub(l.unsub);
      l.unsub = null;
      l.starting = false;
      l.data = null;
    }, 30000);
  };
}

const chSlug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'chore';
const chLabel = (c) => (c.size ? `${c.name} (${c.size})` : c.name);
const chNum = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function chPeople(hass, cfg) {
  return cfg.people.map((p, i) => {
    const s = hass.states[p.person];
    const key = p.key || String(p.person).split('.')[1];
    return {
      key,
      name: p.name || (s && s.attributes.friendly_name) || key,
      color: p.color || CH_COLORS[i % CH_COLORS.length],
      pic: s && s.attributes.entity_picture,
      user: s && s.attributes.user_id,
      notify: p.notify || null,
    };
  });
}

function chPoints(c, people) {
  const s = people.map((p) => chNum(c.scores[p.key]));
  return s.every((x) => x !== null && x > 0) ? s.reduce((a, b) => a + b, 0) : null;
}

function chModel(hass, cfg) {
  const people = chPeople(hass, cfg);
  const me = people.find((p) => hass.user && p.user === hass.user.id) || people[0];
  const d = chStore.data;
  const chores = ((d && d.chores) || []).map((c, i) => ({ key: c.key, name: c.name, size: c.size || '', group: c.group || 'Other', scores: c.scores || {}, by: c.added_by || null, at: c.added_at || null, order: i }));
  const byKey = {};
  chores.forEach((c) => {
    c.pts = chPoints(c, people);
    c.words = chWordsOf(c);
    byKey[c.key] = c;
  });
  const log = ((d && d.log) || [])
    .map((e) => {
      const c = byKey[e.chore];
      const p = chNum(e.points);
      return { uid: e.id, k: e.id, chore: e.chore || null, c, label: c ? chLabel(c) : e.label || e.chore, group: c ? c.group : e.group || 'Other', who: e.who, t: Date.parse(e.time || '') || 0, logged: Date.parse(e.logged_at || '') || null, by: e.by || null, pts: p !== null ? p : c ? c.pts : null };
    })
    .filter((e) => e.who && e.t)
    .sort((a, b) => b.t - a.t);
  return {
    people,
    me,
    other: people.find((p) => p !== me),
    chores,
    byKey,
    log,
    ready: !!d,
    error: chStore.error,
    words: ((d && d.words) || []).filter((w) => w && w.word && w.finds),
    mine: chores.filter((c) => chNum(c.scores[me.key]) === null),
  };
}

const chPath = (cfg, which) => cfg[`${which}_path`] || `${location.pathname.replace(/\/[^/]*$/, '')}/chores-${which}`;

function chWhen(t) {
  if (Date.now() - t < 60000) return 'Just now';
  const d = new Date(t);
  const mid = new Date();
  mid.setHours(0, 0, 0, 0);
  const dm = new Date(t);
  dm.setHours(0, 0, 0, 0);
  const days = Math.round((mid - dm) / CH_DAY);
  const day = days === 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? SHORT[dayIdx(d)] : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `${day} ${clock(d)}`;
}

function chDayTitle(dm) {
  const d = new Date(dm);
  const mid = new Date();
  mid.setHours(0, 0, 0, 0);
  const days = Math.round((mid - dm) / CH_DAY);
  const opts = { weekday: 'short', day: 'numeric', month: 'short' };
  if (d.getFullYear() !== mid.getFullYear()) opts.year = 'numeric';
  const date = d.toLocaleDateString('en-GB', opts).replace(',', '');
  return days === 0 ? `Today · ${date}` : days === 1 ? `Yesterday · ${date}` : date;
}

const chAvatar = (p, size = 40) =>
  p.pic
    ? `<img class="av" src="${esc(p.pic)}" alt="" style="width:${size}px;height:${size}px;border:2px solid ${p.color}">`
    : `<span class="av" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px;background:color-mix(in srgb, ${p.color} 18%, transparent);color:${p.color}">${esc(p.name.charAt(0))}</span>`;

const chDot = (p) =>
  p
    ? `<span class="av" style="width:28px;height:28px;font-size:12px;background:color-mix(in srgb, ${p.color} 18%, transparent);color:${p.color}">${esc(p.name.charAt(0))}</span>`
    : `<span class="av" style="width:28px;height:28px"></span>`;

// The card picks the entry's id, so Undo works before the update has come back.
async function chAddLog(hass, m, chore, whoKey) {
  const id = Math.random().toString(36).slice(2, 12);
  const who = m.people.find((p) => p.key === whoKey) || m.me;
  await hass.callService('hearth', 'log_chore', { chore: chore.key, person: who.key, id });
  return id;
}

const chRemoveEntry = (hass, id) => hass.callService('hearth', 'remove_entry', { id });
const chSetScore = (hass, c, person, score) => hass.callService('hearth', 'set_score', { chore: c.key, person, score });
const chSetEntryTime = (hass, id, t) => hass.callService('hearth', 'set_entry_time', { id, time: new Date(t).toISOString() });
// Puts a removed entry back, with its id, person and time (for Undo).
const chRestoreEntry = (hass, e) => hass.callService('hearth', 'log_chore', { chore: e.chore, person: e.who, time: new Date(e.t).toISOString(), id: e.uid });
// "Today 18:20" in the middle of a sentence: "today 18:20".
const chWhenLow = (t) => chWhen(t).replace(/^(Today|Yesterday|Just now)/, (x) => x.toLowerCase());

/* ---------- changing an entry's time ----------
   pick: { day: 0 today / 1 yesterday / 2 another day, date: 'YYYY-MM-DD' (another day), time: 'HH:MM', changing } */
const CH_BACK_DAYS = 60;
const chDayStart = (t) => new Date(t).setHours(0, 0, 0, 0);
function chPickFrom(t, changing) {
  const d = new Date(t);
  const ago = Math.round((chDayStart(Date.now()) - chDayStart(t)) / CH_DAY);
  return { day: Math.min(Math.max(ago, 0), 2), date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: clock(d), changing };
}
// The time picked, or null if it isn't a whole date and time.
function chPicked(pk) {
  if (!/^\d\d:\d\d/.test(pk.time || '')) return null;
  let base;
  if (pk.day < 2) {
    base = new Date();
    base.setDate(base.getDate() - pk.day);
  } else {
    if (!/^\d{4}-\d\d-\d\d$/.test(pk.date || '')) return null;
    const [y, mo, da] = pk.date.split('-').map(Number);
    base = new Date(y, mo - 1, da);
  }
  const [h, mi] = pk.time.split(':').map(Number);
  base.setHours(h, mi, 0, 0);
  return isNaN(base) ? null : base.getTime();
}
function chPickStatus(pk, e, m) {
  const t = chPicked(pk);
  if (t === null) return { prev: 'Pick a day and a time.', bad: true, ok: false };
  if (t > Date.now() + 60000) return { prev: "That's later than now. Pick a time that's already happened.", bad: true, ok: false };
  if (t < Date.now() - CH_BACK_DAYS * CH_DAY) return { prev: `More than ${CH_BACK_DAYS} days ago. Pick a nearer day.`, bad: true, ok: false };
  if (Math.abs(t - e.t) < 60000) return { prev: "That's the time it has now.", bad: false, ok: false };
  // Where it lands in the log (newest first): under the entry just after it, over the one just before.
  const others = m.log.filter((x) => x.uid !== e.uid);
  const below = others.find((x) => x.t <= t);
  const above = others.filter((x) => x.t > t).pop();
  const at = `Moves to <b>${esc(chWhenLow(t))}</b>`;
  const where = above && below ? `, between ${esc(above.label)} and ${esc(below.label)}.` : below ? ', at the top of the log.' : above ? ', the earliest in the log.' : '.';
  return { prev: at + where, bad: false, ok: true };
}

// Home Assistant's own message at the bottom of the screen, with an Undo.
function chToast(from, message, undo) {
  const el = from && from.isConnected ? from : document.querySelector('home-assistant');
  if (!el) return;
  el.dispatchEvent(
    new CustomEvent('hass-notification', {
      detail: { message, duration: 8000, dismissable: true, ...(undo ? { action: { text: 'Undo', action: undo } } : {}) },
      bubbles: true,
      composed: true,
    })
  );
}

/* ---------- swiping a log entry ----------
   Like iOS Mail: a short swipe shows a button and leaves the row open until it's tapped (or anything else is);
   past half the row's width the button takes the whole row, and letting go does it. Finger to the left: Remove.
   To the right: Change time. Holding a row fills it, then opens its menu; a tap opens it too.
   A right-click (mouse only) gives a small menu. */
const CH_OPEN = 96; // how far a short swipe leaves the row open
const CH_SLOP = 10; // movement before deciding between a swipe and a scroll
let chPointer = 'mouse';
document.addEventListener('pointerdown', (ev) => (chPointer = ev.pointerType || 'mouse'), true);
// Home Assistant's haptic event: the HA app taps the phone (an iPhone has no navigator.vibrate).
const chBuzz = (kind) => window.dispatchEvent(new CustomEvent('haptic', { detail: kind }));

function chEntryRow(e, p, inner, extra = '') {
  const label = `${e.label}, ${p ? p.name : e.who}, ${chWhenLow(e.t)}`;
  return `<div class="le sw${extra}" data-uid="${esc(e.uid)}" tabindex="0" role="button" aria-label="${esc(label)}">
    <div class="act L" aria-hidden="true"><button tabindex="-1" data-sa="time">${chIcon('clock')}<span class="a">Change time</span><span class="b">Let go to change time</span></button></div>
    <div class="act R" aria-hidden="true"><button tabindex="-1" data-sa="remove">${chIcon('bin')}<span class="a">Remove</span><span class="b">Let go to remove</span></button></div>
    <div class="face">${inner}</div></div>`;
}

class ChSwipe {
  // cb: open(uid, changing), remove(uid), menu(uid, x, y), idle()
  constructor(root, cb) {
    this.root = root;
    this.cb = cb;
    this.g = null; // the gesture in progress
    this.open = null; // the row left open
    this.closedByTap = false;
    root.addEventListener('pointerdown', (ev) => this._down(ev));
    root.addEventListener('click', (ev) => this._click(ev));
    root.addEventListener('contextmenu', (ev) => this._ctx(ev));
    root.addEventListener('keydown', (ev) => this._key(ev));
    this._h = {
      // With a row open, a tap anywhere else only closes it (as in iOS): it doesn't open anything.
      down: (ev) => {
        this.closedByTap = false;
        if (this.open && !ev.composedPath().includes(this.open)) {
          this.close();
          this.closedByTap = true;
        }
      },
      move: (ev) => this._move(ev),
      up: (ev) => this._end(ev, false),
      cancel: (ev) => this._end(ev, true),
      scroll: () => this.open && this.close(),
      key: (ev) => ev.key === 'Escape' && this.open && this.close(),
    };
  }

  connect() {
    const h = this._h;
    document.addEventListener('pointerdown', h.down, true);
    window.addEventListener('pointermove', h.move, true);
    window.addEventListener('pointerup', h.up, true);
    window.addEventListener('pointercancel', h.cancel, true);
    window.addEventListener('scroll', h.scroll, { capture: true, passive: true });
    document.addEventListener('keydown', h.key);
  }

  disconnect() {
    const h = this._h;
    document.removeEventListener('pointerdown', h.down, true);
    window.removeEventListener('pointermove', h.move, true);
    window.removeEventListener('pointerup', h.up, true);
    window.removeEventListener('pointercancel', h.cancel, true);
    window.removeEventListener('scroll', h.scroll, { capture: true });
    document.removeEventListener('keydown', h.key);
    if (this.g) clearTimeout(this.g.t);
    this.g = null;
    this.open = null;
  }

  // While a finger is on a row or a row is open, the list mustn't be redrawn under it.
  busy() {
    if (this.open && !this.open.isConnected) this.open = null;
    return !!(this.g || this.open);
  }

  setX(row, x, snap) {
    const face = row.querySelector('.face');
    const L = row.querySelector('.act.L');
    const R = row.querySelector('.act.R');
    const full = Math.abs(x) > row.clientWidth * 0.5;
    face.classList.toggle('snap', !!snap);
    face.style.transform = x ? `translateX(${x}px)` : '';
    // The label fades in over the first part of the swipe, so a half-shown label is never clipped.
    [
      [L, x],
      [R, -x],
    ].forEach(([el, v]) => {
      el.style.setProperty('--p', clamp((v - 30) / (CH_OPEN - 30), 0, 1));
      el.style.width = `${Math.max(0, v)}px`;
      el.classList.toggle('full', v > 0 && full);
      el.style.transition = snap ? 'width .25s cubic-bezier(.2,.8,.2,1)' : '';
    });
    row._x = x;
    return full;
  }

  close() {
    const r = this.open;
    this.open = null;
    if (r && r.isConnected) this.setX(r, 0, true);
    this.cb.idle();
  }

  _down(ev) {
    if (ev.button > 0) return;
    const row = ev.target.closest('.le.sw');
    if (!row || ev.target.closest('.act button, .face button')) return; // buttons handle their own taps
    if (this.g) clearTimeout(this.g.t);
    const g = (this.g = { row, x0: ev.clientX, y0: ev.clientY, start: row._x || 0, mode: 'pending', id: ev.pointerId, wasFull: false, fired: false, closed: this.closedByTap });
    // Hold: the row fills over half a second, then the menu opens (not on the open row, or a tap that only closed one).
    if (!g.closed && this.open !== row) {
      row.classList.add('hold');
      g.t = setTimeout(() => {
        if (this.g !== g || g.mode !== 'pending') return;
        g.fired = true;
        row.classList.remove('hold');
        chBuzz('light');
        this.cb.open(row.dataset.uid, false);
      }, 500);
    }
  }

  _move(ev) {
    const g = this.g;
    if (!g || ev.pointerId !== g.id || g.fired) return; // once the hold has opened the menu, moving does nothing
    const dx = ev.clientX - g.x0;
    const dy = ev.clientY - g.y0;
    if (g.mode === 'pending') {
      if (Math.abs(dx) < CH_SLOP && Math.abs(dy) < CH_SLOP) return;
      clearTimeout(g.t);
      g.row.classList.remove('hold');
      if (Math.abs(dx) > Math.abs(dy) * 1.2) {
        g.mode = 'swipe';
        if (this.open && this.open !== g.row) this.setX(this.open, 0, true);
        this.open = null;
        try {
          g.row.setPointerCapture(ev.pointerId);
        } catch (e) {}
      } else {
        g.mode = 'scroll';
        return;
      }
    }
    if (g.mode !== 'swipe') return;
    const w = g.row.clientWidth;
    let x = g.start + dx;
    if (Math.abs(x) > w * 0.85) x = Math.sign(x) * (w * 0.85 + (Math.abs(x) - w * 0.85) * 0.25); // gentle resistance at the end
    const full = this.setX(g.row, x, false);
    if (full !== g.wasFull) chBuzz('selection'); // a tick as it crosses the halfway point
    g.wasFull = full;
  }

  _end(ev, cancelled) {
    const g = this.g;
    if (!g || (ev && ev.pointerId !== g.id)) return;
    clearTimeout(g.t);
    this.g = null;
    const row = g.row;
    row.classList.remove('hold');
    const uid = row.dataset.uid;
    if (g.mode === 'swipe') {
      const x = row._x || 0;
      const w = row.clientWidth;
      if (!cancelled && Math.abs(x) > w * 0.5) {
        if (x < 0) return this._remove(row);
        this.setX(row, 0, true);
        this.cb.open(uid, true);
      } else if (!cancelled && Math.abs(x) > CH_OPEN * 0.5) {
        this.setX(row, Math.sign(x) * CH_OPEN, true);
        this.open = row;
        return;
      } else this.setX(row, 0, true);
    } else if (g.mode === 'pending' && !cancelled) {
      // A tap: opens the menu, unless the hold already did, or it was only closing an open row.
      if (g.fired || g.closed) {
        /* nothing more */
      } else if (this.open) this.open === row ? this.close() : null;
      else this.cb.open(uid, false);
    }
    this.cb.idle();
  }

  _remove(row) {
    this.open = null;
    this.setX(row, -row.clientWidth, true);
    setTimeout(() => this.cb.remove(row.dataset.uid), 200);
  }

  _click(ev) {
    const b = ev.target.closest('.act button');
    if (!b) return;
    const row = b.closest('.le.sw');
    if (b.dataset.sa === 'remove') return this._remove(row);
    this.open = null;
    this.setX(row, 0, true);
    this.cb.open(row.dataset.uid, true);
    this.cb.idle();
  }

  _ctx(ev) {
    const row = ev.target.closest('.le.sw');
    if (!row) return;
    ev.preventDefault(); // a long press on a phone also sends this: the hold handles that
    if (chPointer === 'touch' || chPointer === 'pen') return;
    if (this.g) {
      clearTimeout(this.g.t);
      this.g.row.classList.remove('hold');
      this.g = null;
    }
    if (this.open) this.close();
    let x = ev.clientX;
    let y = ev.clientY;
    if (!x && !y) {
      // the keyboard's menu key
      const b = row.getBoundingClientRect();
      x = b.left + 24;
      y = b.bottom - 8;
    }
    this.cb.menu(row.dataset.uid, x, y);
  }

  _key(ev) {
    const row = ev.target.classList && ev.target.classList.contains('sw') ? ev.target : null;
    if (row && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      this.cb.open(row.dataset.uid, false);
    }
  }
}

// The right-click menu: on the page itself, so the card's layout can't clip it.
function chMenu(title, items, x, y) {
  const old = document.querySelector('hearth-menu');
  if (old) old.remove();
  const host = document.createElement('hearth-menu');
  const r = host.attachShadow({ mode: 'open' });
  r.innerHTML = `<style>
    .m { position: fixed; z-index: 1001; min-width: 200px; max-width: 260px; box-sizing: border-box; padding: 6px; border-radius: 10px; display: flex; flex-direction: column;
         background: var(--card-background-color, #fff); color: var(--primary-text-color); border: 1px solid var(--divider-color, rgba(127,127,127,.25));
         box-shadow: 0 8px 24px rgba(0,0,0,.35); font-family: var(--ha-font-family-body, Roboto, sans-serif); animation: pop .12s ease-out; transform-origin: top left; }
    @keyframes pop { from { opacity: 0; transform: scale(.96); } }
    .t { font-size: 12px; color: var(--secondary-text-color); padding: 6px 10px 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    button { display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 10px; border: 0; border-radius: 6px; background: none; text-align: left;
             font: inherit; font-size: 14px; color: inherit; width: 100%; cursor: pointer; }
    button:hover, button:focus-visible { background: color-mix(in srgb, var(--primary-text-color) 8%, transparent); outline: none; }
    button.red { color: #ef5350; }
    svg { width: 18px; height: 18px; flex: none; }
    hr { border: 0; border-top: 1px solid var(--divider-color, rgba(127,127,127,.25)); margin: 4px 2px; }
    @media (prefers-reduced-motion: reduce) { .m { animation: none; } }
  </style><div class="m" role="menu"><div class="t">${esc(title)}</div>${items
    .map((it, i) => (it === '-' ? '<hr>' : `<button role="menuitem" class="${it.red ? 'red' : ''}" data-i="${i}">${chIcon(it.icon)}${esc(it.text)}</button>`))
    .join('')}</div>`;
  document.body.appendChild(host);
  const m = r.querySelector('.m');
  const done = () => {
    host.remove();
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', key, true);
    window.removeEventListener('resize', done);
    window.removeEventListener('scroll', done, true);
  };
  const away = (ev) => !ev.composedPath().includes(host) && done();
  const key = (ev) => {
    const bs = [...r.querySelectorAll('button')];
    const i = bs.indexOf(r.activeElement);
    if (ev.key === 'Escape' || ev.key === 'Tab') {
      ev.preventDefault();
      done();
    } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      bs[(i + (ev.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length].focus();
    }
  };
  r.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    done();
    items[Number(b.dataset.i)].run();
  });
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('keydown', key, true);
  window.addEventListener('resize', done);
  window.addEventListener('scroll', done, true);
  const w = m.offsetWidth;
  const h = m.offsetHeight;
  m.style.left = `${Math.max(8, Math.min(x, innerWidth - w - 8))}px`;
  m.style.top = `${Math.max(8, y + h > innerHeight - 8 ? y - h : y)}px`;
  r.querySelector('button').focus();
  return host;
}

function chNotify(hass, person, title, message, path) {
  if (!person || !person.notify) return Promise.resolve();
  const svc = String(person.notify).replace(/^notify\./, '');
  return hass
    .callService('notify', svc, { title, message, data: { url: path, clickAction: path, actions: [{ action: 'URI', title: 'Open', uri: path }] } })
    .catch(() => {});
}

/* ---------- search ----------
   Every word typed has to match the chore's name, size or group. A word counts, best first:
   4 at the start of a chore word, 3 anywhere in one, 2 through a search word (dog finds Marcy),
   1 with a spelling slip (one letter out in a word of 4+ letters, two in 7+; the first letter must be right). */
const chWordsOf = (c) => `${c.name} ${c.size} ${c.group}`.toLowerCase().split(/\s+/).filter(Boolean);
const chQWords = (q) => String(q).toLowerCase().split(/\s+/).filter(Boolean);
function chDist(a, b) {
  const d = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    let p = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1));
      p = t;
    }
  }
  return d[b.length];
}
// Does the typed word w, give or take a slip, start the chore word cw?
function chNear(w, cw) {
  const tol = w.length >= 7 ? 2 : w.length >= 4 ? 1 : 0;
  if (!tol || w[0] !== cw[0]) return false;
  for (let n = Math.max(1, w.length - tol); n <= Math.min(cw.length, w.length + tol); n++) if (chDist(w, cw.slice(0, n)) <= tol) return true;
  return false;
}
function chWordHit(c, w, words) {
  if (c.words.some((cw) => cw.startsWith(w))) return { s: 4, hl: w };
  if (c.words.some((cw) => cw.includes(w))) return { s: 3, hl: w };
  for (const x of words) {
    const f = String(x.word).toLowerCase();
    const t = String(x.finds).toLowerCase();
    if ((f === w || (w.length >= 3 && f.startsWith(w))) && c.words.some((cw) => cw.startsWith(t))) return { s: 2, hl: t, via: [x.word, x.finds] };
  }
  const cw = c.words.find((x) => chNear(w, x));
  return cw ? { s: 1, hl: cw } : { s: 0 };
}
// The chores matching q, best first; ties go to rank(c) (higher first), then list order.
function chSearch(chores, q, words, rank = () => 0) {
  const ws = chQWords(q);
  const out = [];
  if (!ws.length) return out;
  for (const c of chores) {
    let s = 0;
    const hl = [];
    const via = [];
    let ok = true;
    for (const w of ws) {
      const h = chWordHit(c, w, words);
      if (!h.s) {
        ok = false;
        break;
      }
      s += h.s;
      hl.push(h.hl);
      if (h.via) via.push(h.via);
    }
    if (ok) out.push({ c, s, hl, via, r: rank(c) });
  }
  return out.sort((a, b) => b.s - a.s || b.r - a.r || a.c.order - b.c.order);
}
// Highlight: mark letters in the plain text first, then build the HTML once, so a mark can never land
// inside another one's tag. Each word lights one place: where it starts a word if it can.
function chHi(t, hl) {
  t = String(t);
  const low = t.toLowerCase();
  const on = new Array(low.length).fill(false);
  // toLowerCase can change the length (e.g. "İ"): then don't highlight rather than mark the wrong letters.
  if (low.length !== t.length) return esc(t);
  for (const w of hl || []) {
    if (!w) continue;
    let at = -1;
    for (let k = low.indexOf(w); k >= 0; k = low.indexOf(w, k + 1)) {
      if (at < 0) at = k;
      if (k === 0 || /\s/.test(low[k - 1])) {
        at = k;
        break;
      }
    }
    if (at >= 0) for (let k = at; k < at + w.length; k++) on[k] = true;
  }
  let out = '';
  let open = false;
  for (let k = 0; k < t.length; k++) {
    if (on[k] !== open) {
      out += on[k] ? '<mark>' : '</mark>';
      open = on[k];
    }
    out += esc(t[k]);
  }
  return out + (open ? '</mark>' : '');
}

const CH_CSS = `
  .stack { display: flex; flex-direction: column; gap: 12px; }
  ha-card { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
  h1, h2 { margin: 0; font-weight: 500; }
  h1 { font-size: 24px; } h2 { font-size: 16px; }
  .row { display: flex; align-items: center; gap: 12px; }
  .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .sub { font-size: 12px; color: var(--secondary-text-color); line-height: 1.35; }
  .nm { font-size: 14px; }
  .hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .av { border-radius: 50%; flex: none; display: flex; align-items: center; justify-content: center; font-weight: 500; object-fit: cover; box-sizing: border-box; }
  .big { font-size: 26px; font-weight: 500; font-variant-numeric: tabular-nums; line-height: 1.15; }
  .two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .split { display: flex; height: 12px; border-radius: 6px; overflow: hidden; gap: 2px; background: var(--hc-track); }
  .split.thin { height: 8px; border-radius: 4px; }
  .split span { display: block; height: 100%; }
  .ends { display: flex; justify-content: space-between; gap: 8px; font-variant-numeric: tabular-nums; }
  .chart { display: flex; align-items: flex-end; gap: 8px; height: 110px; border-bottom: 1px solid var(--hc-line); }
  .wk { flex: 1; display: flex; align-items: flex-end; justify-content: center; gap: 2px; height: 100%; }
  .wk span { width: 40%; border-radius: 3px 3px 0 0; }
  .wl { display: flex; gap: 8px; }
  .wl span { flex: 1; text-align: center; font-size: 10px; color: var(--secondary-text-color); white-space: nowrap; }
  .icon-btn { width: 44px; height: 44px; border-radius: 50%; border: 0; background: none; display: flex; align-items: center; justify-content: center; color: var(--secondary-text-color); flex: none; }
  .icon-btn svg { width: 22px; height: 22px; }
  .segs { display: flex; gap: 8px; }
  .seg { flex: 1; height: 40px; border-radius: 999px; border: 1px solid var(--hc-line); background: transparent; font-size: 14px; min-width: 0; }
  .seg.on { background: var(--primary-text-color); color: var(--card-background-color, #1c1c1c); border-color: var(--primary-text-color); }
  .tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .tile { display: flex; flex-direction: column; align-items: flex-start; justify-content: space-between; gap: 6px; min-height: 64px; padding: 10px 12px; border-radius: 12px; text-align: left;
          background: color-mix(in srgb, var(--primary-text-color) 5%, transparent); border: 1px solid var(--hc-line); }
  .tile b { font-weight: 400; font-size: 14px; line-height: 1.25; }
  .tile > span { display: flex; gap: 6px; align-items: center; }
  .pts { font-size: 12px; font-variant-numeric: tabular-nums; padding: 1px 7px; border-radius: 999px; background: var(--hc-track); white-space: nowrap; flex: none; }
  .pts.wait { color: #b9a3ec; background: rgba(164,139,224,0.15); }
  .lnks { display: flex; gap: 8px; }
  .lnk { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; height: 44px; border-radius: 12px; border: 1px solid var(--hc-line); background: transparent; font-size: 14px; }
  .lnk svg { width: 16px; height: 16px; }
  .ghost { height: 32px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--hc-line); background: transparent; font-size: 13px; flex: none; }
  .tlink { border: 0; background: none; color: var(--primary-text-color); font-size: 14px; min-height: 32px; padding: 0 4px; }
  .toast { display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 12px; border-radius: 10px; background: rgba(76,175,80,0.14); border: 1px solid rgba(76,175,80,0.4); }
  .toast svg { color: #81c784; width: 18px; height: 18px; flex: none; }
  .wbox { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 10px; text-align: left; width: 100%; box-sizing: border-box;
          background: rgba(164,139,224,0.12); border: 1px solid rgba(164,139,224,0.4); }
  .wbox svg { color: #b9a3ec; width: 20px; height: 20px; flex: none; }
  .le { display: flex; align-items: center; gap: 12px; min-height: 52px; border-top: 1px solid var(--hc-line); }
  .le.btn { width: 100%; border-left: 0; border-right: 0; border-bottom: 0; background: none; text-align: left; padding: 0; }
  .tm { width: 42px; flex: none; font-size: 13px; color: var(--secondary-text-color); font-variant-numeric: tabular-nums; }
  .crow { display: flex; flex-direction: column; gap: 6px; padding: 9px 0; border-top: 1px solid var(--hc-line); }
  .cname { border: 0; background: none; padding: 0; text-align: left; display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; min-height: 36px; justify-content: center; }
  .lb { height: 36px; min-width: 52px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--hc-line); background: color-mix(in srgb, var(--primary-text-color) 5%, transparent);
        font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; flex: none; }
  .lb.on { background: rgba(76,175,80,0.18); border-color: rgba(76,175,80,0.5); color: #a5d6a7; }
  .sizes { display: flex; gap: 6px; flex-wrap: wrap; }
  .far { color: #f5c46e; }
  input.tx { font: inherit; font-size: 16px; height: 44px; border-radius: 10px; border: 1px solid var(--hc-line); background: transparent; color: var(--primary-text-color);
             padding: 0 12px; box-sizing: border-box; width: 100%; }
  .fl { display: flex; gap: 6px; flex-wrap: wrap; }
  .fc { font-size: 13px; height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--hc-line); background: transparent; }
  .fc.on { background: var(--primary-text-color); color: var(--card-background-color, #1c1c1c); border-color: var(--primary-text-color); }
  .scores { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
  .sc { height: 48px; border-radius: 12px; border: 1px solid var(--hc-line); background: transparent; font-size: 16px; font-weight: 500; font-variant-numeric: tabular-nums; }
  .sc.on { background: var(--c); border-color: var(--c); color: #10141a; }
  .pri { height: 48px; border-radius: 12px; border: 0; background: var(--primary-text-color); color: var(--card-background-color, #1c1c1c); font-size: 15px; font-weight: 500; }
  .pri:disabled { opacity: .35; cursor: default; }
  .sec { height: 44px; border-radius: 12px; border: 1px solid var(--hc-line); background: transparent; font-size: 14px; }
  .danger { color: #ef5350; border-color: rgba(239,83,80,0.5); }
  .err { color: #ef5350; font-size: 12px; }
  .bars { display: flex; flex-direction: column; gap: 8px; }
  .bars .row { gap: 10px; }
  .bars .who { width: 60px; font-size: 14px; }
  .bars .track { flex: 1; height: 10px; border-radius: 5px; background: var(--hc-track); overflow: hidden; }
  .bars .track span { display: block; height: 100%; border-radius: 5px; }
  .bars .v { width: 22px; text-align: right; font-size: 14px; font-variant-numeric: tabular-nums; }
  .total { padding: 12px; border-radius: 10px; background: var(--hc-panel); display: flex; align-items: baseline; gap: 8px; }
  .total b { font-size: 28px; font-weight: 500; }
  .stp { width: 36px; height: 36px; border-radius: 50%; border: 1px solid var(--hc-line); background: transparent; font-size: 18px; line-height: 1; display: flex; align-items: center; justify-content: center; flex: none; }
  .stp:disabled { opacity: .35; cursor: default; }
  .val { min-width: 28px; text-align: center; font-size: 16px; font-variant-numeric: tabular-nums; }
  .var { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-top: 1px solid var(--hc-line); }
  .empty { padding: 4px 0; }
  .part { display: flex; flex-direction: column; gap: 12px; }
  .part:empty { display: none; }
  .sbox { position: relative; }
  .sbox > svg { position: absolute; left: 12px; top: 12px; width: 20px; height: 20px; color: var(--secondary-text-color); pointer-events: none; }
  .sbox input.tx { padding: 0 44px 0 40px; -webkit-appearance: none; appearance: none; }
  .sbox input::-webkit-search-cancel-button, .sbox input::-webkit-search-decoration { -webkit-appearance: none; appearance: none; display: none; }
  input.tx:focus { outline: 2px solid var(--primary-color); outline-offset: -1px; border-color: transparent; }
  .clr { position: absolute; right: 2px; top: 2px; width: 40px; height: 40px; border: 0; padding: 0; background: none; border-radius: 50%; color: var(--secondary-text-color);
         display: flex; align-items: center; justify-content: center; }
  .clr svg { width: 18px; height: 18px; }
  .clr[hidden] { display: none; }
  mark { background: color-mix(in srgb, var(--primary-color) 28%, transparent); color: inherit; border-radius: 3px; }
  .via { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .chip { font-size: 12px; padding: 2px 8px; border-radius: 999px; white-space: nowrap; color: var(--primary-color); background: color-mix(in srgb, var(--primary-color) 15%, transparent); }
  .nores { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .nores .lnk { flex: none; max-width: 100%; padding: 0 14px; box-sizing: border-box; }
  .nores .lnk span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .addw { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 8px; align-items: center; }
  .stp svg { width: 16px; height: 16px; }
  /* A log entry you can swipe: the face slides over two action panels. It reaches the card's edges. */
  .le.sw { display: block; position: relative; overflow: hidden; margin: 0 -16px; border-top: 0; min-height: 0; outline: none;
           -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; touch-action: pan-y; -webkit-tap-highlight-color: transparent; }
  .le.sw::after { content: ''; position: absolute; top: 0; left: 16px; right: 16px; border-top: 1px solid var(--hc-line); z-index: 2; pointer-events: none; }
  .le.sw:focus-visible .face { box-shadow: inset 0 0 0 2px var(--primary-color); }
  .face { position: relative; z-index: 1; display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 0 16px; cursor: pointer;
          background: var(--ha-card-background, var(--card-background-color, #fff)); }
  .face.snap { transition: transform .25s cubic-bezier(.2,.8,.2,1); }
  /* Hold: the whole row fills from the left over half a second, in the theme's colour. */
  .face::before { content: ''; position: absolute; inset: 0; background: color-mix(in srgb, var(--primary-color) 22%, transparent); transform-origin: left; transform: scaleX(0); pointer-events: none; }
  .le.hold .face::before { transform: scaleX(1); transition: transform .5s linear; }
  .le.flash .face { animation: chflash 2s ease-out; }
  @keyframes chflash { 0%, 30% { background: color-mix(in srgb, var(--primary-color) 25%, var(--ha-card-background, var(--card-background-color, #fff))); } }
  .act { position: absolute; top: 0; bottom: 0; width: 0; display: flex; align-items: center; overflow: hidden; }
  .act.L { left: 0; background: #2f7fd8; justify-content: flex-start; }
  .act.R { right: 0; background: #e5484d; justify-content: flex-end; }
  .act.full.L { background: #1f6fc8; }
  .act.full.R { background: #d62f35; }
  .act button { height: 100%; min-width: 88px; border: 0; background: none; color: #fff; font-size: 12px; display: flex; flex-direction: column; align-items: center; justify-content: center;
                gap: 3px; padding: 0 12px; white-space: nowrap; transition: transform .15s; opacity: var(--p, 1); cursor: pointer; }
  .act button svg.i { width: 18px; height: 18px; }
  .act.full button { transform: scale(1.08); }
  .act .b, .act.full .a { display: none; }
  .act.full .b { display: inline; }
  .sec { display: flex; align-items: center; justify-content: center; gap: 8px; }
  .sec svg.i { width: 18px; height: 18px; }
  .danger.arm { background: rgba(239,83,80,0.15); }
  .box { border: 1px solid var(--hc-line); border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .lbl { font-size: 12px; color: var(--secondary-text-color); }
  .prev { font-size: 13px; line-height: 1.45; min-height: 19px; }
  .prev b { font-weight: 500; }
  .prev.bad { color: #ef5350; }
  @media (prefers-reduced-motion: reduce) { .face.snap, .act, .act button, .le.hold .face::before { transition: none !important; } .le.flash .face { animation: none; } }
`;

const CH_ICON = {
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r=".8" fill="currentColor"/><circle cx="4.5" cy="12" r=".8" fill="currentColor"/><circle cx="4.5" cy="18" r=".8" fill="currentColor"/>',
  tick: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20 20"/>',
  bin: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
};
const chIcon = (n) => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CH_ICON[n] || ICON[n]}</svg>`;

class ChoresCard extends HTMLElement {
  setConfig(config) {
    if (!config || !Array.isArray(config.people) || config.people.length < 2)
      throw new Error("chores-card: at least two people are required");
    this._cfg = { page: 'main', ...config };
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    if (!this._swipe) {
      this._swipe = new ChSwipe(this.shadowRoot, {
        open: (uid, changing) => this._dialog('entry', { uid, changing }),
        remove: (uid) => this._removeEntry(uid),
        menu: (uid, x, y) => this._entryMenu(uid, x, y),
        idle: () => this._render(),
      });
      if (this.isConnected) this._swipe.connect();
    }
    this._q = this._q || '';
    this._sq = this._sq || '';
    this._filter = this._filter || 'all';
    this._days = this._days || 14;
    this._flashes = this._flashes || {};
    this._last = null;
    if (this._hass && this.isConnected) this._subscribe();
    this._render(true);
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._subs && this.isConnected) this._subscribe();
    const sig = this._cfg ? this._cfg.people.map((p) => (hass.states[p.person] ? hass.states[p.person].attributes.entity_picture : '')).join('|') + (hass.user && hass.user.id) : '';
    if (sig !== this._hsig) {
      this._hsig = sig;
      this._render();
    }
    if (this._dlg) this._dlg.update(hass);
  }

  connectedCallback() {
    if (this._hass && !this._subs) this._subscribe();
    clearInterval(this._tick);
    this._tick = setInterval(() => this._render(), 60000);
    if (this._swipe) {
      this._swipe.disconnect();
      this._swipe.connect();
    }
  }

  disconnectedCallback() {
    clearInterval(this._tick);
    (this._subs || []).forEach((u) => u());
    this._subs = null;
    if (this._swipe) this._swipe.disconnect();
  }

  getCardSize() {
    return 12;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  _subscribe() {
    (this._subs || []).forEach((u) => u());
    const f = () => this._render();
    this._subs = [chSubscribe(this._hass, f)];
  }

  _render(force) {
    if (!this._hass || !this._cfg || !this.shadowRoot) return;
    const m = chModel(this._hass, this._cfg);
    this._m = m;
    if (!this._who || !m.people.some((p) => p.key === this._who)) this._who = m.me.key;
    const page = this._cfg.page;
    let html;
    if (m.error) html = `<ha-card><h2>Chores</h2><div class="sub">Couldn't reach Hearth: ${esc(m.error)}</div></ha-card>`;
    else if (!m.ready) html = `<ha-card><div class="sub">Loading chores…</div></ha-card>`;
    else if (page === 'history') return this._renderHistory(m, force);
    else if (page !== 'all') {
      this._last = null;
      return this._renderMain(m, force);
    } else html = this._allPage(m);
    if (!force && html === this._last) return;
    this._last = html;
    this.shadowRoot.innerHTML = `<style>:host{display:block}${BASE_CSS}${CH_CSS}</style><div class="stack">${html}</div>`;
    this._wire(this.shadowRoot);
    if (page === 'all' && m.ready) this._openFromUrl(m);
  }

  _wire(root) {
    root.querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', () => this._act(el.dataset.act, el.dataset)));
  }

  _openFromUrl(m) {
    const key = new URLSearchParams(location.search).get('score');
    if (!key || this._urlDone === key) return;
    this._urlDone = key;
    history.replaceState(history.state, '', location.pathname);
    const c = m.byKey[key];
    if (!c) return;
    if (chNum(c.scores[m.me.key]) === null) this._dialog('score', { keys: [key] });
    else this._dialog('details', { key });
  }

  _dialog(mode, opts = {}) {
    if (this._dlg) this._dlg.close();
    const d = document.createElement('chores-dialog');
    this._dlg = d;
    d.addEventListener('closed', () => {
      if (this._dlg === d) this._dlg = null;
    });
    d.show(this, mode, opts);
  }

  _flash(k, chore, who) {
    const m = this._m;
    const p = m.people.find((x) => x.key === who);
    const waiting = m.people.filter((x) => chNum(chore.scores[x.key]) === null).map((x) => x.name);
    this._toast = {
      k,
      text: chore.pts !== null ? `${chLabel(chore)} · +${chore.pts} to ${p.name}` : `${chLabel(chore)} for ${p.name} · points once ${waiting.join(' and ')} ${waiting.length > 1 ? 'have' : 'has'} scored it`,
    };
    this._flashes[chore.key] = { k, until: Date.now() + 8000 };
    this._render(true);
    setTimeout(() => {
      if (this._toast && this._toast.k === k) this._toast = null;
      if (this._flashes[chore.key] && this._flashes[chore.key].k === k) delete this._flashes[chore.key];
      this._render(true);
    }, 8000);
  }

  async _act(a, d = {}) {
    const h = this._hass;
    const c = this._cfg;
    const m = this._m;
    try {
      if (a === 'who') {
        this._who = d.k;
        this._render(true);
      } else if (a === 'log') {
        const ch = m.byKey[d.key];
        if (!ch) return;
        const who = this._who || m.me.key;
        window.dispatchEvent(new CustomEvent('haptic', { detail: 'light' }));
        const k = await chAddLog(h, m, ch, who);
        if (this._sq) {
          // Logged from a search: back to the usual tiles, with the Undo.
          this._sq = '';
          const q = this.shadowRoot.querySelector('#sq');
          if (q) q.value = '';
        }
        this._flash(k, ch, who);
      } else if (a === 'undo') {
        if (this._toast && this._toast.k === d.k) this._toast = null;
        Object.keys(this._flashes).forEach((key) => this._flashes[key].k === d.k && delete this._flashes[key]);
        this._render(true);
        await chRemoveEntry(h, d.k);
      } else if (a === 'remove') {
        await chRemoveEntry(h, d.uid);
      } else if (a === 'go') navigate(chPath(c, d.to));
      else if (a === 'new') this._dialog('new', { name: d.name ? d.name.charAt(0).toUpperCase() + d.name.slice(1) : '' });
      else if (a === 'words') this._dialog('words');
      else if (a === 'score') this._dialog('score', { keys: d.key ? [d.key] : m.mine.map((x) => x.key) });
      else if (a === 'details') {
        const ch = m.byKey[d.key];
        if (ch && chNum(ch.scores[m.me.key]) === null) this._dialog('score', { keys: [d.key] });
        else this._dialog('details', { key: d.key });
      } else if (a === 'entry') this._dialog('entry', { uid: d.uid });
      else if (a === 'filter') {
        this._filter = d.f;
        this._render(true);
      } else if (a === 'more') {
        this._days += 14;
        this._render(true);
      }
    } catch (e) {
      this._err = `Didn't work: ${(e && e.message) || e}`;
      this._render(true);
      setTimeout(() => {
        this._err = null;
        this._render(true);
      }, 6000);
    }
  }

  /* ---------- log entries: remove, put back, move ---------- */

  async _removeEntry(uid) {
    const e = this._m && this._m.log.find((x) => x.uid === uid);
    if (!e) return this._render(true);
    if (this._toast && this._toast.k === uid) this._toast = null;
    try {
      await chRemoveEntry(this._hass, uid);
      chToast(this, `Removed ${e.label}`, () => this._restoreEntry(e));
    } catch (err) {
      this._fail(err);
    }
  }

  async _restoreEntry(e) {
    try {
      await chRestoreEntry(this._hass, e);
      this._flashRow(e.uid);
    } catch (err) {
      this._fail(err);
    }
  }

  // After the dialog has moved an entry: show where it went, with an Undo that puts it back.
  _moved(e, t) {
    this._flashRow(e.uid);
    chToast(this, `${e.label} moved to ${chWhenLow(t)}`, async () => {
      try {
        await chSetEntryTime(this._hass, e.uid, e.t);
        this._flashRow(e.uid);
      } catch (err) {
        this._fail(err);
      }
    });
  }

  _flashRow(uid) {
    this._flashUid = { uid, until: Date.now() + 2000 };
    this._render(true);
    setTimeout(() => {
      const r = this.shadowRoot.querySelector(`.le.sw[data-uid="${CSS.escape(uid)}"]`);
      if (r) r.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 150);
  }

  _rowFlash(uid) {
    return this._flashUid && this._flashUid.uid === uid && Date.now() < this._flashUid.until ? ' flash' : '';
  }

  _fail(err) {
    this._err = `Didn't work: ${(err && err.message) || err}`;
    this._render(true);
    setTimeout(() => {
      this._err = null;
      this._render(true);
    }, 6000);
  }

  _entryMenu(uid, x, y) {
    const e = this._m && this._m.log.find((v) => v.uid === uid);
    if (!e) return;
    chMenu(
      `${e.label} · ${clock(new Date(e.t))}`,
      [
        { icon: 'clock', text: 'Change time…', run: () => this._dialog('entry', { uid, changing: true }) },
        { icon: 'list', text: 'Details…', run: () => this._dialog('entry', { uid }) },
        '-',
        {
          icon: 'bin',
          text: 'Remove',
          red: true,
          run: () => {
            const row = this.shadowRoot.querySelector(`.le.sw[data-uid="${CSS.escape(uid)}"]`);
            if (row) this._swipe._remove(row);
            else this._removeEntry(uid);
          },
        },
      ],
      x,
      y
    );
  }

  _errLine() {
    return this._err ? `<div class="err">${esc(this._err)}</div>` : '';
  }

  _whoSegs(m, long) {
    return `<div class="segs">${[m.me].concat(m.people.filter((p) => p !== m.me))
      .map((p) => {
        const label = p === m.me ? (long ? 'Log for me' : `Me (${p.name})`) : long ? `Log for ${p.name}` : p.name;
        return `<button class="seg ${this._who === p.key ? 'on' : ''}" data-act="who" data-k="${esc(p.key)}" aria-pressed="${this._who === p.key}">${esc(label)}</button>`;
      })
      .join('')}</div>`;
  }

  _waitBox(m) {
    if (!m.mine.length) return '';
    const n = m.mine.length;
    const what = n === 1 ? `“${esc(chLabel(m.mine[0]))}” is waiting for your score` : `${n} chores are waiting for your score`;
    return `<button class="wbox" data-act="score">${chIcon('clock')}<span class="grow"><span class="nm">${what}</span><span class="sub">Tap to score ${n === 1 ? 'it' : 'them'}</span></span>${icon('chev')}</button>`;
  }

  /* ---------- main page ---------- */

  // The page is built once and its parts are filled in separately, so the search box is never
  // redrawn while someone is typing in it (that would close the phone's keyboard).
  _renderMain(m, force) {
    const root = this.shadowRoot;
    if (!root.querySelector('.p-log')) {
      root.innerHTML = `<style>:host{display:block}${BASE_CSS}${CH_CSS}</style><div class="stack">
        <div class="part p-hero"></div>
        <ha-card><h2>Log a chore</h2><div class="part p-who"></div>
          <div class="sbox">${chIcon('search')}<input id="sq" class="tx" type="search" placeholder="Find a chore" aria-label="Find a chore"
            autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
            <button class="clr" aria-label="Clear the search" hidden>${icon('close')}</button></div>
          <div class="part p-log"></div></ha-card>
        <div class="part p-recent"></div><div class="part p-what"></div></div>`;
      this._parts = {};
      const q = root.querySelector('#sq');
      q.value = this._sq;
      q.addEventListener('input', () => {
        this._sq = q.value;
        this._fillMain(this._m, false);
      });
      q.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          q.blur(); // puts the keyboard away so the results can be seen
        }
      });
      root.querySelector('.clr').addEventListener('click', () => {
        this._sq = '';
        q.value = '';
        this._fillMain(this._m, false);
        q.focus();
      });
    }
    this._fillMain(m, force);
  }

  _fillMain(m, force) {
    const root = this.shadowRoot;
    const parts = this._mainPage(m);
    Object.keys(parts).forEach((k) => {
      if (!force && this._parts[k] === parts[k]) return;
      if (k === 'recent' && this._swipe && this._swipe.busy()) {
        this._parts[k] = null; // drawn once the row is let go of or closed
        return;
      }
      this._parts[k] = parts[k];
      const el = root.querySelector(`.p-${k}`);
      el.innerHTML = parts[k];
      this._wire(el);
    });
    root.querySelector('.clr').hidden = !this._sq;
  }

  _mainPage(m) {
    const now = Date.now();
    const [a, b] = m.people;
    const tot = {};
    const cnt = {};
    m.people.forEach((p) => {
      tot[p.key] = 0;
      cnt[p.key] = 0;
    });
    m.log.filter((e) => now - e.t < 7 * CH_DAY).forEach((e) => {
      if (e.who in tot) {
        tot[e.who] += e.pts || 0;
        cnt[e.who]++;
      }
    });
    const sum = tot[a.key] + tot[b.key];
    const aPct = sum ? Math.round((tot[a.key] / sum) * 100) : 50;
    const verdict = !sum ? 'Nothing logged yet' : Math.abs(aPct - 50) <= 3 ? 'Neck and neck' : `${(tot[a.key] >= tot[b.key] ? a : b).name} +${Math.abs(tot[a.key] - tot[b.key])}`;
    const person = (p) => `<div class="row" style="gap:10px">${chAvatar(p)}<div class="grow"><span class="sub">${esc(p.name)}</span>
      <span class="big" style="color:${p.color}">${tot[p.key]}</span><span class="sub">${cnt[p.key]} chore${cnt[p.key] === 1 ? '' : 's'}</span></div></div>`;

    // Points per week, Monday to Sunday, the last 8 weeks.
    const w0 = new Date();
    w0.setHours(0, 0, 0, 0);
    w0.setDate(w0.getDate() - dayIdx(w0));
    const weeks = [];
    for (let i = 7; i >= 0; i--) {
      const s = new Date(w0);
      s.setDate(s.getDate() - 7 * i);
      weeks.push({ d: s, s: s.getTime(), v: {} });
    }
    m.log.forEach((e) => {
      for (let i = weeks.length - 1; i >= 0; i--) {
        if (e.t >= weeks[i].s) {
          weeks[i].v[e.who] = (weeks[i].v[e.who] || 0) + (e.pts || 0);
          break;
        }
      }
    });
    const max = Math.max(1, ...weeks.map((w) => Math.max(w.v[a.key] || 0, w.v[b.key] || 0)));
    const bars = weeks
      .map((w, i) => {
        const op = i === weeks.length - 1 ? 1 : 0.55;
        const tip = `Week of ${w.d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}: ${a.name} ${w.v[a.key] || 0}, ${b.name} ${w.v[b.key] || 0}`;
        return `<div class="wk" title="${esc(tip)}" role="img" aria-label="${esc(tip)}">${[a, b]
          .map((p) => `<span style="background:${p.color};opacity:${op};height:${(((w.v[p.key] || 0) / max) * 100).toFixed(1)}%"></span>`)
          .join('')}</div>`;
      })
      .join('');
    const labels = weeks
      .map((w, i) => {
        const d = w.d;
        const first = i === 0 || d.getMonth() !== weeks[i - 1].d.getMonth();
        return `<span>${i === weeks.length - 1 ? 'Now' : first ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : d.getDate()}</span>`;
      })
      .join('');

    const hero = `<ha-card style="gap:14px">
      <div class="row"><div class="grow"><h1>Chores</h1><span class="sub" style="font-size:13px">Last 7 days · points from your scores</span></div>
        <button class="icon-btn" data-act="go" data-to="all" aria-label="All chores">${chIcon('list')}</button></div>
      <div class="two">${person(a)}${person(b)}</div>
      <div style="display:flex;flex-direction:column;gap:6px">
        <div class="split"><span style="background:${a.color};width:${aPct}%"></span><span style="background:${b.color};flex:1"></span></div>
        <div class="ends sub"><span>${sum ? `${aPct}%` : ''}</span><span style="color:var(--primary-text-color)">${esc(verdict)}</span><span>${sum ? `${100 - aPct}%` : ''}</span></div>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px"><span class="sub">Points per week</span><div class="chart">${bars}</div><div class="wl">${labels}</div></div>
    </ha-card>`;

    // Log a chore: the chosen person's most-logged chores, then the rest in list order.
    const who = this._who;
    const freq = {};
    m.log.forEach((e) => {
      if (e.who === who && e.chore && m.byKey[e.chore]) freq[e.chore] = (freq[e.chore] || 0) + 1;
    });
    const ranked = Object.keys(freq).sort((x, y) => freq[y] - freq[x] || (m.byKey[y].pts || 0) - (m.byKey[x].pts || 0));
    m.chores.forEach((ch) => ranked.length < 6 && !ranked.includes(ch.key) && ranked.push(ch.key));
    const tile = (ch, hl) => {
      const pts = ch.pts !== null ? `<span class="pts">+${ch.pts}</span>` : `<span class="pts wait">Not scored</span>`;
      return `<button class="tile" data-act="log" data-key="${esc(ch.key)}" aria-label="Log ${esc(chLabel(ch))}"><b>${chHi(ch.name, hl)}</b><span>${pts}<span class="sub">${chHi(ch.size, hl)}</span></span></button>`;
    };
    const tiles = ranked
      .slice(0, 6)
      .map((k) => tile(m.byKey[k], []))
      .join('');
    const whoP = m.people.find((p) => p.key === who);
    const hint = who === m.me.key ? (Object.keys(freq).length ? 'Your most-logged chores. Tap one to log it.' : 'Tap a chore to log it.') : `${whoP.name}'s most-logged chores. Tap one to log it for ${whoP.name}.`;
    const q = this._sq.trim();
    let found;
    if (q) {
      const hits = chSearch(m.chores, q, m.words, (c) => freq[c.key] || 0);
      if (!hits.length)
        found = `<div class="nores"><span class="sub">No chore matches “${esc(q)}”.</span>
          <button class="lnk" data-act="new" data-name="${esc(q)}">${icon('plus')}<span>New chore “${esc(q)}”</span></button></div>`;
      else {
        const vias = [...new Map(hits.flatMap((x) => x.via).map((v) => [v.join('=').toLowerCase(), v])).values()];
        found = `<div class="via"><span class="sub">${hits.length} ${hits.length === 1 ? 'chore matches' : 'chores match'}. Tap one to log it for ${esc(whoP.name)}.</span>${vias
          .map(([f, t]) => `<span class="chip">${esc(f)} = ${esc(t)}</span>`)
          .join('')}</div><div class="tiles">${hits.map((x) => tile(x.c, x.hl)).join('')}</div>`;
      }
    } else found = `<span class="sub">${esc(hint)}</span><div class="tiles">${tiles || '<span class="sub">No chores yet.</span>'}</div>`;
    const toast = this._toast
      ? `<div class="toast" role="status">${chIcon('tick')}<span class="nm grow">${esc(this._toast.text)}</span><button class="ghost" data-act="undo" data-k="${esc(this._toast.k)}">Undo</button></div>`
      : '';
    const whoPart = `<div style="display:flex;flex-direction:column;gap:6px"><span class="sub">Who did it?</span>${this._whoSegs(m, false)}</div>`;
    const logPart = `${found}
      ${toast}${this._errLine()}${this._waitBox(m)}
      <div class="lnks"><button class="lnk" data-act="go" data-to="all">All ${m.chores.length} chores</button>
        <button class="lnk" data-act="new">${icon('plus')}New chore</button></div>`;

    const recent = m.log
      .slice(0, 8)
      .map((e) => {
        const p = m.people.find((x) => x.key === e.who);
        const undo = e.k && e.by === m.me.key && now - e.t < CH_UNDO_MS ? `<button class="ghost" data-act="undo" data-k="${esc(e.k)}">Undo</button>` : '';
        const inner = `${chDot(p)}<div class="grow"><span class="nm">${esc(e.label)}</span><span class="sub">${esc(p ? p.name : e.who)} · ${chWhen(e.t)}${e.logged ? ' · time changed' : ''}</span></div>${undo}
          <span class="pts ${e.pts === null ? 'wait' : ''}">${e.pts === null ? 'Not scored' : `+${e.pts}`}</span>`;
        return chEntryRow(e, p, inner, this._rowFlash(e.uid));
      })
      .join('');
    const recentCard = `<ha-card style="gap:4px">
      <div class="hdr" style="margin-bottom:6px"><h2>Recent</h2><button class="tlink" data-act="go" data-to="history">History</button></div>
      ${recent || '<div class="sub empty">Nothing logged yet.</div>'}
      ${m.log.length ? `<button class="ghost" style="align-self:flex-start;margin-top:8px" data-act="go" data-to="history">Everything you've logged</button>` : ''}
    </ha-card>`;

    // Who does what: share of each group's points, last 7 days.
    const groups = {};
    m.log.filter((e) => now - e.t < 7 * CH_DAY).forEach((e) => {
      const g = (groups[e.group] = groups[e.group] || {});
      g[e.who] = (g[e.who] || 0) + (e.pts || 0);
    });
    const order = (this._cfg.groups || CH_GROUPS).concat(Object.keys(groups).filter((g) => !(this._cfg.groups || CH_GROUPS).includes(g)));
    const rows = order
      .map((g) => {
        const s = groups[g] || {};
        const av = s[a.key] || 0;
        const bv = s[b.key] || 0;
        const t = av + bv;
        return `<div style="display:flex;flex-direction:column;gap:4px">
          <div class="ends"><span class="nm">${esc(g)}</span><span class="sub">${esc(a.name)} ${av} · ${esc(b.name)} ${bv}</span></div>
          <div class="split thin">${t ? `<span style="background:${a.color};width:${((av / t) * 100).toFixed(1)}%"></span><span style="background:${b.color};flex:1"></span>` : ''}</div></div>`;
      })
      .join('');
    const whatCard = `<ha-card><div><h2>Who does what</h2><span class="sub">Share of points, last 7 days</span></div>${rows}</ha-card>`;

    return { hero, who: whoPart, log: logPart, recent: recentCard, what: whatCard };
  }

  /* ---------- all chores ---------- */

  _allPage(m) {
    const now = Date.now();
    const top = `<ha-card>
      <div class="row"><div class="grow"><h2>All chores</h2><span class="sub">Tap a name for its scores. Tap the points to log it.</span></div>
        <button class="ghost" style="height:40px;padding:0 14px" data-act="new">New chore</button></div>
      ${this._whoSegs(m, true)}${this._errLine()}${this._waitBox(m)}</ha-card>`;
    const others = m.chores.filter((c) => chNum(c.scores[m.me.key]) !== null && c.pts === null);
    const waiting = others.length
      ? `<ha-card style="gap:4px"><h2 style="margin-bottom:6px">Waiting for ${esc(m.other.name)}</h2>${others
          .map((c) => `<div class="le"><span class="grow"><span class="nm">${esc(chLabel(c))}</span><span class="sub">You scored it ${c.scores[m.me.key]}. ${esc(m.other.name)}'s score is still to come.</span></span></div>`)
          .join('')}</ha-card>`
      : '';
    const cfgGroups = this._cfg.groups || CH_GROUPS;
    const groups = cfgGroups.concat([...new Set(m.chores.map((c) => c.group))].filter((g) => !cfgGroups.includes(g)));
    const btn = (c) => {
      const f = this._flashes[c.key];
      if (f && f.until > now) return `<button class="lb on" data-act="undo" data-k="${esc(f.k)}" aria-label="Logged. Undo">Logged · undo</button>`;
      const pts = c.pts !== null ? `+${c.pts}` : 'Log';
      return `<button class="lb" data-act="log" data-key="${esc(c.key)}" aria-label="Log ${esc(chLabel(c))}">${c.size ? `${esc(c.size)} ` : ''}${pts}</button>`;
    };
    const cards = groups
      .map((g) => {
        const inG = m.chores.filter((c) => c.group === g);
        if (!inG.length) return '';
        const names = [...new Set(inG.map((c) => c.name))].sort((x, y) => x.localeCompare(y));
        const rows = names
          .map((n) => {
            const vs = inG.filter((c) => c.name === n);
            const single = vs.length === 1 && !vs[0].size;
            let sub;
            let far = false;
            if (single) {
              const c = vs[0];
              if (c.pts === null) sub = chNum(c.scores[m.me.key]) === null ? 'Waiting for your score' : `Waiting for ${m.other.name}'s score`;
              else {
                const s = m.people.map((p) => Number(c.scores[p.key]));
                far = Math.max(...s) - Math.min(...s) >= 3;
                sub = m.people.map((p) => `${p.name} ${c.scores[p.key]}`).join(' · ') + (far ? ' · far apart' : '');
              }
            } else
              sub = vs.map((c) => (c.pts === null ? `${c.size}: waiting` : `${c.size}: ${m.people.map((p) => c.scores[p.key]).join(' + ')}`)).join(' · ');
            return `<div class="crow"><div class="row" style="gap:10px">
                <button class="cname" data-act="details" data-key="${esc(vs[0].key)}"><span class="nm">${esc(n)}</span><span class="sub ${far ? 'far' : ''}">${esc(sub)}</span></button>
                ${single ? btn(vs[0]) : ''}</div>
              ${single ? '' : `<div class="sizes">${vs.map(btn).join('')}</div>`}</div>`;
          })
          .join('');
        return `<ha-card style="gap:0"><h2 style="margin-bottom:6px">${esc(g)}</h2>${rows}</ha-card>`;
      })
      .join('');
    const wl = m.words;
    const wsum = wl.length
      ? wl.slice(0, 4).map((w) => `${w.word} → ${w.finds}`).join(', ') + (wl.length > 4 ? `, and ${wl.length - 4} more` : '')
      : 'None yet. Add one, e.g. so a search for “dog” finds Marcy.';
    const wordsCard = `<ha-card style="padding:4px 16px"><button class="le btn" style="border-top:0" data-act="words">${chIcon('search')}<span class="grow"><span class="nm">Search words</span>
      <span class="sub">${esc(wsum)}</span></span>${icon('chev')}</button></ha-card>`;
    return top + waiting + (cards || '<ha-card><div class="sub">No chores yet. Add one with New chore.</div></ha-card>') + wordsCard;
  }

  /* ---------- history ---------- */

  _renderHistory(m, force) {
    const root = this.shadowRoot;
    if (force || !root.querySelector('.hlist')) {
      root.innerHTML = `<style>:host{display:block}${BASE_CSS}${CH_CSS}</style><div class="stack">
        <ha-card><h2>By month</h2><div class="hmonths" style="display:flex;flex-direction:column;gap:10px"></div></ha-card>
        <div style="display:flex;flex-direction:column;gap:8px;padding:0 4px">
          <label class="sub" for="q">Find a chore</label>
          <input id="q" class="tx" type="search" placeholder="e.g. bedsheets" autocomplete="off">
          <div class="fl hchips"></div></div>
        <div class="herr"></div>
        <div class="hlist stack"></div>
        <div class="hmore" style="display:flex;justify-content:center"></div></div>`;
      const q = root.querySelector('#q');
      q.value = this._q;
      q.addEventListener('input', () => {
        this._q = q.value;
        this._fillHistory(this._m);
      });
    }
    this._fillHistory(m);
  }

  _fillHistory(m) {
    const root = this.shadowRoot;
    const [a, b] = m.people;
    const now = new Date();
    // By month: the last six months that have anything logged.
    const months = {};
    m.log.forEach((e) => {
      const d = new Date(e.t);
      const key = d.getFullYear() * 12 + d.getMonth();
      const mo = (months[key] = months[key] || { d, n: 0, v: {} });
      mo.n++;
      mo.v[e.who] = (mo.v[e.who] || 0) + (e.pts || 0);
    });
    const thisKey = now.getFullYear() * 12 + now.getMonth();
    const keys = Object.keys(months).map(Number).sort((x, y) => y - x).slice(0, 6);
    root.querySelector('.hmonths').innerHTML = keys.length
      ? keys
          .map((k) => {
            const mo = months[k];
            const av = mo.v[a.key] || 0;
            const bv = mo.v[b.key] || 0;
            const t = av + bv || 1;
            const name = mo.d.toLocaleDateString('en-GB', { month: 'long', year: mo.d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
            return `<div style="display:flex;flex-direction:column;gap:4px">
              <div class="ends"><span class="nm">${esc(name)}${k === thisKey ? ' so far' : ''}</span><span class="sub">${mo.n} chore${mo.n === 1 ? '' : 's'}</span></div>
              <div class="split thin"><span style="background:${a.color};width:${((av / t) * 100).toFixed(1)}%"></span><span style="background:${b.color};flex:1"></span></div>
              <div class="ends sub"><span style="color:${a.color}">${esc(a.name)} ${av}</span><span style="color:${b.color}">${esc(b.name)} ${bv}</span></div></div>`;
          })
          .join('')
      : '<div class="sub">Nothing logged yet.</div>';

    const defs = [['all', 'Everyone']].concat(m.people.map((p) => [p.key, p.name]));
    root.querySelector('.hchips').innerHTML = defs
      .map(([id, label]) => `<button class="fc ${this._filter === id ? 'on' : ''}" data-act="filter" data-f="${esc(id)}" aria-pressed="${this._filter === id}">${esc(label)}</button>`)
      .join('');
    root.querySelector('.herr').innerHTML = this._errLine();

    const q = this._q.trim().toLowerCase();
    const keep = m.log.filter((e) => (this._filter === 'all' || e.who === this._filter) && (!q || e.label.toLowerCase().includes(q)));
    const days = [];
    keep.forEach((e) => {
      const dm = new Date(e.t);
      dm.setHours(0, 0, 0, 0);
      const t = dm.getTime();
      if (!days.length || days[days.length - 1].t !== t) days.push({ t, items: [] });
      days[days.length - 1].items.push(e);
    });
    const shown = days.slice(0, this._days);
    // Not under a finger or an open row: it's drawn once that's let go of or closed.
    if (!(this._swipe && this._swipe.busy()))
      root.querySelector('.hlist').innerHTML = shown.length
      ? shown
          .map((day) => {
            const tot = m.people.map((p) => `${p.name} ${day.items.filter((e) => e.who === p.key).reduce((s, e) => s + (e.pts || 0), 0)}`).join(' · ');
            const rows = day.items
              .map((e) => {
                const p = m.people.find((x) => x.key === e.who);
                const inner = `<span class="tm">${clock(new Date(e.t))}</span>${chDot(p)}
                  <span class="nm grow">${esc(e.label)}</span><span class="pts ${e.pts === null ? 'wait' : ''}">${e.pts === null ? 'Not scored' : `+${e.pts}`}</span>`;
                return chEntryRow(e, p, inner, this._rowFlash(e.uid));
              })
              .join('');
            return `<ha-card style="gap:0"><div class="hdr" style="margin-bottom:4px;align-items:baseline"><h2>${esc(chDayTitle(day.t))}</h2><span class="sub">${esc(tot)}</span></div>${rows}</ha-card>`;
          })
          .join('')
      : `<ha-card><div class="sub">${m.log.length ? 'Nothing logged that matches.' : 'Nothing logged yet.'}</div></ha-card>`;
    root.querySelector('.hmore').innerHTML = days.length > shown.length ? `<button class="ghost" style="height:40px;padding:0 16px" data-act="more">Older days</button>` : '';
    ['.hchips', '.hlist', '.hmore'].forEach((s) => this._wire(root.querySelector(s)));
  }
}

class ChoresDialog extends HTMLElement {
  show(card, mode, opts = {}) {
    this._card = card;
    this._hass = card._hass;
    this._mode = mode;
    this._o = opts;
    this._i = 0;
    this._group = (card._cfg.groups || CH_GROUPS)[0];
    this._name = opts.name || '';
    this._wf = '';
    this._wt = '';
    this._score = null;
    this._phase = 'ask';
    this._edits = {};
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `<style>${BASE_CSS}${GRAPH_CSS}${CH_CSS}.sheet{gap:14px}.body{display:flex;flex-direction:column;gap:14px}</style>
      <div class="scrim"></div>
      <div class="sheet" role="dialog" aria-modal="true">
        <div class="top"><div class="ttl"></div><button class="x" aria-label="Close">${icon('close')}</button></div>
        <div class="body"></div>
      </div>`;
    const r = this.shadowRoot;
    if (mode === 'entry') {
      const e = this._model().log.find((x) => x.uid === opts.uid);
      this._pick = e ? chPickFrom(e.t, !!opts.changing) : { changing: false };
    }
    // Only a click that started on the scrim closes it: a hold opens the dialog under the finger, and letting go mustn't close it.
    const scrim = r.querySelector('.scrim');
    scrim.addEventListener('pointerdown', () => (this._scrimDown = true));
    scrim.addEventListener('click', () => this._scrimDown && this.close());
    r.querySelector('.x').addEventListener('click', () => this.close());
    this._onKey = (e) => e.key === 'Escape' && this.close();
    document.addEventListener('keydown', this._onKey);
    document.body.appendChild(this);
    this._unsub = [chSubscribe(this._hass, () => this._live())];
    this._render();
    const first = mode === 'new' || (mode === 'entry' && opts.changing) ? r.querySelector('input.tx') : null;
    (first || r.querySelector('.x')).focus();
  }

  update(hass) {
    this._hass = hass;
  }

  close() {
    document.removeEventListener('keydown', this._onKey);
    (this._unsub || []).forEach((u) => u());
    this.remove();
    this.dispatchEvent(new Event('closed'));
  }

  get _cfg() {
    return this._card._cfg;
  }

  _model() {
    return chModel(this._hass, this._cfg);
  }

  // Redraw on list changes only where nothing is being typed or picked.
  _live() {
    if (this._mode === 'entry' && this._pick && this._pick.changing && this.shadowRoot.querySelector('#tIn') && this._model().log.some((x) => x.uid === this._o.uid))
      this._prev(); // the time boxes may be in use: only the preview changes
    else if (this._mode === 'entry' || this._mode === 'details') this._render();
    else if (this._mode === 'words') {
      // Only the list: the boxes may be being typed in.
      const l = this.shadowRoot.querySelector('.wlist');
      if (!l) return;
      l.innerHTML = this._wordRows(this._model());
      l.querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', () => this._act(el.dataset.act, el.dataset)));
    }
  }

  _render() {
    const r = this.shadowRoot;
    const m = this._model();
    const [ttl, body] = this[`_page_${this._mode}`](m);
    r.querySelector('.ttl').textContent = ttl;
    r.querySelector('[role=dialog]').setAttribute('aria-label', ttl);
    r.querySelector('.body').innerHTML = body + (this._err ? `<div class="err">${esc(this._err)}</div>` : '');
    r.querySelectorAll('.body [data-act]').forEach((el) => el.addEventListener('click', () => this._act(el.dataset.act, el.dataset)));
    const wf = r.querySelector('#wf');
    const wt = r.querySelector('#wt');
    if (wf && wt) {
      const sync = () => {
        this._wf = wf.value;
        this._wt = wt.value;
        const add = r.querySelector('[data-act=addword]');
        if (add) add.disabled = !(this._wf.trim() && this._wt.trim());
      };
      wf.value = this._wf;
      wt.value = this._wt;
      [wf, wt].forEach((el) => el.addEventListener('input', sync));
      wf.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), wt.focus()));
      wt.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), this._act('addword', {})));
    }
    // The time boxes: typing only changes the preview and the button, so a phone's picker stays open.
    [
      ['#tIn', 'time'],
      ['#dIn', 'date'],
    ].forEach(([sel, k]) => {
      const el = r.querySelector(sel);
      if (!el) return;
      const set = () => {
        this._pick[k] = el.value;
        this._prev();
      };
      el.addEventListener('input', set);
      el.addEventListener('change', set);
      el.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), this._act('settime', {})));
    });
    const name = r.querySelector('#cname');
    if (name) {
      name.value = this._name;
      name.addEventListener('input', () => {
        this._name = name.value;
        const add = r.querySelector('[data-act=add]');
        if (add) add.disabled = !(this._name.trim() && this._score);
      });
    }
  }

  _scoreGrid(m) {
    return `<div class="scores" style="--c:${m.me.color}">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
      .map((v) => `<button class="sc ${this._score === v ? 'on' : ''}" data-act="pick" data-v="${v}" aria-pressed="${this._score === v}">${v}</button>`)
      .join('')}</div>`;
  }

  _bars(m, c) {
    return `<div class="bars">${m.people
      .map((p) => `<div class="row"><span class="who">${esc(p.name)}</span><span class="track"><span style="background:${p.color};width:${Number(c.scores[p.key]) * 10}%"></span></span><span class="v">${esc(c.scores[p.key])}</span></div>`)
      .join('')}</div>`;
  }

  _page_new(m) {
    if (this._phase === 'done') {
      const c = m.byKey[this._newKey];
      return [
        'Chore added',
        `<div class="sub" style="font-size:14px;color:var(--primary-text-color)">${esc(c ? chLabel(c) : this._name)} is on the list.</div>
         <div class="sub">${esc(m.other.name)} has been asked to score it too. You can log it already: its points are added once ${esc(m.other.name)} has scored it.</div>
         <button class="pri" data-act="close">Done</button>`,
      ];
    }
    const groups = this._cfg.groups || CH_GROUPS;
    return [
      'New chore',
      `<div style="display:flex;flex-direction:column;gap:6px"><label class="sub" for="cname">What is it?</label><input id="cname" class="tx" type="text" autocomplete="off" placeholder="e.g. Ironing"></div>
       <div style="display:flex;flex-direction:column;gap:6px"><span class="sub">Group</span><div class="fl">${groups
         .map((g) => `<button class="fc ${this._group === g ? 'on' : ''}" data-act="group" data-g="${esc(g)}">${esc(g)}</button>`)
         .join('')}</div></div>
       <div><div class="nm" style="font-weight:500">How hard is it for you?</div><div class="sub">1 is very easy, 10 is very hard. ${esc(m.other.name)} won't see your score until they've given theirs.</div></div>
       ${this._scoreGrid(m)}
       <button class="pri" data-act="add" ${this._name.trim() && this._score ? '' : 'disabled'}>Add and ask ${esc(m.other.name)}</button>`,
    ];
  }

  _page_score(m) {
    const keys = this._o.keys || [];
    const c = m.byKey[keys[this._i]];
    const left = keys.slice(this._i + 1).filter((k) => m.byKey[k] && chNum(m.byKey[k].scores[m.me.key]) === null).length;
    const next = left ? `<button class="pri" data-act="next">Next (${left} more)</button>` : `<button class="pri" data-act="close">Done</button>`;
    if (!c) return ['Score a chore', `<div class="sub">That chore isn't on the list any more.</div>${next}`];
    if (this._phase === 'done') {
      if (c.pts === null)
        return [chLabel(c), `<div class="sub" style="font-size:14px;color:var(--primary-text-color)">Saved: you scored it ${esc(c.scores[m.me.key])}.</div><div class="sub">Its points are set once ${esc(m.other.name)} has scored it too.</div>${next}`];
      const s = m.people.map((p) => Number(c.scores[p.key]));
      const gap = Math.max(...s) - Math.min(...s);
      return [
        `${chLabel(c)} is ready`,
        `${this._bars(m, c)}<div class="total"><b>${c.pts}</b><span class="sub">points each time: your scores added together</span></div>
         <div class="sub">${gap >= 3 ? `Your scores are ${gap} apart. Worth a chat: either of you can change your score from All chores.` : 'Your scores are close.'}</div>${next}`,
      ];
    }
    const by = m.people.find((p) => p.key === c.by);
    return [
      chLabel(c),
      `<div class="sub">${by && by !== m.me ? `${esc(by.name)} added it to ${esc(c.group)}.` : esc(c.group)} How hard is it for you? 1 is very easy, 10 is very hard.</div>
       ${this._scoreGrid(m)}<button class="pri" data-act="save" ${this._score ? '' : 'disabled'}>Save my score</button>`,
    ];
  }

  _page_details(m) {
    const first = m.byKey[this._o.key];
    if (!first) return ['Chore', `<div class="sub">That chore isn't on the list any more.</div><button class="pri" data-act="close">Done</button>`];
    const vs = m.chores.filter((c) => c.name === first.name && c.group === first.group);
    const done = m.log.filter((e) => vs.some((c) => c.key === e.chore));
    const last = done[0];
    const lastP = last && m.people.find((p) => p.key === last.who);
    const rows = vs
      .map((c) => {
        const mine = this._edits[c.key] !== undefined ? this._edits[c.key] : chNum(c.scores[m.me.key]);
        const theirs = m.people.filter((p) => p !== m.me).map((p) => `${p.name} ${chNum(c.scores[p.key]) === null ? 'not yet' : c.scores[p.key]}`).join(' · ');
        const pts = c.pts !== null ? `${c.pts} points` : 'not scored yet';
        return `<div class="var"><div class="grow"><span class="nm">${esc(c.size ? c.size.charAt(0).toUpperCase() + c.size.slice(1) : 'Your score')}</span><span class="sub">${esc(theirs)} · ${esc(pts)}</span></div>
          <button class="stp" data-act="step" data-key="${esc(c.key)}" data-d="-1" aria-label="Lower my score" ${mine <= 1 ? 'disabled' : ''}>−</button>
          <span class="val" style="color:${m.me.color}">${mine === null ? '–' : mine}</span>
          <button class="stp" data-act="step" data-key="${esc(c.key)}" data-d="1" aria-label="Raise my score" ${mine >= 10 ? 'disabled' : ''}>+</button></div>`;
      })
      .join('');
    const changed = Object.keys(this._edits).some((k) => m.byKey[k] && this._edits[k] !== chNum(m.byKey[k].scores[m.me.key]));
    return [
      first.name,
      `<div class="sub">${esc(first.group)} · ${done.length ? `logged ${done.length} time${done.length === 1 ? '' : 's'}, last by ${esc(lastP ? lastP.name : last.who)} ${esc(chWhen(last.t).replace(/^(Today|Yesterday)/, (x) => x.toLowerCase()))}` : 'never logged'}</div>
       <div><span class="sub">Your score${vs.length > 1 ? 's' : ''} (the − and + change ${vs.length > 1 ? 'them' : 'it'}). Points are everyone's scores added together.</span>${rows}</div>
       <button class="pri" data-act="savescores" ${changed ? '' : 'disabled'}>Save my score${vs.length > 1 ? 's' : ''}</button>
       <div class="sub">Changing a score doesn't change points already logged.</div>
       <button class="sec danger" data-act="delete">${this._confirm ? 'Tap again to delete it' : `Delete ${vs.length > 1 ? 'this chore and its sizes' : 'this chore'}`}</button>`,
    ];
  }

  _wordRows(m) {
    return (
      m.words
        .map((w) => {
          const t = String(w.finds).toLowerCase();
          const n = m.chores.filter((c) => c.words.some((cw) => cw.startsWith(t))).length;
          return `<div class="var"><div class="grow"><span class="nm">${esc(w.word)} <span class="sub">→</span> ${esc(w.finds)}</span>
            <span class="sub">${n ? `Finds ${n} chore${n === 1 ? '' : 's'}` : 'No chore has this word yet'}</span></div>
            <button class="stp" data-act="unword" data-w="${esc(w.word)}" data-f="${esc(w.finds)}" aria-label="Remove ${esc(w.word)} → ${esc(w.finds)}">${icon('close')}</button></div>`;
        })
        .join('') || '<div class="sub empty">No search words yet.</div>'
    );
  }

  _page_words(m) {
    return [
      'Search words',
      `<div class="sub">Searching for the word on the left also finds chores with the word on the right. You share this list.</div>
       <div class="wlist">${this._wordRows(m)}</div>
       <div style="display:flex;flex-direction:column;gap:8px"><span class="nm" style="font-weight:500">Add one</span>
         <div class="addw"><input id="wf" class="tx" type="text" placeholder="e.g. pup" aria-label="Search word" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="next">
           <span class="sub">→</span><input id="wt" class="tx" type="text" placeholder="e.g. Marcy" aria-label="Word it finds" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done"></div>
         <button class="pri" data-act="addword" ${this._wf.trim() && this._wt.trim() ? '' : 'disabled'}>Add</button></div>`,
    ];
  }

  _page_entry(m) {
    const e = m.log.find((x) => x.uid === this._o.uid);
    if (!e) return ['Entry', `<div class="sub">This entry has been removed.</div><button class="pri" data-act="close">Done</button>`];
    const p = m.people.find((x) => x.key === e.who);
    const by = m.people.find((x) => x.key === e.by);
    const d = new Date(e.t);
    const pk = this._pick;
    let change = `<button class="sec" data-act="change">${chIcon('clock')}Change the time</button>`;
    if (pk.changing) {
      const st = chPickStatus(pk, e, m);
      change = `<div class="box">
        <span class="lbl">When did ${esc(p ? p.name : e.who)} do it?</span>
        <div class="fl" role="group" aria-label="Day">${['Today', 'Yesterday', 'Another day']
          .map((n, i) => `<button class="fc ${pk.day === i ? 'on' : ''}" data-act="day" data-day="${i}" aria-pressed="${pk.day === i}">${n}</button>`)
          .join('')}</div>
        <div class="${pk.day === 2 ? 'two' : ''}">${pk.day === 2 ? `<input class="tx" type="date" id="dIn" value="${esc(pk.date)}" aria-label="Date">` : ''}
          <input class="tx" type="time" id="tIn" value="${esc(pk.time)}" aria-label="Time"></div>
        <div class="prev${st.bad ? ' bad' : ''}" id="prev" role="status">${st.prev}</div>
        <button class="pri" id="save" data-act="settime" ${st.ok ? '' : 'disabled'}>Set time</button></div>`;
    }
    return [
      e.label,
      `<div class="sub" style="font-size:14px;color:var(--primary-text-color)">${esc(p ? p.name : e.who)} · ${esc(d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))} at ${clock(d)}</div>
       <div class="sub">${e.pts === null ? 'Not scored yet' : `${e.pts} points`}${by && by !== p ? ` · logged by ${esc(by.name)}` : ''}</div>
       ${e.logged ? `<div class="sub">Logged ${esc(chWhenLow(e.logged))}, time set afterwards.</div>` : ''}
       ${change}
       <button class="sec danger${this._confirm ? ' arm' : ''}" data-act="remove">${this._confirm ? 'Tap again to remove it' : 'Remove this entry'}</button>
       <button class="sec" data-act="close">Close</button>`,
    ];
  }

  // Only the preview and the Set time button, so the time boxes aren't redrawn while in use.
  _prev() {
    const r = this.shadowRoot;
    const prev = r.querySelector('#prev');
    const save = r.querySelector('#save');
    const m = this._model();
    const e = m.log.find((x) => x.uid === this._o.uid);
    if (!prev || !save || !e) return;
    const st = chPickStatus(this._pick, e, m);
    prev.innerHTML = st.prev;
    prev.classList.toggle('bad', st.bad);
    save.disabled = !st.ok;
  }

  async _act(a, d) {
    const h = this._hass;
    const cfg = this._cfg;
    const m = this._model();
    this._err = null;
    try {
      if (a === 'close') return this.close();
      if (a === 'pick') this._score = Number(d.v);
      else if (a === 'addword') {
        const word = this._wf.trim();
        const finds = this._wt.trim();
        if (!word || !finds) return;
        if (/\s/.test(word) || /\s/.test(finds)) throw new Error('one word on each side, please');
        if (m.words.some((w) => w.word.toLowerCase() === word.toLowerCase() && w.finds.toLowerCase() === finds.toLowerCase())) throw new Error(`${word} already finds ${finds}`);
        await h.callService('hearth', 'add_search_word', { word, finds });
        this._wf = '';
        this._wt = '';
      } else if (a === 'unword') await h.callService('hearth', 'remove_search_word', { word: d.w, finds: d.f });
      else if (a === 'group') this._group = d.g;
      else if (a === 'next') {
        this._i++;
        while (this._i < (this._o.keys || []).length && !(m.byKey[this._o.keys[this._i]] && chNum(m.byKey[this._o.keys[this._i]].scores[m.me.key]) === null)) this._i++;
        this._phase = 'ask';
        this._score = null;
      } else if (a === 'add') {
        const name = this._name.trim().replace(/\s+/g, ' ');
        if (!name || !this._score) return;
        if (m.chores.some((c) => chLabel(c).toLowerCase() === name.toLowerCase())) throw new Error(`there's already a chore called ${name}`);
        let key = chSlug(name);
        for (let n = 2; m.byKey[key]; n++) key = `${chSlug(name)}-${n}`;
        await h.callService('hearth', 'add_chore', { name, group: this._group, key, scores: { [m.me.key]: this._score }, added_by: m.me.key });
        this._newKey = key;
        this._phase = 'done';
        chNotify(h, m.other, 'New chore', `${m.me.name} added “${name}” to ${this._group}. How hard is it for you, 1 to 10?`, `${chPath(cfg, 'all')}?score=${encodeURIComponent(key)}`);
      } else if (a === 'save') {
        const c = m.byKey[(this._o.keys || [])[this._i]];
        if (!c || !this._score) return;
        await chSetScore(h, c, m.me.key, this._score);
        this._phase = 'done';
        const after = { ...c, scores: { ...c.scores, [m.me.key]: this._score } };
        const pts = chPoints(after, m.people);
        const adder = m.people.find((p) => p.key === c.by);
        if (pts !== null && adder && adder !== m.me)
          chNotify(h, adder, 'Chore scored', `${m.me.name} scored “${chLabel(c)}” ${this._score}. With yours that makes ${pts} points.`, chPath(cfg, 'all'));
        await new Promise((r) => setTimeout(r, 400)); // let the update come back before showing the result
      } else if (a === 'step') {
        const c = m.byKey[d.key];
        const cur = this._edits[d.key] !== undefined ? this._edits[d.key] : chNum(c.scores[m.me.key]) || 5;
        this._edits[d.key] = clamp(cur + Number(d.d), 1, 10);
      } else if (a === 'savescores') {
        for (const k of Object.keys(this._edits)) {
          const c = m.byKey[k];
          if (c && this._edits[k] !== chNum(c.scores[m.me.key])) await chSetScore(h, c, m.me.key, this._edits[k]);
        }
        this._edits = {};
      } else if (a === 'delete') {
        if (!this._confirm) {
          this._confirm = true;
          setTimeout(() => {
            this._confirm = false;
            if (this.isConnected) this._render();
          }, 4000);
        } else {
          const first = m.byKey[this._o.key];
          const keys = m.chores.filter((c) => first && c.name === first.name && c.group === first.group).map((c) => c.key);
          if (keys.length) await h.callService('hearth', 'delete_chore', { chore: keys });
          return this.close();
        }
      } else if (a === 'remove') {
        if (!this._confirm) {
          this._confirm = true;
          setTimeout(() => {
            this._confirm = false;
            if (this.isConnected) this._render();
          }, 4000);
        } else {
          this.close();
          return this._card._removeEntry(this._o.uid);
        }
      } else if (a === 'change') {
        this._pick.changing = true;
        this._render();
        const t = this.shadowRoot.querySelector('#tIn');
        if (t) t.focus();
        return;
      } else if (a === 'day') this._pick.day = Number(d.day);
      else if (a === 'settime') {
        const e = m.log.find((x) => x.uid === this._o.uid);
        if (!e || !chPickStatus(this._pick, e, m).ok) return;
        const t = chPicked(this._pick);
        await chSetEntryTime(h, e.uid, t);
        this.close();
        return this._card._moved(e, t);
      }
    } catch (e) {
      this._err = `Didn't work: ${(e && e.message) || e}`;
    }
    this._render();
  }
}

if (!customElements.get('chores-card')) customElements.define('chores-card', ChoresCard);
if (!customElements.get('chores-dialog')) customElements.define('chores-dialog', ChoresDialog);
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === 'chores-card')) {
  window.customCards.push({ type: 'chores-card', name: 'Chores', description: "Log who's done which chore, with points from both people's scores: overview, all chores and history pages." });
}

if (!customElements.get('heating-history-dialog')) customElements.define('heating-history-dialog', HeatingHistoryDialog);
if (!customElements.get('heating-thermostat-card')) customElements.define('heating-thermostat-card', HeatingThermostatCard);
if (!customElements.get('heating-house-card')) customElements.define('heating-house-card', HeatingHouseCard);
if (!customElements.get('heating-hot-water-card')) customElements.define('heating-hot-water-card', HeatingHotWaterCard);
if (!customElements.get('heating-schedule-card')) customElements.define('heating-schedule-card', HeatingScheduleCard);

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === 'heating-thermostat-card')) {
  window.customCards.push(
    {
      type: 'heating-thermostat-card',
      name: 'Heating thermostat',
      description: 'Schedule-first thermostat dial with a temporary override countdown.',
    },
    {
      type: 'heating-schedule-card',
      name: 'Heating schedule',
      description: 'Timeline editor for a Schedule helper with per-period temperatures (or on/off periods).',
    }
  );
}
if (!window.customCards.some((c) => c.type === 'heating-house-card')) {
  window.customCards.push({
    type: 'heating-house-card',
    name: 'Heating house',
    description: 'Two-storey house with average temperature per floor and the outside temperature.',
  });
}
if (!window.customCards.some((c) => c.type === 'heating-hot-water-card')) {
  window.customCards.push({
    type: 'heating-hot-water-card',
    name: 'Hot water',
    description: 'Schedule-first hot water on/off with a boost / turn-off override countdown.',
  });
}

console.info(`%c HEARTH %c ${HC_VERSION} `, 'background:#ff8100;color:#1c1d20;font-weight:600', 'background:#333;color:#fff');
