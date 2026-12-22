// iCalendar (.ics) export + Outlook web "add event" links.
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const pad = (n) => String(n).padStart(2, '0');

function fold(line) {
  const out = [];
  let l = line;
  while (l.length > 74) { out.push(l.slice(0, 74)); l = ' ' + l.slice(74); }
  out.push(l);
  return out.join('\r\n');
}

export function localDT(date, time = '09:00') {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time || '09:00').split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm);
}
const fmtLocal = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const isoLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
/** Start/end of a timed entry; endsAt = the given time is the END (deadlines). */
function span(e) {
  const t = localDT(e.date, e.time), ms = (e.mins || 30) * 60000;
  return e.endsAt ? [new Date(t.getTime() - ms), t] : [t, new Date(t.getTime() + ms)];
}
const d8 = (s) => s.replace(/-/g, '');
function nextDay(s) {
  const [y, m, d] = s.split('-').map(Number);
  const x = new Date(y, m - 1, d + 1);
  return `${x.getFullYear()}${pad(x.getMonth() + 1)}${pad(x.getDate())}`;
}

/**
 * entries: [{ uid, summary, description, date, time, mins, endDate, allDay, alarm (minutes, <0 none), transparent, categories }]
 */
export function buildICS(entries, calName = 'PhD Tasks') {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Task Organizer//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(calName)}`];
  for (const e of entries) {
    L.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp}`, `SUMMARY:${esc(e.summary)}`);
    if (e.allDay) {
      L.push(`DTSTART;VALUE=DATE:${d8(e.date)}`, `DTEND;VALUE=DATE:${nextDay(e.endDate || e.date)}`);
    } else {
      const [s, en] = span(e);
      L.push(`DTSTART:${fmtLocal(s)}`, `DTEND:${fmtLocal(en)}`);
    }
    if (e.description) L.push(`DESCRIPTION:${esc(e.description)}`);
    if (e.categories) L.push(`CATEGORIES:${esc(e.categories)}`);
    L.push(`TRANSP:${e.transparent ? 'TRANSPARENT' : 'OPAQUE'}`);
    if (!e.allDay && e.alarm != null && e.alarm >= 0) {
      L.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.summary)}`, `TRIGGER:-PT${e.alarm}M`, 'END:VALARM');
    }
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

/** Outlook on the web compose link. kind: 'office' (work/school) or 'live' (personal). */
export function outlookLink(e, kind = 'office') {
  const base = kind === 'live' ? 'https://outlook.live.com' : 'https://outlook.office.com';
  const [s, en] = span(e);
  const p = new URLSearchParams({
    path: '/calendar/action/compose', rru: 'addevent',
    subject: e.summary, startdt: isoLocal(s), enddt: isoLocal(en), body: e.description || '',
  });
  return `${base}/calendar/0/deeplink/compose?${p}`;
}

export function downloadFile(name, text, mime = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
