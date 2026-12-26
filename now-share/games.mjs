// Recently played games from what is already on this Mac: FX Steam Launcher's play statistics and the
// native Steam client's app manifests. Only the name, store id, last time and play time are taken.

import { execFile } from 'node:child_process';
import { open, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const SUPPORT = path.join(os.homedir(), 'Library/Application Support');
const FX_STATS = path.join(SUPPORT, 'es.fxgam.steamac/game-stats.json');
const STEAMAPPS = path.join(SUPPORT, 'Steam/steamapps');
const FX_LOG = path.join(os.homedir(), 'Library/Logs/es.fxgam.steamac/steamac-vm.log');
const LOG_TAIL_BYTES = 1024 * 1024;
// Desktop pets and the like stay open all day; they are not "what I'm playing".
const BACKGROUND_APPIDS = new Set([3419430]); // Bongo Cat
const RECENT_LIMIT = 4;
const RECENT_MS = 60 * 24 * 60 * 60 * 1000;

export function fxGames(stats) {
  return (stats?.games ?? []).flatMap((g) => {
    const lastPlayed = Date.parse(g.lastPlayed);
    if (!g.name || !Number.isFinite(lastPlayed)) return [];
    return [{ name: String(g.name), appid: Number(g.appid) || null, lastPlayed, playSeconds: Number(g.totalPlayS) || 0 }];
  });
}

export function manifestGame(text) {
  const field = (key) => text.match(new RegExp(`"${key}"\\s+"([^"]*)"`, 'i'))?.[1];
  const name = field('name');
  const lastPlayed = Number(field('LastPlayed')) * 1000;
  if (!name || !lastPlayed || /^Steamworks Common|^Proton|Steam Linux Runtime/i.test(name)) return null;
  return { name, appid: Number(field('appid')) || null, lastPlayed, playSeconds: 0 };
}

// Newest first, one entry per game.
export function mergeRecent(lists, now = Date.now()) {
  const byId = new Map();
  for (const game of lists.flat()) {
    const key = game.appid ?? game.name;
    const prev = byId.get(key);
    if (!prev) byId.set(key, { ...game });
    else {
      prev.lastPlayed = Math.max(prev.lastPlayed, game.lastPlayed);
      prev.playSeconds = Math.max(prev.playSeconds, game.playSeconds);
    }
  }
  return [...byId.values()]
    .filter((g) => now - g.lastPlayed < RECENT_MS)
    .sort((a, b) => b.lastPlayed - a.lastPlayed)
    .slice(0, RECENT_LIMIT)
    .map((g) => ({ ...g, lastPlayed: new Date(g.lastPlayed).toISOString() }));
}

async function readFx() {
  try {
    return fxGames(JSON.parse(await readFile(FX_STATS, 'utf8')));
  } catch {
    return [];
  }
}

async function readManifests() {
  try {
    const files = (await readdir(STEAMAPPS)).filter((f) => /^appmanifest_\d+\.acf$/.test(f));
    const games = await Promise.all(files.map(async (f) => manifestGame(await readFile(path.join(STEAMAPPS, f), 'utf8'))));
    return games.filter(Boolean);
  } catch {
    return [];
  }
}

let recent = [];
export const recentGames = () => recent;

// The store's name and cover image for a game. Only the public game id is sent. Answers are remembered.
const store = new Map();
async function storeInfo(appid) {
  if (!appid) return null;
  if (store.has(appid)) return store.get(appid);
  try {
    const res = await fetch(`https://store.steampowered.com/api/appdetails?appids=${Number(appid)}&filters=basic`, {
      signal: AbortSignal.timeout(6000),
    });
    const data = res.ok ? (await res.json())?.[appid]?.data : null;
    if (!data) return null;
    const cover = /^https:\/\/[a-z.]+\.steamstatic\.com\//.test(data.header_image ?? '') ? data.header_image : null;
    const info = { name: typeof data.name === 'string' ? data.name : null, cover };
    store.set(appid, info);
    return info;
  } catch {
    return null; // tried again on the next round
  }
}

export const coverFor = async (appid) => (await storeInfo(appid))?.cover ?? null;

export async function collectGames() {
  const games = mergeRecent(await Promise.all([readFx(), readManifests()]));
  recent = await Promise.all(games.map(async (g) => ({ ...g, cover: await coverFor(g.appid) })));
}

// ---------- what is running right now ----------

// The game FX Steam Launcher says is running, from the lines after its latest start-up header.
export function fxRunning(log) {
  const headers = [...log.matchAll(/FX Steam Launcher started \(pid (\d+),/g)];
  const header = headers.at(-1);
  const session = header ? log.slice(header.index) : log;
  const running = new Set();
  let seen = false;
  for (const m of session.matchAll(/game stats: (\d+) (started|ended)/g)) {
    const appid = Number(m[1]);
    if (BACKGROUND_APPIDS.has(appid)) continue;
    seen = true;
    running.delete(appid);
    if (m[2] === 'started') running.add(appid);
  }
  return { appid: [...running].at(-1) ?? null, pid: header ? Number(header[1]) : null, seen };
}

async function tail(file) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

const processList = () => new Promise((resolve) => {
  execFile('/bin/ps', ['-axo', 'pid=,command='], { maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? '' : out));
});

let lastFx = null;

async function fxNow(processes) {
  // A crash can leave no "ended" line, so the launcher's VM process has to still be there.
  const vm = [...processes.matchAll(/^\s*(\d+) .*FX Steam Launcher\.app\/Contents\/MacOS\/steamac-vm/gm)].map((m) => Number(m[1]));
  if (!vm.length) return null;
  try {
    const read = fxRunning(await tail(FX_LOG));
    let { appid, pid } = read;
    // A long session can push its "started" line out of the part we read: keep what we already saw.
    if (!appid && !read.seen && lastFx && vm.includes(lastFx.pid)) ({ appid, pid } = lastFx);
    if (!appid || (pid && !vm.includes(pid))) {
      lastFx = null;
      return null;
    }
    lastFx = { appid, pid: pid ?? vm[0] };
    const known = (await readFx()).find((g) => g.appid === appid);
    return { appid, name: known?.name ?? (await storeInfo(appid))?.name ?? `Steam 遊戲 ${appid}` };
  } catch {
    return null;
  }
}

// Native Mac games run from steamapps/common/<folder>/; the manifest gives the real name and id.
async function steamNow(processes) {
  const folders = new Set([...processes.matchAll(/steamapps[\\/]common[\\/]([^\\/\n]+)[\\/]/g)].map((m) => m[1]));
  if (!folders.size) return null;
  let files = [];
  try {
    files = (await readdir(STEAMAPPS)).filter((f) => /^appmanifest_\d+\.acf$/.test(f));
  } catch {
    return null;
  }
  for (const file of files) {
    const text = await readFile(path.join(STEAMAPPS, file), 'utf8').catch(() => '');
    const dir = text.match(/"installdir"\s+"([^"]*)"/i)?.[1];
    const game = manifestGame(text);
    if (dir && folders.has(dir) && game && !BACKGROUND_APPIDS.has(game.appid)) return { appid: game.appid, name: game.name };
  }
  return null;
}

let playing = null;
export const nowPlaying = () => playing;

export async function collectNowPlaying() {
  const processes = await processList();
  const game = (await fxNow(processes)) ?? (await steamNow(processes));
  playing = game ? { ...game, cover: await coverFor(game.appid) } : null;
  return playing;
}
