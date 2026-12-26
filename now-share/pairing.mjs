// Pairing a phone with a short code. The panel shows a 6-digit code; the phone sends it once and gets
// its own key, which can be revoked without changing the host key. Only hashes of those keys are kept.

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import os from 'node:os';

export const CODE_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_DEVICES = 10;

const hash = (key) => createHash('sha256').update(key).digest('hex');
const sameText = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createPairing(devices = [], now = Date.now) {
  let pending = null; // { code, expires, attempts }
  return {
    devices: () => devices,
    start() {
      pending = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expires: now() + CODE_TTL_MS, attempts: 0 };
      return { code: pending.code, expires: pending.expires };
    },
    current: () => (pending && pending.expires > now() ? { code: pending.code, expires: pending.expires } : null),
    // Returns the new device's key, or null. A code works once and dies after a few wrong tries.
    redeem(code, name) {
      if (!pending || pending.expires <= now() || typeof code !== 'string') return null;
      if (!sameText(code, pending.code)) {
        pending.attempts += 1;
        if (pending.attempts >= MAX_ATTEMPTS) pending = null;
        return null;
      }
      pending = null;
      const key = randomBytes(24).toString('base64url');
      devices.push({ tls: true, id: randomBytes(6).toString('hex'), name: String(name || '手機').slice(0, 60), hash: hash(key), createdAt: now(), seenAt: now() });
      devices.splice(0, Math.max(0, devices.length - MAX_DEVICES));
      return key;
    },
    find(key) {
      if (typeof key !== 'string' || !key) return null;
      const h = hash(key);
      return devices.find((d) => sameText(d.hash, h)) ?? null;
    },
    remove(id) {
      const at = devices.findIndex((d) => d.id === id);
      if (at >= 0) devices.splice(at, 1);
    },
  };
}

// Private and tailnet IPv4 ranges: the only places a paired phone can call from.
export function isPrivateAddress(address) {
  const ip = String(address ?? '').replace(/^::ffff:/, '');
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return ip === '::1';
  const [a, b] = parts;
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

// The Mac's address on the local network (physical interfaces only, not VM bridges or the tailnet).
export function lanAddresses(interfaces = os.networkInterfaces()) {
  return Object.entries(interfaces)
    .filter(([name]) => /^en\d+$/.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((i) => i.family === 'IPv4' && !i.internal && isPrivateAddress(i.address))
    .map((i) => i.address);
}
