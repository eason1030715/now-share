// "This Mac" numbers, taken from the Stats app (eu.exelban.Stats): load, memory, disk, current power and
// accumulated energy are the values Stats itself shows. Its database log is only read.
// Nothing is measured or calculated here. Without a running Stats there is nothing to show.

import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { latestValues } from './leveldb.mjs';

const DB = path.join(os.homedir(), 'Library/Application Support/Stats/lldb');
const STALE_MS = 60_000; // Stats writes every few seconds while it runs
const KEY_STALE_MS = 150_000; // a single reading that stopped (module turned off in Stats)

const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const percent = (share) => (num(share) === null ? null : Math.round(share * 100));

// Picks the public numbers out of Stats' records. Names, paths and serial-like fields are left behind.
export function fromStats(values) {
  const get = (key) => json(values.get(key) ?? '');
  const sensors = get('Sensors@SensorsReader')?.sensors ?? [];
  const sensor = (key) => num(sensors.find((s) => s.payload?.key === key)?.payload.value);
  const ram = get('RAM@UsageReader');
  const root = get('Disk@CapacityReader')?.array?.find((d) => d.root);
  const watts = sensor('PSTR');
  const wh = sensor('Total System Consumption');
  return {
    cpu: percent(get('CPU@LoadReader')?.totalUsage),
    gpu: percent(get('GPU@InfoReader')?.list?.[0]?.utilization),
    ramUsed: num(ram?.used),
    ramTotal: num(ram?.total),
    diskUsed: num(root?.size) === null || num(root?.free) === null ? null : root.size - root.free,
    diskTotal: num(root?.size),
    watts: watts === null ? null : Number(watts.toFixed(1)),
    wh: wh === null ? null : Number(wh.toFixed(1)),
  };
}

let seen = new Map(); // kept across reads: a freshly rotated log may not hold every key yet
const written = new Map(); // key → { sequence, at }: when its sequence number last moved
let latest = null;
export const systemStats = () => latest;

async function newestLog() {
  const files = (await readdir(DB)).filter((f) => f.endsWith('.log'));
  const stamped = await Promise.all(files.map(async (f) => ({ file: path.join(DB, f), at: (await stat(path.join(DB, f))).mtimeMs })));
  return stamped.sort((a, b) => b.at - a.at)[0] ?? null;
}

export async function collectSystem() {
  const log = await newestLog().catch(() => null);
  if (!log || Date.now() - log.at > STALE_MS) {
    latest = null;
    seen = new Map();
    return;
  }
  const sequences = new Map();
  for (const [key, value] of latestValues(await readFile(log.file), sequences)) {
    if (!key.startsWith('history@')) seen.set(key, value);
  }
  const now = Date.now();
  for (const [key, sequence] of sequences) {
    if (written.get(key)?.sequence !== sequence) written.set(key, { sequence, at: now });
  }
  for (const key of seen.keys()) {
    if (now - (written.get(key)?.at ?? 0) > KEY_STALE_MS) seen.delete(key);
  }
  latest = { chip: os.cpus()[0]?.model ?? '', uptimeSeconds: Math.round(os.uptime()), ...fromStats(seen) };
}
