// The clipboard is read only while sharing (see piik.mjs for what is taken from it), and the room is
// guarded with a viewing key.

import { execFile } from 'node:child_process';
import { randomInt, timingSafeEqual } from 'node:crypto';

const KEY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alike characters
const KEY_LENGTH = 6;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_WRONG = 10;
const MAX_WRONG_TOTAL = 200;

const run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 4000 }, (err, out) => resolve(err ? '' : String(out).trim()));
});

export const readClipboard = () => run('/usr/bin/pbpaste', []);

export const newViewKey = () => Array.from({ length: KEY_LENGTH }, () => KEY_ALPHABET[randomInt(KEY_ALPHABET.length)]).join('');

// Checks keys typed on the public page. Wrong guesses are limited per visitor and, much higher, overall.
export function createKeyGate(now = Date.now) {
  const wrong = new Map(); // visitor → times of wrong tries
  return (typed, key, visitor = '') => {
    let total = 0;
    for (const [who, times] of wrong) {
      const recent = times.filter((t) => now() - t < WINDOW_MS);
      if (recent.length) wrong.set(who, recent);
      else wrong.delete(who);
      total += recent.length;
    }
    if ((wrong.get(visitor)?.length ?? 0) >= MAX_WRONG || total >= MAX_WRONG_TOTAL) return 'locked';
    const a = Buffer.from(String(typed ?? '').trim().toUpperCase());
    const b = Buffer.from(String(key));
    if (b.length && a.length === b.length && timingSafeEqual(a, b)) return 'ok';
    wrong.set(visitor, [...(wrong.get(visitor) ?? []), now()]);
    return 'wrong';
  };
}
