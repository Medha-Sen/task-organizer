import { decryptText, encryptWithKey, newKey } from './crypto.js';
import { buildICS, outlookLink, downloadFile } from './ics.js';
import { ghGet, ghPut, ghTest } from './github.js';

/* ============================== storage & settings ============================== */
const LS = {
  get(k, d = null) { try { const v = localStorage.getItem('to.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('to.' + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem('to.' + k); },
};

function detectRepo() {
  const h = location.hostname;
  if (!h.endsWith('.github.io')) return {};
  const owner = h.split('.')[0];
  const seg = location.pathname.split('/').filter(Boolean)[0];
  return { owner, repo: seg && !seg.includes('.') ? seg : h };
}
function settings() {
  return { name: '', branch: 'main', path: 'data/tasks.enc', token: '', weekly: 40, daily: 8, outlook: 'office', ...detectRepo(), ...LS.get('settings', {}) };
}
const canSync = () => { const s = settings(); return !!(s.token && s.owner && s.repo); };

/* ============================== constants ============================== */
const STATUSES = [
  { id: 'not-started', label: 'Not started' },
  { id: 'in-progress', label: 'In progress' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'in-review', label: 'In review' },
  { id: 'done', label: 'Done' },
];
const ST = Object.fromEntries(STATUSES.map((s) => [s.id, s]));
const REMINDERS = [[-1, 'No reminder'], [0, 'At time of event'], [15, '15 min before'], [60, '1 hour before'], [180, '3 hours before'],
  [1440, '1 day before'], [2880, '2 days before'], [10080, '1 week before']];
const DEFAULT_CATEGORIES = [
  { id: 'research', name: 'Research', color: '#3b82f6' },
  { id: 'writing', name: 'Writing', color: '#f97316' },
  { id: 'admin', name: 'Admin', color: '#94a3b8' },
];
const PALETTE = ['#f97316', '#3b82f6', '#14b8a6', '#22c55e', '#ec4899', '#a855f7', '#eab308', '#ef4444', '#06b6d4', '#94a3b8'];

/* ============================== helpers ============================== */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => { try { const x = new URL(u); return ['http:', 'https:', 'mailto:'].includes(x.protocol) ? x.href : null; } catch { return null; } };
const uid = () => Math.random().toString(36).slice(2, 10);
const sum = (a, f = (x) => x) => a.reduce((s, x) => s + f(x), 0);
const num = (v) => (v === '' || v == null ? 0 : +v || 0);
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dayDiff = (a, b) => Math.round((b - a) / 864e5);
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const startOfWeek = (d) => addDays(d, -((d.getDay() + 6) % 7));
const fmt = (s, o = { month: 'short', day: 'numeric' }) => (s ? parse(s).toLocaleDateString(undefined, o) : '—');
const fmtDT = (isoStr) => new Date(isoStr).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function rel(s) {
  const n = dayDiff(today(), parse(s));
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return '1 day overdue';
  return n > 0 ? `in ${n} days` : `${-n} days overdue`;
}
const spanDays = (x) => dayDiff(parse(x.start), parse(x.due)) + 1;
const hrs = (h) => (Math.round(h * 10) / 10).toString();

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast show ${kind}`;
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = 'toast'), kind === 'error' ? 6000 : 3500);
}

/* ============================== state ============================== */
const S = {
  data: null, crypt: null, sha: null, pass: null,
  dirty: false, syncing: false, syncErr: false,
  rev: 0,          // goes up with every edit, so edits made during a save are not marked as saved
  conflict: false, // someone else saved first; automatic saving waits until that is resolved
  sent: null,      // version ID of this tab's last upload
  prev: null, savedAt: 0, // version it replaced, and when
  view: ['calendar', 'week', 'timeline', 'checklist'].includes(LS.get('view')) ? LS.get('view') : 'calendar',
  cursor: today(),
  hidden: new Set(LS.get('hidden', [])),
  showSub: LS.get('showSub', true),
  hideDone: LS.get('hideDone', false),
  expanded: new Set(LS.get('expanded', [])),
  zoom: LS.get('zoom', 12),
  wlRemaining: LS.get('wlRemaining', false),
  search: '',
};

const catOf = (id) => S.data.categories.find((c) => c.id === id) || { id, name: 'Uncategorised', color: '#888888' };
// A category may belong to a group (e.g. "Conference"); shown as "Conference · Poster" where the group is not visible.
const catLabel = (c) => (c.group ? `${c.group} · ${c.name}` : c.name);
const findTask = (id) => S.data.tasks.find((t) => t.id === id);
const isDone = (x) => x.status === 'done';
const myName = () => settings().name || 'Me';

function taskVisible(t) {
  if (S.hidden.has(t.category)) return false;
  if (S.search) {
    const hay = [t.title, t.description, t.statusNote, ...t.subtasks.map((s) => `${s.title} ${s.description} ${s.statusNote || ''}`)].join(' ').toLowerCase();
    if (!hay.includes(S.search.toLowerCase())) return false;
  }
  return true;
}

/** Schedulable items: subtasks (or tasks without subtasks). */
function leafItems({ sub = S.showSub, includeDone = !S.hideDone } = {}) {
  const out = [];
  for (const t of S.data.tasks) {
    if (!taskVisible(t)) continue;
    const color = catOf(t.category).color;
    if (sub && t.subtasks.length) {
      for (const s of t.subtasks) out.push({ kind: 'sub', task: t, sub: s, title: s.title, start: s.start, due: s.due, hours: num(s.hours), status: s.status, color, parent: t.title });
    } else {
      out.push({ kind: 'task', task: t, sub: null, title: t.title, start: t.start, due: t.due, dueTime: t.dueTime, hours: num(t.hours), status: t.status, color, parent: '' });
    }
  }
  return out.filter((x) => x.start && x.due && (includeDone || !isDone(x)));
}
const openAttrs = (x) => `data-act="open" data-t="${x.task.id}" data-s="${x.sub ? x.sub.id : ''}"`;

function progress(t) {
  if (!t.subtasks.length) return isDone(t) ? 100 : num(t.progress);
  const w = (s) => num(s.hours) || 1;
  const tot = sum(t.subtasks, w);
  return Math.round((100 * sum(t.subtasks.filter(isDone), w)) / tot);
}
const overdue = (x) => !isDone(x) && x.due && x.due < iso(today());

function normalize(d) {
  d.version ??= 1;
  d.meta ??= {};
  d.categories ??= structuredClone(DEFAULT_CATEGORIES);
  d.tasks ??= [];
  for (const t of d.tasks) {
    t.id ??= uid(); t.links ??= []; t.subtasks ??= []; t.comments ??= []; t.history ??= [];
    t.status ??= 'not-started'; t.reminder ??= 1440; t.statusNote ??= ''; t.description ??= '';
    for (const s of t.subtasks) { s.id ??= uid(); s.links ??= []; s.status ??= 'not-started'; s.statusNote ??= ''; s.description ??= ''; }
  }
  return d;
}

/* ============================== mutations ============================== */
let draftTimer;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(async () => {
    const text = await encryptWithKey(S.crypt, S.data);
    if (S.dirty) LS.set('draft', { text, at: Date.now(), base: S.sha, sent: S.sent });
  }, 500);
}
function touch() {
  S.data.meta.updated = new Date().toISOString();
  S.dirty = true;
  S.rev++;
  saveDraft();
  queueSave();
  render();
}
/** Save to GitHub once editing has paused. Needs a token; waits while a conflict is unresolved. */
const AUTOSAVE_MS = 10000;
let autoTimer;
function queueSave(ms = AUTOSAVE_MS) {
  clearTimeout(autoTimer);
  if (!S.dirty || S.conflict || !canSync()) return;
  autoTimer = setTimeout(() => { if (S.dirty && !S.conflict && canSync() && navigator.onLine) sync(true); }, ms);
}
const modalOpen = () => !!$('#modal-root').innerHTML;
function logTo(t, text) { t.history.push({ at: new Date().toISOString(), by: myName(), text }); }

function rollup(t) {
  if (!t.subtasks.length) return;
  const all = t.subtasks.every(isDone);
  if (all && !isDone(t)) { t.status = 'done'; logTo(t, 'All subtasks done → Done'); }
  else if (!all && isDone(t)) t.status = 'in-progress';
  else if (t.status === 'not-started' && t.subtasks.some((s) => s.status !== 'not-started')) t.status = 'in-progress';
}

function quickStatus(tid, sid, status) {
  const t = findTask(tid);
  if (!t) return;
  const s = sid ? t.subtasks.find((x) => x.id === sid) : null;
  const tgt = s || t;
  if (tgt.status === status) return;
  const prev = tgt.status;
  tgt.status = status;
  logTo(t, `${s ? `“${s.title}”: ` : ''}${ST[prev].label} → ${ST[status].label}`);
  if (!s && status === 'done' && t.subtasks.some((x) => !isDone(x)) && confirm('Mark all its subtasks done too?')) {
    t.subtasks.forEach((x) => (x.status = 'done'));
  }
  if (s) rollup(t);
  touch();
}

/* ============================== rendering ============================== */
const statusSelect = (val, attrs) =>
  `<select class="status-sel st-${val}" ${attrs} aria-label="Status">${STATUSES.map((s) => `<option value="${s.id}" ${s.id === val ? 'selected' : ''}>${s.label}</option>`).join('')}</select>`;

function linksHtml(links) {
  const ok = (links || []).filter((l) => safeUrl(l.url));
  if (!ok.length) return '';
  return `<div class="links-view">${ok.map((l) => `<a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">
    <svg viewBox="0 0 24 24"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg>${esc(l.label || l.url)}</a>`).join('')}</div>`;
}

function render() {
  if (!S.data) return;
  $('#doc-title').textContent = S.data.meta.title || 'Task Organizer';
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.v === S.view));
  $$('[data-chg="opt"]').forEach((c) => (c.checked = !!S[c.dataset.k]));
  const navOn = ['calendar', 'week'].includes(S.view);
  $('#navgrp').style.visibility = navOn ? 'visible' : 'hidden';
  $('#nav-label').textContent = S.view === 'calendar'
    ? S.cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    : (() => { const ws = startOfWeek(S.cursor); return `${fmt(iso(ws))} – ${fmt(iso(addDays(ws, 6)), { month: 'short', day: 'numeric', year: 'numeric' })}`; })();
  renderSync();
  renderSidebar();
  const m = $('#main');
  const tl = $('.tl-scroll', m);
  const keep = { top: m.scrollTop, left: tl ? tl.scrollLeft : null };
  ({ calendar: renderMonth, week: renderWeek, timeline: renderTimeline, checklist: renderChecklist }[S.view] || renderMonth)(m);
  m.scrollTop = keep.top;
  const tl2 = $('.tl-scroll', m);
  if (tl2 && keep.left != null) tl2.scrollLeft = keep.left;
}

function renderSync() {
  const b = $('#sync-btn');
  const sync = canSync();
  b.className = 'btn sync';
  b.title = '';
  if (S.syncing) { b.textContent = 'Saving…'; b.classList.add('busy'); }
  else if (S.conflict) { b.textContent = 'Resolve save'; b.title = 'Someone else saved first. Click to choose which version to keep.'; b.classList.add('err'); }
  else if (S.syncErr) { b.textContent = 'Retry save'; b.classList.add('err'); }
  else if (S.dirty) { b.textContent = sync ? 'Save now' : 'Save…'; if (sync) b.title = 'Saves by itself about 10 seconds after your last change'; b.classList.add('dirty'); }
  else { b.textContent = sync ? 'Saved ✓' : 'Up to date'; b.title = 'Click to check for newer changes'; }
  $('#banner').innerHTML = sync ? '' : `View mode — edits stay in this browser. <a href="#" data-act="settings">Connect GitHub</a> to save.`;
}

/* ---------- sidebar ---------- */
function renderSidebar() {
  const sb = $('#sidebar');
  const td = iso(today());
  const keys = S.data.tasks.filter((t) => t.milestone && !isDone(t) && t.due >= td).sort((a, b) => a.due.localeCompare(b.due));
  const horizon = iso(addDays(today(), 14));
  const up = leafItems({ sub: true, includeDone: false }).filter((x) => x.due <= horizon).sort((a, b) => a.due.localeCompare(b.due)).slice(0, 14);
  let prevGroup = null;
  const cats = S.data.categories.map((c) => {
    let head = '';
    if ((c.group || '') !== prevGroup) {
      prevGroup = c.group || '';
      if (c.group) {
        const ids = S.data.categories.filter((x) => x.group === c.group).map((x) => x.id);
        const allOff = ids.every((id) => S.hidden.has(id));
        head = `<button class="cat-group ${allOff ? 'off' : ''}" data-act="toggle-group" data-g="${esc(c.group)}" title="${allOff ? 'Show' : 'Hide'} all of ${esc(c.group)}">${esc(c.group)}</button>`;
      }
    }
    const ts = S.data.tasks.filter((t) => t.category === c.id);
    const tot = sum(ts, (t) => num(t.hours) || 1);
    const done = sum(ts, (t) => ((num(t.hours) || 1) * progress(t)) / 100);
    const pct = tot ? Math.round((100 * done) / tot) : 0;
    const off = S.hidden.has(c.id);
    return `${head}<button class="cat ${off ? 'off' : ''} ${c.group ? 'in-group' : ''}" data-act="toggle-cat" data-c="${c.id}" style="--c:${c.color}" title="${off ? 'Show' : 'Hide'} ${esc(catLabel(c))}">
      <span class="dot"></span><span class="cname">${esc(c.name)}</span><span class="cpct">${pct}%</span>
      <span class="cbar"><span style="width:${pct}%"></span></span></button>`;
  }).join('');
  sb.innerHTML = `
    ${keys.length ? `<section><h3>Key dates</h3><ul class="keys">${keys.map((t) => {
      // Events (no subtasks, several days) count down to their first day; deliverables to their due date.
      const isEvent = !t.subtasks.length && t.start !== t.due && t.start >= td;
      const target = isEvent ? t.start : t.due;
      const n = dayDiff(today(), parse(target));
      const when = isEvent ? `${fmt(t.start, { weekday: 'short', month: 'short', day: 'numeric' })} – ${fmt(t.due)}` : fmt(t.due, { weekday: 'short', month: 'short', day: 'numeric' });
      return `<li data-act="open" data-t="${t.id}" data-s="" style="--c:${catOf(t.category).color}"><span class="kd">${n === 0 ? 'Today' : n}<small>${n === 0 ? '' : n === 1 ? 'day' : 'days'}</small></span><span class="kt">${esc(t.title)}<small>${when}</small></span></li>`;
    }).join('')}</ul></section>` : ''}
    <section><h3>Categories <button class="link-btn" data-act="cats-all">show all</button></h3><div class="cats">${cats}</div></section>
    <section><h3>Due in the next 2 weeks</h3>${up.length ? `<ul class="upcoming">${up.map((x) => `
      <li ${openAttrs(x)} class="${overdue(x) ? 'od' : ''}" style="--c:${x.color}">
        <span class="dot"></span><span class="ut">${esc(x.title)}${x.parent ? `<small>${esc(x.parent)}</small>` : ''}</span>
        <span class="ud">${overdue(x) ? 'overdue' : x.due === td ? 'today' : fmt(x.due)}</span></li>`).join('')}</ul>` : '<p class="muted small">Nothing due. Nice.</p>'}</section>`;
}

/* ---------- month calendar ---------- */
function renderMonth(m) {
  const c = S.cursor;
  const first = new Date(c.getFullYear(), c.getMonth(), 1);
  const gs = startOfWeek(first);
  const items = leafItems();
  const td = iso(today());
  const MAXL = 5, LH = 24;
  let html = `<div class="month"><div class="dow">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div>${d}</div>`).join('')}</div>`;
  for (let w = 0; w < 6; w++) {
    const ws = addDays(gs, 7 * w);
    if (w > 3 && ws.getMonth() !== c.getMonth()) break;
    const wsI = iso(ws), weI = iso(addDays(ws, 6));
    const inWeek = items.filter((x) => x.start <= weI && x.due >= wsI)
      .sort((a, b) => a.start.localeCompare(b.start) || b.due.localeCompare(a.due));
    const lanes = [], placed = [], overflow = Array(7).fill(0);
    for (const x of inWeek) {
      const s = Math.max(0, dayDiff(ws, parse(x.start))), e = Math.min(6, dayDiff(ws, parse(x.due)));
      let lane = lanes.findIndex((end) => end < s);
      if (lane === -1) { lane = lanes.length; lanes.push(-1); }
      lanes[lane] = e;
      if (lane < MAXL) placed.push({ x, s, e, lane });
      else for (let d = s; d <= e; d++) overflow[d]++;
    }
    const nl = Math.min(lanes.length, MAXL);
    const h = Math.max(112, 32 + nl * LH + (overflow.some(Boolean) ? 22 : 6));
    html += `<div class="mweek" style="height:${h}px">`;
    for (let d = 0; d < 7; d++) {
      const date = addDays(ws, d), ds = iso(date);
      html += `<div class="mday ${date.getMonth() !== c.getMonth() ? 'other' : ''} ${ds === td ? 'today' : ''} ${d > 4 ? 'wkend' : ''}">
        <span class="dnum">${date.getDate() === 1 ? date.toLocaleDateString(undefined, { month: 'short' }) + ' ' : ''}${date.getDate()}</span>
        <button class="add" data-act="new" data-date="${ds}" title="Add task on ${fmt(ds)}" aria-label="Add task">+</button>
        ${overflow[d] ? `<button class="more" data-act="goto-week" data-date="${ds}">+${overflow[d]} more</button>` : ''}</div>`;
    }
    for (const p of placed) {
      const x = p.x;
      const contL = x.start < wsI, contR = x.due > weI;
      const dueHere = !contR;
      html += `<div class="bar ${isDone(x) ? 'done' : ''} ${overdue(x) ? 'od' : ''} ${contL ? 'cl' : ''} ${contR ? 'cr' : ''}"
        style="--c:${x.color};left:calc(${p.s} * 100% / 7 + 3px);width:calc(${p.e - p.s + 1} * 100% / 7 - 6px);top:${30 + p.lane * LH}px"
        ${openAttrs(x)} title="${esc(`${x.title}${x.parent ? ' — ' + x.parent : ''}\n${fmt(x.start)} → ${fmt(x.due)} · ${hrs(x.hours)}h · ${ST[x.status].label}`)}">
        ${isDone(x) ? '<span class="ck">✓</span>' : ''}<span class="bt">${esc(x.title)}</span>${dueHere && x.start !== x.due ? '<span class="flag" title="Due">⚑</span>' : ''}</div>`;
    }
    html += `</div>`;
  }
  m.innerHTML = html + `</div>`;
}

/* ---------- week focus ---------- */
function renderWeek(m) {
  const ws = startOfWeek(S.cursor);
  const items = leafItems();
  const td = iso(today());
  const cap = settings().daily || 8;
  let cols = '';
  for (let i = 0; i < 7; i++) {
    const d = addDays(ws, i), ds = iso(d);
    const act = items.filter((x) => x.start <= ds && x.due >= ds);
    const per = (x) => x.hours / spanDays(x);
    const tot = sum(act.filter((x) => !isDone(x)), per);
    act.sort((a, b) => (b.due === ds) - (a.due === ds) || a.due.localeCompare(b.due));
    cols += `<div class="wcol ${ds === td ? 'today' : ''} ${i > 4 ? 'wkend' : ''}">
      <div class="whead"><div><span class="wd">${d.toLocaleDateString(undefined, { weekday: 'short' })}</span> <b>${d.getDate()}</b></div>
        <div class="load ${tot > cap ? 'over' : ''}" title="Planned hours today (capacity ${cap}h)">${hrs(tot)}h</div></div>
      <div class="wlist">${act.map((x) => `
        <div class="wcard ${isDone(x) ? 'done' : ''} ${x.due === ds && !isDone(x) ? 'due' : ''}" style="--c:${x.color}">
          <input type="checkbox" data-chg="done" data-t="${x.task.id}" data-s="${x.sub ? x.sub.id : ''}" ${isDone(x) ? 'checked' : ''} aria-label="Done">
          <div class="wbody" ${openAttrs(x)}>
            <div class="wt">${esc(x.title)}</div>
            <div class="wm">${x.parent ? esc(x.parent) + ' · ' : ''}${per(x) ? hrs(per(x)) + 'h' : 'ongoing'}${x.due === ds ? ' · <b>due today</b>' : ` · due ${fmt(x.due)}`}</div>
          </div></div>`).join('') || '<div class="empty">Free</div>'}</div>
      <button class="add-day" data-act="new" data-date="${ds}">+ Add</button></div>`;
  }
  m.innerHTML = `<div class="week">${cols}</div>`;
}

/* ---------- timeline / gantt ---------- */
function renderTimeline(m) {
  const tasks = S.data.tasks.filter(taskVisible).filter((t) => t.start && t.due && (!S.hideDone || !isDone(t)))
    .sort((a, b) => a.start.localeCompare(b.start) || a.due.localeCompare(b.due));
  if (!tasks.length) { m.innerHTML = `<div class="empty-view">No tasks to show.</div>`; return; }
  const min = startOfWeek(addDays(parse(tasks.reduce((a, t) => (t.start < a ? t.start : a), tasks[0].start)), -2));
  const max = addDays(parse(tasks.reduce((a, t) => (t.due > a ? t.due : a), tasks[0].due)), 10);
  const W = S.zoom, LW = 290, days = dayDiff(min, max) + 1;
  let months = '';
  for (let d = new Date(min); d <= max;) {
    const nx = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const end = nx > max ? addDays(max, 1) : nx;
    months += `<div class="tl-month" style="left:${dayDiff(min, d) * W}px;width:${dayDiff(d, end) * W}px">${d.toLocaleDateString(undefined, { month: W < 8 ? 'short' : 'long', year: 'numeric' })}</div>`;
    d = end;
  }
  let weeks = '';
  for (let x = new Date(min); x <= max; x = addDays(x, 7)) weeks += `<div class="tl-wk" style="left:${dayDiff(min, x) * W}px">${x.getDate()}</div>`;
  const bar = (x, color, prog, cls, label, attrs) => {
    const l = dayDiff(min, parse(x.start)) * W, w = spanDays(x) * W;
    if (x.start === x.due && cls.includes('ms')) return `<div class="tl-ms" style="--c:${color};left:${l + W / 2 - 8}px" ${attrs} title="${esc(label)} · ${fmt(x.due)}"></div><span class="tl-mslabel" style="left:${l + W / 2 + 12}px">${esc(label)}</span>`;
    return `<div class="tl-bar ${cls}" style="--c:${color};left:${l}px;width:${Math.max(w, 6)}px" ${attrs} title="${esc(`${label}\n${fmt(x.start)} → ${fmt(x.due)} · ${hrs(num(x.hours))}h`)}">
      <div class="tl-prog" style="width:${prog}%"></div><span>${esc(label)}</span></div>`;
  };
  let rows = '';
  for (const t of tasks) {
    const c = catOf(t.category).color, open = S.expanded.has(t.id), p = progress(t);
    rows += `<div class="tl-row task ${isDone(t) ? 'done' : ''}">
      <div class="tl-label" style="--c:${c}">
        ${t.subtasks.length ? `<button class="caret ${open ? 'open' : ''}" data-act="expand" data-t="${t.id}" aria-label="Toggle subtasks">▸</button>` : '<span class="caret-sp"></span>'}
        <span class="dot"></span><span class="tl-name" data-act="open" data-t="${t.id}" data-s="">${esc(t.title)}</span>
        <span class="tl-pct">${p}%</span></div>
      <div class="tl-track">${bar(t, c, p, `${overdue(t) ? 'od' : ''} ${t.milestone ? 'ms' : ''}`, t.title, `data-act="open" data-t="${t.id}" data-s=""`)}</div></div>`;
    if (open) for (const s of t.subtasks) {
      rows += `<div class="tl-row sub ${isDone(s) ? 'done' : ''}">
        <div class="tl-label" style="--c:${c}"><span class="caret-sp"></span><span class="caret-sp"></span>
          <input type="checkbox" data-chg="done" data-t="${t.id}" data-s="${s.id}" ${isDone(s) ? 'checked' : ''} aria-label="Done">
          <span class="tl-name" data-act="open" data-t="${t.id}" data-s="${s.id}">${esc(s.title)}</span></div>
        <div class="tl-track">${bar(s, c, isDone(s) ? 100 : 0, `sub ${overdue(s) ? 'od' : ''}`, s.title, `data-act="open" data-t="${t.id}" data-s="${s.id}"`)}</div></div>`;
    }
  }
  const tdx = dayDiff(min, today());
  m.innerHTML = `
    <div class="tl-tools">
      <span class="muted small">Zoom</span>
      ${[[5, 'Quarter'], [9, 'Month'], [16, 'Week'], [28, 'Day']].map(([z, l]) => `<button class="btn sm ${S.zoom === z ? 'active' : ''}" data-act="zoom" data-z="${z}">${l}</button>`).join('')}
      <span class="grow"></span>
      <button class="btn sm" data-act="expand-all">Expand all</button><button class="btn sm" data-act="collapse-all">Collapse all</button>
      <button class="btn sm" data-act="tl-today">Jump to today</button>
    </div>
    <div class="tl-scroll"><div class="tl-inner" style="--w:${W}px;--lw:${LW}px;width:${LW + days * W}px">
      <div class="tl-row tl-head"><div class="tl-label">Task</div><div class="tl-track">${months}${weeks}</div></div>
      ${rows}
      ${tdx >= 0 && tdx <= days ? `<div class="tl-today" style="left:${LW + tdx * W + W / 2}px"><span>Today</span></div>` : ''}
    </div></div>`;
  if (!S._tlInit) { S._tlInit = true; requestAnimationFrame(() => jumpTimelineToday()); }
}
function jumpTimelineToday() {
  const sc = $('.tl-scroll'), line = $('.tl-today');
  if (sc && line) sc.scrollLeft = Math.max(0, parseFloat(line.style.left) - 290 - 120);
}

/* ---------- checklist ---------- */
function renderChecklist(m) {
  const groups = [...S.data.categories, { id: '__none', name: 'Uncategorised', color: '#888' }];
  const known = new Set(S.data.categories.map((c) => c.id));
  let html = '';
  for (const c of groups) {
    const ts = S.data.tasks.filter((t) => (c.id === '__none' ? !known.has(t.category) : t.category === c.id))
      .filter(taskVisible).filter((t) => !S.hideDone || !isDone(t)).sort((a, b) => a.due.localeCompare(b.due));
    if (!ts.length) continue;
    const done = ts.filter(isDone).length;
    html += `<section class="group" style="--c:${c.color}">
      <h2><span class="dot"></span>${esc(catLabel(c))} <small>${done}/${ts.length} done</small>
        <button class="btn sm ghost" data-act="new" data-cat="${c.id}">+ Task</button></h2>
      ${ts.map(taskCard).join('')}</section>`;
  }
  m.innerHTML = `<div class="checklist">${html || '<div class="empty-view">No tasks match.</div>'}</div>`;
}
function taskCard(t) {
  const p = progress(t);
  const subs = t.subtasks.filter((s) => !S.hideDone || !isDone(s));
  return `<article class="tcard ${isDone(t) ? 'done' : ''}" style="--c:${catOf(t.category).color}">
    <div class="trow">
      <input type="checkbox" class="big" data-chg="done" data-t="${t.id}" data-s="" ${isDone(t) ? 'checked' : ''} aria-label="Mark task done">
      <div class="tmain" data-act="open" data-t="${t.id}" data-s="">
        <div class="ttitle">${esc(t.title)}${t.milestone ? '<span class="badge">key date</span>' : ''}</div>
        <div class="tmeta">${fmt(t.start)} → ${fmt(t.due)}${t.dueTime ? ` ${esc(t.dueTime)}` : ''} · ${num(t.hours) ? hrs(num(t.hours)) + 'h' : 'no hours set'} ·
          <span class="${overdue(t) ? 'od' : ''}">${isDone(t) ? 'done' : rel(t.due)}</span></div>
      </div>
      ${statusSelect(t.status, `data-chg="status" data-t="${t.id}" data-s=""`)}
      <button class="icon-btn sm" data-act="open" data-t="${t.id}" data-s="" title="Edit task" aria-label="Edit task">✎</button>
      <button class="icon-btn sm danger" data-act="task-del" data-t="${t.id}" title="Delete task" aria-label="Delete task">🗑</button>
    </div>
    <div class="tdesc">${esc(t.description)}</div>
    <div class="prog"><div class="pbar"><span style="width:${p}%"></span></div><span class="ppct">${p}%</span></div>
    ${t.statusNote ? `<div class="tnote"><b>Where it's at:</b> ${esc(t.statusNote)}</div>` : ''}
    ${linksHtml(t.links)}
    ${subs.length ? `<ul class="subs">${subs.map((s) => `
      <li class="${isDone(s) ? 'done' : ''} ${overdue(s) ? 'od' : ''}">
        <input type="checkbox" data-chg="done" data-t="${t.id}" data-s="${s.id}" ${isDone(s) ? 'checked' : ''} aria-label="Mark subtask done">
        <div class="smain" data-act="open" data-t="${t.id}" data-s="${s.id}" title="${esc(s.description)}">
          <span class="stitle">${esc(s.title)}</span>
          <span class="smeta">${fmt(s.start)} → ${fmt(s.due)}${num(s.hours) ? ` · ${hrs(num(s.hours))}h` : ''}${s.statusNote ? ` · ${esc(s.statusNote)}` : ''}</span>
          ${linksHtml(s.links)}
        </div>
        ${statusSelect(s.status, `data-chg="status" data-t="${t.id}" data-s="${s.id}"`)}
      </li>`).join('')}</ul>` : ''}
    ${t.comments.length ? `<div class="ccount" data-act="open" data-t="${t.id}" data-s="">💬 ${t.comments.length} comment${t.comments.length > 1 ? 's' : ''} · latest by ${esc(t.comments.at(-1).by)}</div>` : ''}
  </article>`;
}

/* ============================== modal ============================== */
function openModal(html, { wide = false, sticky = false } = {}) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="backdrop ${sticky ? 'sticky' : ''}" data-act="backdrop"><div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">${html}</div></div>`;
  return $('.modal', root);
}
const closeModal = () => { $('#modal-root').innerHTML = ''; ED = null; };

/* ============================== task editor ============================== */
let ED = null;
function newTask(p = {}) {
  const start = p.start || iso(today());
  return { id: uid(), title: '', category: p.category || S.data.categories[0]?.id || '', description: '', start, due: p.due || iso(addDays(parse(start), 6)),
    dueTime: '', hours: '', status: 'not-started', progress: 0, statusNote: '', reminder: 1440, milestone: false,
    links: [], subtasks: [], comments: [], history: [] };
}
const newSub = (t) => ({ id: uid(), title: '', description: '', start: t.start, due: t.due, hours: '', status: 'not-started', statusNote: '', links: [] });

function openEditor(taskId, subId, preset = {}) {
  const t = taskId ? findTask(taskId) : null;
  if (taskId && !t) return;
  ED = { draft: t ? structuredClone(t) : newTask(preset), orig: t ? structuredClone(t) : null, errors: [], newComment: '', newCat: null };
  openModal('<div id="editor"></div>', { wide: true, sticky: true });
  renderEditor();
  if (subId) {
    const el = $(`.sub-ed[data-sub-id="${subId}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); }
  } else if (!t) $('#editor [name="title"]').focus();
}

function linksEditor(links, scope, i = '') {
  return `<div class="links-ed" data-scope="${scope}">${links.map((l, li) => `
    <div class="link-row"><input name="l-label" placeholder="Label (e.g. Overleaf draft)" value="${esc(l.label)}">
      <input name="l-url" placeholder="https://…" value="${esc(l.url)}" inputmode="url">
      <button class="icon-btn sm" data-act="ed-del-link" data-scope="${scope}" data-i="${i}" data-li="${li}" aria-label="Remove link">✕</button></div>`).join('')}</div>`;
}
function subEditor(s, i) {
  return `<div class="sub-ed st-${s.status}" data-sub-id="${s.id}">
    <div class="sub-row1"><span class="sub-n">${i + 1}</span><input name="s-title" placeholder="Subtask title *" value="${esc(s.title)}">
      ${statusSelect(s.status, 'name="s-status"')}
      <button class="icon-btn sm" data-act="ed-move-sub" data-i="${i}" data-d="-1" title="Move up" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button class="icon-btn sm" data-act="ed-del-sub" data-i="${i}" title="Remove subtask" aria-label="Remove subtask">✕</button></div>
    <div class="sub-row2"><label>Start *<input type="date" name="s-start" value="${s.start}"></label>
      <label>Due *<input type="date" name="s-due" value="${s.due}"></label>
      <label>Hours<input type="number" min="0" step="0.5" name="s-hours" value="${s.hours ?? ''}"></label></div>
    <textarea name="s-description" rows="2" placeholder="What needs to be done *">${esc(s.description)}</textarea>
    <input name="s-statusNote" placeholder="Where it's at (optional)" value="${esc(s.statusNote || '')}">
    ${linksEditor(s.links, 'sub', i)}
    <button class="btn sm ghost" data-act="ed-add-link" data-scope="sub" data-i="${i}">+ Link</button>
  </div>`;
}
function feedHtml(d) {
  const feed = [...d.comments.map((c) => ({ ...c, type: 'comment' })), ...d.history.map((h) => ({ ...h, type: 'log' }))]
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 40);
  if (!feed.length) return '<p class="muted small">No updates yet.</p>';
  return feed.map((f) => `<div class="feed-item ${f.type}"><div class="fh"><b>${esc(f.by)}</b> <span class="muted">${fmtDT(f.at)}</span></div><div class="fb">${esc(f.text)}</div></div>`).join('');
}

function renderEditor() {
  const host = $('#editor');
  if (!host || !ED) return;
  const d = ED.draft;
  const hasSubs = d.subtasks.length > 0;
  if (hasSubs) d.hours = sum(d.subtasks, (s) => num(s.hours));
  const scroll = $('.ed-body', host)?.scrollTop || 0;
  host.innerHTML = `
  <div class="ed-head" style="--c:${ED.newCat ? ED.newCat.color : catOf(d.category).color}">
    <input name="title" class="ed-title" placeholder="Task title *" value="${esc(d.title)}" aria-label="Task title">
    <button class="icon-btn" data-act="ed-close" title="Close" aria-label="Close">✕</button>
  </div>
  <div class="ed-body">
    <div class="grid">
      <label>Category<select name="category">${catOptions(ED.newCat ? '__new' : d.category)}<option value="__new" ${ED.newCat ? 'selected' : ''}>+ New category…</option></select></label>
      ${ED.newCat ? `<div class="newcat span2">
        <label>New category name *<input name="nc-name" value="${esc(ED.newCat.name)}" placeholder="e.g. Camera-ready slides"></label>
        <label>Group<input name="nc-group" list="nc-groups" value="${esc(ED.newCat.group)}" placeholder="None, or an existing group"><datalist id="nc-groups">${[...new Set(S.data.categories.map((c) => c.group).filter(Boolean))].map((g) => `<option value="${esc(g)}">`).join('')}</datalist></label>
        <label>Colour<input type="color" name="nc-color" value="${ED.newCat.color}"></label></div>` : ''}
      <label>Status${statusSelect(d.status, 'name="status"')}</label>
      <label>Start date *<input type="date" name="start" value="${d.start}"></label>
      <label>Due date *<input type="date" name="due" value="${d.due}"></label>
      <label>Due time<input type="time" name="dueTime" value="${d.dueTime || ''}"></label>
      <label>Time allocated (h)<input type="number" min="0" step="0.5" name="hours" value="${d.hours ?? ''}" ${hasSubs ? 'readonly title="Sum of subtask hours"' : ''}></label>
      <label>Outlook reminder<select name="reminder">${REMINDERS.map(([v, l]) => `<option value="${v}" ${num(d.reminder) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="inline chk-cell"><input type="checkbox" name="milestone" ${d.milestone ? 'checked' : ''}> Key date (sidebar countdown)</label>
    </div>
    <label>What needs to be done *<textarea name="description" rows="3">${esc(d.description)}</textarea></label>
    <label>Where it's at — status note<textarea name="statusNote" rows="2" placeholder="e.g. Section 3 drafted, waiting on Fig. 2 numbers">${esc(d.statusNote)}</textarea></label>
    ${hasSubs ? `<p class="muted small">Progress (${progress(d)}%) is worked out from the subtasks you've marked done.</p>`
      : `<label>Progress <output class="pv">${num(d.progress)}%</output><input type="range" name="progress" min="0" max="100" step="5" value="${num(d.progress)}"></label>`}
    <div class="sec"><div class="sec-h">Links to the work<button class="btn sm" data-act="ed-add-link" data-scope="task">+ Link</button></div>
      ${linksEditor(d.links, 'task')}</div>
    <div class="sec"><div class="sec-h">Subtasks (${d.subtasks.length}) <span class="muted small">— each needs dates and what needs to be done</span><button class="btn sm" data-act="ed-add-sub">+ Subtask</button></div>
      ${d.subtasks.map(subEditor).join('')}</div>
    <div class="sec"><div class="sec-h">Updates &amp; comments</div>
      <div class="comment-box"><textarea name="newComment" rows="2" placeholder="Add a comment or progress update…">${esc(ED.newComment)}</textarea>
        <button class="btn sm" data-act="ed-comment">Add</button></div>
      <div class="feed">${feedHtml(d)}</div></div>
  </div>
  <div class="ed-foot">
    ${ED.orig ? '<button class="btn danger ghost" data-act="ed-delete">Delete</button>' : ''}
    <button class="btn ghost" data-act="ed-outlook" title="Open this deadline in Outlook on the web">Add to Outlook</button>
    <button class="btn ghost" data-act="ed-ics" title="Download this task's deadlines as .ics">.ics</button>
    <span class="grow"></span>
    <button class="btn" data-act="ed-close">Cancel</button>
    <button class="btn primary" data-act="ed-save">Save task</button>
    ${ED.errors.length ? `<div class="errors" role="alert">${ED.errors.map(esc).join('<br>')}</div>` : ''}
  </div>`;
  $('.ed-body', host).scrollTop = scroll;
}

function readLinks(c) {
  return c ? $$('.link-row', c).map((r) => ({ label: $('[name="l-label"]', r).value.trim(), url: $('[name="l-url"]', r).value.trim() })) : [];
}
function collectEditor() {
  const host = $('#editor'), d = ED.draft;
  const v = (n) => $(`[name="${n}"]`, host);
  d.title = v('title').value.trim();
  d.category = v('category').value;
  if (ED.newCat) ED.newCat = { name: v('nc-name').value.trim(), group: v('nc-group').value.trim(), color: v('nc-color').value };
  d.status = v('status').value;
  d.start = v('start').value;
  d.due = v('due').value;
  d.dueTime = v('dueTime').value;
  d.hours = v('hours').value === '' ? '' : +v('hours').value;
  d.reminder = +v('reminder').value;
  d.milestone = v('milestone').checked;
  d.description = v('description').value.trim();
  d.statusNote = v('statusNote').value.trim();
  if (v('progress')) d.progress = +v('progress').value;
  d.links = readLinks($('.links-ed[data-scope="task"]', host));
  $$('.sub-ed', host).forEach((el, i) => {
    const s = d.subtasks[i], q = (n) => $(`[name="${n}"]`, el);
    s.title = q('s-title').value.trim();
    s.status = q('s-status').value;
    s.start = q('s-start').value;
    s.due = q('s-due').value;
    s.hours = q('s-hours').value === '' ? '' : +q('s-hours').value;
    s.description = q('s-description').value.trim();
    s.statusNote = q('s-statusNote').value.trim();
    s.links = readLinks($('.links-ed', el));
  });
  ED.newComment = v('newComment').value;
}
function validate(d) {
  const e = [];
  if (!d.title) e.push('Give the task a title.');
  if (ED.newCat && !ED.newCat.name) e.push('Name the new category.');
  if (!d.start || !d.due) e.push('The task needs a start and a due date.');
  else if (d.due < d.start) e.push('The task is due before it starts.');
  if (!d.description) e.push('Say what needs to be done for the task.');
  d.subtasks.forEach((s, i) => {
    const n = `Subtask ${i + 1}${s.title ? ` “${s.title}”` : ''}`;
    if (!s.title) e.push(`${n}: needs a title.`);
    if (!s.start || !s.due) e.push(`${n}: needs a start and a due date.`);
    else if (s.due < s.start) e.push(`${n}: is due before it starts.`);
    if (!s.description) e.push(`${n}: say what needs to be done.`);
  });
  for (const l of [...d.links, ...d.subtasks.flatMap((s) => s.links)]) {
    if (l.url && !safeUrl(l.url)) e.push(`Link “${l.label || l.url}” must start with https:// or http://.`);
    if (!l.url && l.label) e.push(`Link “${l.label}” has no URL.`);
  }
  return e;
}
const cleanLinks = (ls) => ls.filter((l) => l.url || l.label).map((l) => ({ url: l.url, label: l.label || (safeUrl(l.url) ? new URL(l.url).hostname : l.url) }));

function editorChanged() {
  collectEditor();
  const a = { ...ED.draft }, b = ED.orig;
  if (!b) return !!(a.title || a.description || a.subtasks.length);
  return ED.newComment.trim() !== '' || JSON.stringify(a) !== JSON.stringify(b);
}
function closeEditor() {
  if (editorChanged() && !confirm('Discard your changes to this task?')) return;
  closeModal();
}
// Adds a category (or reuses one with the same name and group) and returns its id.
function addCategory({ name, group, color }) {
  const same = S.data.categories.find((c) => c.name.toLowerCase() === name.toLowerCase() && (c.group || '') === group);
  if (same) return same.id;
  const c = { id: `c${uid()}`, name, color };
  if (group) c.group = group;
  const cats = S.data.categories;
  const last = group ? cats.map((x) => x.group).lastIndexOf(group) : -1;
  cats.splice(last >= 0 ? last + 1 : cats.length, 0, c);
  return c.id;
}
function deleteTask(t) {
  if (!confirm(`Delete “${t.title}”${t.subtasks.length ? ` and its ${t.subtasks.length} subtasks` : ''}?`)) return false;
  S.data.tasks = S.data.tasks.filter((x) => x.id !== t.id);
  toast('Task deleted.');
  return true;
}
function saveEditor() {
  collectEditor();
  const d = ED.draft;
  ED.errors = validate(d);
  if (ED.errors.length) { renderEditor(); return; }
  if (ED.newCat) d.category = addCategory(ED.newCat);
  d.links = cleanLinks(d.links);
  d.subtasks.forEach((s) => (s.links = cleanLinks(s.links)));
  if (d.subtasks.length) {
    d.hours = sum(d.subtasks, (s) => num(s.hours));
    const mn = d.subtasks.reduce((a, s) => (s.start < a ? s.start : a), d.start);
    const mx = d.subtasks.reduce((a, s) => (s.due > a ? s.due : a), d.due);
    if (mn !== d.start || mx !== d.due) { d.start = mn; d.due = mx; toast('Task dates widened to cover its subtasks.'); }
  }
  const o = ED.orig;
  if (!o) logTo(d, 'Created');
  else {
    if (o.status !== d.status) logTo(d, `Status: ${ST[o.status].label} → ${ST[d.status].label}`);
    if (o.statusNote !== d.statusNote && d.statusNote) logTo(d, `Where it's at: ${d.statusNote}`);
    if (o.due !== d.due) logTo(d, `Due date moved: ${fmt(o.due)} → ${fmt(d.due)}`);
    for (const s of d.subtasks) {
      const os = o.subtasks.find((x) => x.id === s.id);
      if (!os) logTo(d, `Added subtask “${s.title}”`);
      else {
        if (os.status !== s.status) logTo(d, `“${s.title}”: ${ST[os.status].label} → ${ST[s.status].label}`);
        if (os.statusNote !== s.statusNote && s.statusNote) logTo(d, `“${s.title}” — ${s.statusNote}`);
      }
    }
    for (const os of o.subtasks) if (!d.subtasks.some((s) => s.id === os.id)) logTo(d, `Removed subtask “${os.title}”`);
  }
  if (ED.newComment.trim()) d.comments.push({ at: new Date().toISOString(), by: myName(), text: ED.newComment.trim() });
  rollup(d);
  const i = S.data.tasks.findIndex((t) => t.id === d.id);
  if (i >= 0) S.data.tasks[i] = d; else S.data.tasks.push(d);
  closeModal();
  touch();
}

/* ============================== outlook / ics ============================== */
function describe(x, parent) {
  const lines = [`What needs to be done: ${x.description || '—'}`];
  if (parent) lines.push(`Part of: ${parent.title}`);
  lines.push(`Status: ${ST[x.status].label}${x.statusNote ? ` — ${x.statusNote}` : ''}`);
  lines.push(`Scheduled: ${fmt(x.start)} → ${fmt(x.due)}${num(x.hours) ? ` · ${hrs(num(x.hours))}h allocated` : ''}`);
  const ls = (x.links || []).filter((l) => safeUrl(l.url));
  if (ls.length) lines.push('', 'Links:', ...ls.map((l) => `• ${l.label}: ${l.url}`));
  return lines.join('\n');
}
function icsEntries(tasks, o) {
  const E = [];
  for (const t of tasks) {
    if (!o.done && isDone(t)) continue;
    const cat = catLabel(catOf(t.category)), rem = num(t.reminder) >= 0 ? num(t.reminder) : -1;
    E.push({ uid: `${t.id}-due@task-organizer`, summary: `⚑ Due: ${t.title}`, description: describe(t), date: t.due, time: t.dueTime || '17:00', mins: 30, endsAt: true, alarm: rem, categories: cat });
    if (!t.subtasks.length) {
      if (o.starts && t.start !== t.due) E.push({ uid: `${t.id}-start@task-organizer`, summary: `▶ Start: ${t.title}`, description: describe(t), date: t.start, time: '09:00', mins: 15, alarm: 0, categories: cat });
      if (o.blocks) E.push({ uid: `${t.id}-span@task-organizer`, summary: t.title, description: describe(t), date: t.start, endDate: t.due, allDay: true, transparent: true, categories: cat });
    }
    if (o.subs) for (const s of t.subtasks) {
      if (!o.done && isDone(s)) continue;
      E.push({ uid: `${s.id}-due@task-organizer`, summary: `⚑ ${s.title} (${t.title})`, description: describe(s, t), date: s.due, time: '17:00', mins: 30, endsAt: true, alarm: rem, categories: cat });
      if (o.starts && s.start !== s.due) E.push({ uid: `${s.id}-start@task-organizer`, summary: `▶ Start: ${s.title}`, description: describe(s, t), date: s.start, time: '09:00', mins: 15, alarm: 0, categories: cat });
      if (o.blocks) E.push({ uid: `${s.id}-span@task-organizer`, summary: `${s.title} (${t.title})`, description: describe(s, t), date: s.start, endDate: s.due, allDay: true, transparent: true, categories: cat });
    }
  }
  return E;
}
function openExport() {
  openModal(`<h2>Export to Outlook</h2>
    <p>Downloads an <code>.ics</code> calendar file with a reminder on every deadline.</p>
    <ol class="small steps">
      <li><b>Outlook on the web:</b> Calendar → <i>Add calendar</i> → <i>Upload from file</i> → choose a calendar such as “PhD Tasks”.</li>
      <li><b>Outlook desktop (new):</b> Calendar → <i>Add calendar</i> → <i>Upload from file</i>. Classic: <i>File → Open &amp; Export → Import/Export</i>.</li>
      <li>After big changes, delete that calendar and import a fresh export to avoid duplicates.</li>
    </ol>
    <div class="grid one">
      <label class="inline"><input type="checkbox" name="x-subs" checked> Include subtask deadlines</label>
      <label class="inline"><input type="checkbox" name="x-starts" checked> “Start” reminder at 09:00 on each start date</label>
      <label class="inline"><input type="checkbox" name="x-blocks"> Work spans as all-day events (shown as free time)</label>
      <label class="inline"><input type="checkbox" name="x-done"> Include completed items</label>
      <label class="inline"><input type="checkbox" name="x-filter" checked> Only categories currently shown</label>
    </div>
    <div class="modal-foot"><span class="grow"></span><button class="btn" data-act="modal-close">Cancel</button><button class="btn primary" data-act="do-export">Download .ics</button></div>`);
}
function doExport() {
  const q = (n) => $(`[name="${n}"]`, $('#modal-root')).checked;
  const o = { subs: q('x-subs'), starts: q('x-starts'), blocks: q('x-blocks'), done: q('x-done') };
  const tasks = q('x-filter') ? S.data.tasks.filter(taskVisible) : S.data.tasks;
  const E = icsEntries(tasks, o);
  downloadFile('phd-tasks.ics', buildICS(E, S.data.meta.title || 'PhD Tasks'), 'text/calendar');
  closeModal();
  toast(`Exported ${E.length} calendar events.`);
}

function catOptions(sel) {
  const opt = (c) => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`;
  const cats = S.data.categories;
  let html = '', i = 0;
  while (i < cats.length) {
    const g = cats[i].group;
    if (!g) { html += opt(cats[i++]); continue; }
    let inner = '';
    while (i < cats.length && cats[i].group === g) inner += opt(cats[i++]);
    html += `<optgroup label="${esc(g)}">${inner}</optgroup>`;
  }
  return html;
}

/* ============================== settings ============================== */
function openSettings() {
  const st = settings();
  const catRow = (c) => {
    const used = S.data.tasks.some((t) => t.category === c.id);
    return `<div class="cat-row" data-id="${c.id}"><input type="color" value="${c.color}" aria-label="Colour"><input class="cat-group-in" value="${esc(c.group || '')}" placeholder="Group (optional)" aria-label="Group"><input class="cat-name" value="${esc(c.name)}" aria-label="Category name">
      <button class="icon-btn sm" data-act="cat-del" ${used ? 'disabled title="In use by tasks"' : 'title="Delete"'} aria-label="Delete category">✕</button></div>`;
  };
  openModal(`<h2>Settings</h2>
    <div class="sec"><div class="sec-h">You</div>
      <div class="grid"><label>Your name (on comments &amp; updates)<input name="name" value="${esc(st.name)}"></label>
      <label>Organizer title<input name="title" value="${esc(S.data.meta.title || '')}"></label></div></div>
    <div class="sec"><div class="sec-h">GitHub sync</div>
      <p class="small muted">With a token, your changes save by themselves about 10 seconds after your last edit. Only the <b>encrypted</b> file is uploaded. The token stays in this browser.</p>
      <div class="grid"><label>Owner<input name="owner" value="${esc(st.owner || '')}"></label><label>Repository<input name="repo" value="${esc(st.repo || '')}"></label>
        <label>Branch<input name="branch" value="${esc(st.branch)}"></label><label>Data file<input name="path" value="${esc(st.path)}"></label></div>
      <label>Personal access token<input type="password" name="token" value="${esc(st.token)}" autocomplete="off" placeholder="github_pat_…"></label>
      <details class="small"><summary>How to make a token</summary>
        <p><b>Repo owner:</b> open <a href="https://github.com/settings/personal-access-tokens/new?name=task-organizer&amp;description=Save%20changes%20from%20the%20task%20organizer&amp;expires_in=180&amp;contents=write" target="_blank" rel="noopener noreferrer">GitHub’s new token page</a>. Repository access: <i>Only select repositories</i> → this one. Permissions: <i>Contents → Read and write</i>. Generate it, then paste it above.</p>
        <p><b>Collaborator:</b> fine-grained tokens only reach repositories you own, so use a <i>classic</i> token with the <code>repo</code> scope, or just view and leave comments for the owner to save.</p></details>
      <button class="btn sm" data-act="set-test">Test connection</button> <span id="test-out" class="small"></span></div>
    <div class="sec"><div class="sec-h">Planning</div>
      <div class="grid"><label>Daily capacity (h)<input type="number" min="1" name="daily" value="${st.daily}"></label>
        <label>Outlook account<select name="outlook"><option value="office" ${st.outlook === 'office' ? 'selected' : ''}>Work / school (Microsoft 365)</option><option value="live" ${st.outlook === 'live' ? 'selected' : ''}>Personal (outlook.com)</option></select></label></div></div>
    <div class="sec"><div class="sec-h">Categories &amp; colours <button class="btn sm" data-act="cat-add">+ Category</button></div>
      <div id="cat-list">${S.data.categories.map(catRow).join('')}</div></div>
    <div class="sec"><div class="sec-h">Security &amp; backup</div>
      <button class="btn sm" data-act="set-pass">Change passphrase…</button>
      <button class="btn sm" data-act="backup-json">Download backup (unencrypted JSON)</button>
      <label class="btn sm">Import JSON<input type="file" accept=".json,application/json" hidden data-chg="import-json"></label></div>
    <div class="modal-foot"><span class="grow"></span><button class="btn" data-act="modal-close">Cancel</button><button class="btn primary" data-act="set-save">Save settings</button></div>`, { wide: true });
}
function readSettingsForm() {
  const r = $('#modal-root'), v = (n) => $(`[name="${n}"]`, r).value.trim();
  return { name: v('name'), owner: v('owner'), repo: v('repo'), branch: v('branch') || 'main', path: v('path') || 'data/tasks.enc',
    token: v('token'), daily: +v('daily') || 8, outlook: v('outlook') };
}
function saveSettings() {
  const r = $('#modal-root');
  LS.set('settings', readSettingsForm());
  const cats = $$('.cat-row', r).map((row) => {
    const c = { id: row.dataset.id, name: $('.cat-name', row).value.trim() || 'Untitled', color: $('input[type=color]', row).value };
    const g = $('.cat-group-in', row).value.trim();
    if (g) c.group = g;
    return c;
  });
  // keep each group's categories together, in order of first appearance
  const key = (c) => c.group || '#' + c.id, order = [];
  for (const c of cats) if (!order.includes(key(c))) order.push(key(c));
  cats.sort((a, b) => order.indexOf(key(a)) - order.indexOf(key(b)));
  const title = $('[name="title"]', r).value.trim();
  const changed = JSON.stringify(cats) !== JSON.stringify(S.data.categories) || title !== (S.data.meta.title || '');
  closeModal();
  S.syncErr = false;
  if (changed) { S.data.categories = cats; S.data.meta.title = title; touch(); } else render();
  queueSave(500);
  toast('Settings saved.');
}
function openPassChange() {
  openModal(`<h2>Change passphrase</h2>
    <p class="small muted">The data is re-encrypted with the new passphrase at the next save. Anyone else who opens the organizer will need the new passphrase.</p>
    <div class="grid one"><label>New passphrase<input type="password" name="p1" autocomplete="new-password"></label>
    <label>Confirm<input type="password" name="p2" autocomplete="new-password"></label></div>
    <div class="errors" id="pass-err"></div>
    <div class="modal-foot"><span class="grow"></span><button class="btn" data-act="modal-close">Cancel</button><button class="btn primary" data-act="pass-save">Change</button></div>`);
}
async function changePass() {
  const r = $('#modal-root'), p1 = $('[name="p1"]', r).value, p2 = $('[name="p2"]', r).value;
  if (p1.length < 10) { $('#pass-err').textContent = 'Use at least 10 characters.'; return; }
  if (p1 !== p2) { $('#pass-err').textContent = 'The two entries do not match.'; return; }
  S.crypt = await newKey(p1);
  S.pass = p1;
  sessionStorage.setItem('to.pass', p1);
  if (LS.get('pass')) LS.set('pass', p1);
  closeModal();
  touch();
  toast('Passphrase changed. It applies to the shared copy at the next save.');
}

/* ============================== load / save ============================== */
async function loadRemote() {
  const st = settings();
  if (canSync()) {
    try {
      const r = await ghGet(st);
      return r ? { text: r.text, sha: r.sha } : null;
    } catch (e) {
      // An expired or mistyped token must not block opening the organizer.
      if (e.status !== 401 && e.status !== 403) throw e;
      toast('GitHub did not accept your token, so changes cannot be saved. Add a new one in Settings.', 'error');
    }
  }
  const res = await fetch(`${st.path}?t=${Date.now()}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Could not load ${st.path} (${res.status}).`);
  const text = await res.text();
  return { text, sha: await blobSha(text) };
}
/** The version ID GitHub gives this content, so a copy opened without a token can still be checked for conflicts. */
async function blobSha(text) {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head); all.set(body, head.length);
  const h = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** True if the version on GitHub came from someone else after this copy was opened. */
function savedByOther(sha) {
  if (sha === S.sha || sha === S.sent) return false; // S.sent: our own upload whose reply got lost
  return !(sha === S.prev && Date.now() - S.savedAt < 60000); // GitHub can briefly return the version we just replaced
}
function showConflict() {
  openModal(`<h2>Someone else saved first</h2>
    <p>The file on GitHub changed after you opened it. Automatic saving is paused until you choose.</p>
    <div class="modal-foot"><button class="btn danger ghost" data-act="force-save">Overwrite with my version</button><span class="grow"></span>
    <button class="btn" data-act="modal-close">Cancel</button><button class="btn primary" data-act="merge-load">Load theirs, keep my comments</button></div>`);
}
function saveFailed(e, quiet) {
  S.syncErr = true;
  if (!quiet) toast(e.message, 'error');
  if (![401, 403, 404].includes(e.status)) queueSave(e.status === 409 ? 3000 : 30000); // token problems need the user
}
async function sync(auto = false) {
  if (S.syncing) { if (auto) queueSave(); return; }
  if (!S.dirty && !S.syncErr) { if (!auto) await reloadRemote(false); return; }
  if (!canSync()) {
    openModal(`<h2>Save your changes</h2>
      <p>Your edits are kept (encrypted) in this browser. To share them:</p>
      <ul class="small steps"><li><b>Connect GitHub</b> in Settings to save with one click, or</li>
      <li>download the encrypted file and commit it to <code>${esc(settings().path)}</code> in the repository yourself.</li></ul>
      <div class="modal-foot"><button class="btn" data-act="dl-enc">Download encrypted file</button><span class="grow"></span>
      <button class="btn" data-act="modal-close">Close</button><button class="btn primary" data-act="settings">Open Settings</button></div>`);
    return;
  }
  const st = settings(), hadErr = S.syncErr;
  clearTimeout(autoTimer);
  S.syncing = true; S.syncErr = false; renderSync();
  try {
    const remote = await ghGet(st);
    if (remote && savedByOther(remote.sha)) {
      S.conflict = true;
      // Never replace a form someone is typing in.
      if (modalOpen()) toast('Someone else saved first. Click “Resolve save” at the top when you are done here.', 'error');
      else showConflict();
      return;
    }
    await push(st, remote && (remote.sha === S.prev ? S.sha : remote.sha));
  } catch (e) {
    saveFailed(e, auto && hadErr);
  } finally { S.syncing = false; renderSync(); }
}
async function push(st, sha) {
  S.data.meta.updated = new Date().toISOString();
  const rev = S.rev;
  const text = await encryptWithKey(S.crypt, S.data);
  S.sent = await blobSha(text);
  if (S.dirty) LS.set('draft', { text, at: Date.now(), base: S.sha, sent: S.sent }); // in case the page closes before GitHub replies
  S.sha = await ghPut(st, text, sha, `Update tasks (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`);
  S.prev = sha; S.savedAt = Date.now();
  S.syncErr = false; S.conflict = false;
  if (S.rev !== rev) { saveDraft(); queueSave(); return; } // edited during the save: those edits still need saving
  S.dirty = false;
  clearTimeout(draftTimer);
  LS.del('draft');
}
async function forceSave() {
  closeModal();
  S.syncing = true; renderSync();
  try { const st = settings(); const remote = await ghGet(st); await push(st, remote?.sha); }
  catch (e) { saveFailed(e); }
  finally { S.syncing = false; renderSync(); }
}
/** Load the newer remote copy; carry over comments added locally that it lacks. */
async function mergeLoad() {
  closeModal();
  const mine = S.data;
  await reloadRemote(true);
  let added = 0;
  for (const t of mine.tasks) {
    const rt = findTask(t.id);
    if (!rt) continue;
    for (const c of t.comments) if (!rt.comments.some((x) => x.at === c.at && x.text === c.text)) { rt.comments.push(c); added++; }
  }
  if (added) { touch(); toast(`Loaded the latest version and kept ${added} of your comment(s).`); }
}
async function reloadRemote(force, quiet = false) {
  const rev = S.rev;
  try {
    const f = await loadRemote();
    if (!f) return;
    if (!force && !savedByOther(f.sha)) { if (!quiet) toast('Already up to date.'); return; }
    const { data, crypt } = await decryptText(f.text, S.pass);
    if (!force && (S.rev !== rev || (quiet && modalOpen()))) return; // edited meanwhile: keep the edits
    S.data = normalize(data); S.crypt = crypt; S.sha = f.sha; S.dirty = false; S.syncErr = false; S.conflict = false;
    clearTimeout(draftTimer);
    LS.del('draft');
    render();
    if (!force) toast('Loaded the latest version.');
  } catch (e) { if (!quiet) toast(e.message, 'error'); }
}

/* ============================== lock / unlock ============================== */
let createMode = false;
async function unlock(pass, remember) {
  const err = $('#lock-err');
  err.textContent = '';
  $('#lock-btn').disabled = true;
  $('#lock-btn').textContent = 'Opening…';
  try {
    const file = await loadRemote();
    if (!file) {
      if (!createMode) {
        createMode = true;
        $('#lock-msg').textContent = 'No organizer found here yet. Choose a passphrase to create one. Share it only with people who should see your tasks.';
        $('#lock-pass2').hidden = false;
        $('#lock-btn').textContent = 'Create organizer';
        $('#lock-btn').disabled = false;
        return;
      }
      if (pass !== $('#lock-pass2').value) throw new Error('The two passphrases do not match.');
      if (pass.length < 10) throw new Error('Use at least 10 characters.');
      S.data = normalize({ meta: { title: 'Task Organizer' } });
      S.crypt = await newKey(pass); S.sha = null;
      S.dirty = true;
    } else {
      const { data, crypt } = await decryptText(file.text, pass);
      S.data = normalize(data); S.crypt = crypt; S.sha = file.sha;
    }
    S.pass = pass;
    sessionStorage.setItem('to.pass', pass);
    if (remember) LS.set('pass', pass); else LS.del('pass');
    await maybeRestoreDraft(pass);
    $('#lock').hidden = true;
    $('#app').hidden = false;
    render();
    queueSave();
  } catch (e) {
    err.textContent = e.message;
    $('#lock-btn').textContent = createMode ? 'Create organizer' : 'Unlock';
    $('#lock-btn').disabled = false;
    throw e;
  }
}
async function maybeRestoreDraft(pass) {
  const dr = LS.get('draft');
  if (!dr) return;
  try {
    const { data } = await decryptText(dr.text, pass);
    // The page closed during a save that did reach GitHub: the shared copy is this browser's own.
    const own = dr.sent && dr.sent === S.sha;
    if (own && data.meta.updated <= S.data.meta.updated) { LS.del('draft'); return; }
    // Drafts from before versions were tracked have no base: compare times instead.
    const remoteNewer = own ? false : dr.base ? dr.base !== S.sha : Date.parse(S.data.meta.updated) > dr.at;
    const when = new Date(dr.at).toLocaleString();
    if (confirm(`You have unsaved changes in this browser from ${when}.${remoteNewer ? '\n\nNote: the shared copy has changed since then.' : ''}\n\nOK = restore them, Cancel = discard them.`)) {
      S.data = normalize(data); S.dirty = true;
      // Keep the version these edits started from, so saving warns if someone saved since.
      if (remoteNewer) S.sha = dr.base || 'unknown';
    } else LS.del('draft');
  } catch { LS.del('draft'); }
}
function lock() {
  if (S.dirty && !confirm('You have changes not saved to GitHub (they stay in this browser). Lock anyway?')) return;
  sessionStorage.removeItem('to.pass');
  LS.del('pass');
  location.reload();
}

/* ============================== events ============================== */
const ACT = {
  view: (el) => { S.view = el.dataset.v; LS.set('view', S.view); render(); },
  nav: (el) => {
    const d = +el.dataset.d;
    if (d === 0) S.cursor = today();
    else if (S.view === 'calendar') S.cursor = new Date(S.cursor.getFullYear(), S.cursor.getMonth() + d, 1);
    else S.cursor = addDays(S.cursor, 7 * d);
    render();
  },
  'goto-week': (el) => { S.cursor = parse(el.dataset.date); S.view = 'week'; LS.set('view', 'week'); render(); },
  open: (el) => openEditor(el.dataset.t, el.dataset.s || null),
  new: (el) => openEditor(null, null, { start: el.dataset.date, due: el.dataset.date, category: el.dataset.cat && el.dataset.cat !== '__none' ? el.dataset.cat : undefined }),
  'toggle-cat': (el) => { const c = el.dataset.c; S.hidden.has(c) ? S.hidden.delete(c) : S.hidden.add(c); LS.set('hidden', [...S.hidden]); render(); },
  'toggle-group': (el) => {
    const ids = S.data.categories.filter((c) => c.group === el.dataset.g).map((c) => c.id);
    const allOff = ids.every((id) => S.hidden.has(id));
    ids.forEach((id) => (allOff ? S.hidden.delete(id) : S.hidden.add(id)));
    LS.set('hidden', [...S.hidden]); render();
  },
  'cats-all': () => { S.hidden.clear(); LS.set('hidden', []); render(); },
  expand: (el) => { const t = el.dataset.t; S.expanded.has(t) ? S.expanded.delete(t) : S.expanded.add(t); LS.set('expanded', [...S.expanded]); render(); },
  'expand-all': () => { S.data.tasks.forEach((t) => S.expanded.add(t.id)); LS.set('expanded', [...S.expanded]); render(); },
  'collapse-all': () => { S.expanded.clear(); LS.set('expanded', []); render(); },
  zoom: (el) => { S.zoom = +el.dataset.z; LS.set('zoom', S.zoom); render(); jumpTimelineToday(); },
  'tl-today': () => jumpTimelineToday(),
  sync: () => sync(),
  'force-save': () => forceSave(),
  'merge-load': () => mergeLoad(),
  'dl-enc': async () => { downloadFile('tasks.enc', await encryptWithKey(S.crypt, S.data)); },
  theme: () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; LS.set('theme', t); },
  settings: (el, e) => { e.preventDefault(); openSettings(); },
  export: () => openExport(),
  'do-export': () => doExport(),
  lock: () => lock(),
  backdrop: (el, e) => { if (e.target === el && !el.classList.contains('sticky')) closeModal(); },
  'modal-close': () => closeModal(),
  // editor
  'ed-close': () => closeEditor(),
  'ed-save': () => saveEditor(),
  'ed-add-sub': () => { collectEditor(); const s = newSub(ED.draft); ED.draft.subtasks.push(s); renderEditor(); const el = $(`.sub-ed[data-sub-id="${s.id}"]`); el?.scrollIntoView({ block: 'center' }); $('[name="s-title"]', el)?.focus(); },
  'ed-del-sub': (el) => { collectEditor(); const s = ED.draft.subtasks[+el.dataset.i]; if ((s.title || s.description) && !confirm(`Remove subtask “${s.title || 'untitled'}”?`)) return; ED.draft.subtasks.splice(+el.dataset.i, 1); renderEditor(); },
  'ed-move-sub': (el) => { collectEditor(); const i = +el.dataset.i, a = ED.draft.subtasks; [a[i - 1], a[i]] = [a[i], a[i - 1]]; renderEditor(); },
  'ed-add-link': (el) => { collectEditor(); (el.dataset.scope === 'task' ? ED.draft.links : ED.draft.subtasks[+el.dataset.i].links).push({ label: '', url: '' }); renderEditor(); },
  'ed-del-link': (el) => { collectEditor(); (el.dataset.scope === 'task' ? ED.draft.links : ED.draft.subtasks[+el.dataset.i].links).splice(+el.dataset.li, 1); renderEditor(); },
  'ed-comment': () => {
    collectEditor();
    const text = ED.newComment.trim();
    if (!text) return;
    ED.draft.comments.push({ at: new Date().toISOString(), by: myName(), text });
    ED.newComment = '';
    renderEditor();
    toast(settings().name ? 'Comment added. It is kept when you click “Save task”.'
      : 'Comment added as “Me”. Set your name in Settings so others know who wrote it.');
  },
  'ed-delete': () => {
    if (!deleteTask(ED.draft)) return;
    closeModal(); touch();
  },
  'task-del': (el) => { const t = findTask(el.dataset.t); if (t && deleteTask(t)) touch(); },
  'ed-outlook': () => {
    collectEditor();
    const d = ED.draft;
    if (!d.due) { toast('Set a due date first.', 'error'); return; }
    window.open(outlookLink({ summary: `⚑ Due: ${d.title}`, description: describe(d), date: d.due, time: d.dueTime || '17:00', mins: 30, endsAt: true }, settings().outlook), '_blank', 'noopener');
  },
  'ed-ics': () => {
    collectEditor();
    const d = ED.draft;
    if (!d.due) { toast('Set a due date first.', 'error'); return; }
    downloadFile(`${(d.title || 'task').replace(/[^\w-]+/g, '-').slice(0, 40)}.ics`, buildICS(icsEntries([d], { subs: true, starts: true, blocks: false, done: false }), d.title), 'text/calendar');
  },
  // settings
  'set-save': () => saveSettings(),
  'set-test': async () => {
    const out = $('#test-out');
    out.textContent = 'Checking…';
    try { const r = await ghTest(readSettingsForm()); out.textContent = `✓ Connected — ${r.private ? 'private' : 'public'} repo, ${r.canPush ? 'can save' : 'read-only (cannot save)'}.`; }
    catch (e) { out.textContent = `✕ ${e.message}`; }
  },
  'cat-add': () => {
    const list = $('#cat-list'), n = list.children.length;
    list.insertAdjacentHTML('beforeend', `<div class="cat-row" data-id="c${uid()}"><input type="color" value="${PALETTE[n % PALETTE.length]}" aria-label="Colour"><input class="cat-group-in" placeholder="Group (optional)" aria-label="Group"><input class="cat-name" placeholder="Category name" aria-label="Category name"><button class="icon-btn sm" data-act="cat-del" aria-label="Delete category">✕</button></div>`);
    $('.cat-row:last-child .cat-name', list).focus();
  },
  'cat-del': (el) => el.closest('.cat-row').remove(),
  'set-pass': () => openPassChange(),
  'pass-save': () => changePass(),
  'backup-json': () => {
    if (!confirm('This file is NOT encrypted. Keep it private (don’t commit it to the repository). Continue?')) return;
    downloadFile(`tasks-backup-${iso(today())}.json`, JSON.stringify(S.data, null, 2), 'application/json');
  },
};
const CHG = {
  opt: (el) => { S[el.dataset.k] = el.checked; LS.set(el.dataset.k, el.checked); render(); },
  done: (el) => quickStatus(el.dataset.t, el.dataset.s || null, el.checked ? 'done' : 'in-progress'),
  status: (el) => quickStatus(el.dataset.t, el.dataset.s || null, el.value),
  'import-json': async (el) => {
    const f = el.files[0];
    if (!f) return;
    try {
      const d = normalize(JSON.parse(await f.text()));
      if (!confirm(`Replace all current tasks with the ${d.tasks.length} tasks in ${f.name}?`)) return;
      S.data = d; closeModal(); touch(); toast('Imported.');
    } catch (e) { toast(`Import failed: ${e.message}`, 'error'); }
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = ACT[el.dataset.act];
  if (!fn) return;
  if (el.tagName === 'A') e.preventDefault();
  fn(el, e);
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-chg]');
  if (el && CHG[el.dataset.chg]) CHG[el.dataset.chg](el, e);
  if (e.target.closest('#editor') && e.target.name === 'category') {
    const wantNew = e.target.value === '__new';
    if (wantNew !== !!ED.newCat) {
      collectEditor();
      ED.newCat = wantNew ? { name: '', group: '', color: PALETTE[S.data.categories.length % PALETTE.length] } : null;
      renderEditor();
      if (wantNew) $('#editor [name="nc-name"]').focus();
    } else if (!wantNew) $('.ed-head').style.setProperty('--c', catOf(e.target.value).color);
  }
});
document.addEventListener('input', (e) => {
  if (e.target.name === 'progress') { const o = e.target.parentElement.querySelector('.pv'); if (o) o.textContent = `${e.target.value}%`; }
});
let searchT;
$('#search').addEventListener('input', (e) => { clearTimeout(searchT); searchT = setTimeout(() => { S.search = e.target.value.trim(); render(); }, 150); });
document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if (e.key === 'Escape' && $('#modal-root').innerHTML) { ED ? closeEditor() : closeModal(); return; }
  if (!S.data || typing || $('#modal-root').innerHTML || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'n') { e.preventDefault(); openEditor(null, null, {}); }
  else if (e.key === 't') ACT.nav({ dataset: { d: '0' } });
  else if (e.key === 'ArrowLeft' && ['calendar', 'week'].includes(S.view)) ACT.nav({ dataset: { d: '-1' } });
  else if (e.key === 'ArrowRight' && ['calendar', 'week'].includes(S.view)) ACT.nav({ dataset: { d: '1' } });
  else if ('1234'.includes(e.key)) ACT.view({ dataset: { v: ['calendar', 'week', 'timeline', 'checklist'][+e.key - 1] } });
});
// Leaving the tab saves at once; coming back picks up what others saved.
document.addEventListener('visibilitychange', () => {
  if (!S.data || !canSync()) return;
  if (document.hidden) queueSave(0);
  else if (!S.dirty && !S.syncing && !modalOpen()) reloadRemote(false, true);
});
window.addEventListener('online', () => { if (S.data) queueSave(500); });
window.addEventListener('beforeunload', (e) => { if (S.dirty && canSync()) { e.preventDefault(); e.returnValue = ''; } });

$('#lock-form').addEventListener('submit', (e) => {
  e.preventDefault();
  unlock($('#lock-pass').value, $('#lock-remember').checked).catch(() => {});
});

(async function boot() {
  const saved = sessionStorage.getItem('to.pass') || LS.get('pass');
  if (saved) {
    $('#lock-remember').checked = !!LS.get('pass');
    try { await unlock(saved, !!LS.get('pass')); return; } catch { /* fall through to lock screen */ }
  }
  $('#lock-pass').focus();
})();
