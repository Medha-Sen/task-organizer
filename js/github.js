// Minimal GitHub Contents API client for one file.
const url = (st) =>
  `https://api.github.com/repos/${encodeURIComponent(st.owner)}/${encodeURIComponent(st.repo)}/contents/` +
  st.path.split('/').map(encodeURIComponent).join('/');

const headers = (st) => ({
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  ...(st.token ? { Authorization: `Bearer ${st.token}` } : {}),
});

async function fail(r) {
  const j = await r.json().catch(() => ({}));
  const hint = r.status === 401 ? ' (token invalid or expired)'
    : r.status === 403 || r.status === 404 ? ' (check owner/repo and that the token can write Contents)' : '';
  return Object.assign(new Error(`GitHub ${r.status}: ${j.message || r.statusText}${hint}`), { status: r.status });
}

/** Returns { text, sha } or null when the file does not exist. */
export async function ghGet(st) {
  const r = await fetch(`${url(st)}?ref=${encodeURIComponent(st.branch || 'main')}`, { headers: headers(st), cache: 'no-store' });
  if (r.status === 404) return null;
  if (!r.ok) throw await fail(r);
  const j = await r.json();
  return { text: atob(j.content.replace(/\n/g, '')), sha: j.sha };
}

/** Creates or updates the file; returns the new sha. */
export async function ghPut(st, text, sha, message) {
  const body = { message, content: btoa(text), branch: st.branch || 'main', ...(sha ? { sha } : {}) };
  const r = await fetch(url(st), {
    method: 'PUT',
    headers: { ...headers(st), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw await fail(r);
  return (await r.json()).content.sha;
}

/** Checks access to the repo. */
export async function ghTest(st) {
  const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(st.owner)}/${encodeURIComponent(st.repo)}`,
    { headers: headers(st), cache: 'no-store' });
  if (!r.ok) throw await fail(r);
  const j = await r.json();
  return { private: j.private, canPush: !!j.permissions?.push };
}
