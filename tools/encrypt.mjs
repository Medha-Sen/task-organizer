// Encrypt / decrypt the organizer data with the same format the web app uses.
//   $env:TASKS_PASSPHRASE = "..."
//   node tools/encrypt.mjs encrypt seed/tasks.seed.json data/tasks.enc
//   node tools/encrypt.mjs decrypt data/tasks.enc backup.json      (keep backups out of git!)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { newKey, encryptWithKey, decryptText } from '../js/crypto.js';

const [cmd, inp, out] = process.argv.slice(2);
const pass = process.env.TASKS_PASSPHRASE;
if (!pass || !['encrypt', 'decrypt'].includes(cmd) || !inp || !out) {
  console.error('Usage: TASKS_PASSPHRASE=... node tools/encrypt.mjs <encrypt|decrypt> <input> <output>');
  process.exit(1);
}
await mkdir(dirname(out), { recursive: true });
if (cmd === 'encrypt') {
  const data = JSON.parse(await readFile(inp, 'utf8'));
  await writeFile(out, await encryptWithKey(await newKey(pass), data));
} else {
  const { data } = await decryptText(await readFile(inp, 'utf8'), pass);
  await writeFile(out, JSON.stringify(data, null, 2));
}
console.log(`${cmd}ed ${inp} -> ${out}`);
