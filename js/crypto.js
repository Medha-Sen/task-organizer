// AES-256-GCM encryption with a PBKDF2-SHA256 key derived from a passphrase.
// Works in browsers and in Node 20+ (globalThis.crypto).
const te = new TextEncoder();
const td = new TextDecoder();
export const ITERATIONS = 310000;

function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b) {
  const s = atob(b);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

async function derive(pass, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', te.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** New key material (fresh salt) for a passphrase. */
export async function newKey(pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { key: await derive(pass, salt, ITERATIONS), salt, iter: ITERATIONS };
}

/** Encrypt an object; returns the file text. */
export async function encryptWithKey(c, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, c.key, te.encode(JSON.stringify(obj))));
  return JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter: c.iter, salt: toB64(c.salt), iv: toB64(iv), ct: toB64(ct) }, null, 1) + '\n';
}

/** Decrypt file text with a passphrase; returns { data, crypt } or throws. */
export async function decryptText(text, pass) {
  let f;
  try { f = JSON.parse(text); } catch { throw new Error('The data file is not a valid encrypted file.'); }
  const salt = fromB64(f.salt);
  const key = await derive(pass, salt, f.iter);
  let pt;
  try { pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(f.iv) }, key, fromB64(f.ct)); }
  catch { throw new Error('Wrong passphrase.'); }
  return { data: JSON.parse(td.decode(pt)), crypt: { key, salt, iter: f.iter } };
}
