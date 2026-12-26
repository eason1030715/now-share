// now-share: a flat "what I'm doing" page for this Mac, built to sit beside Piik.
//
// Two listeners on purpose:
//   public  (NOW_PUBLIC_PORT, default 7788) serves only the public page and GET /api/state.
//           Expose THIS one to the internet with Tailscale Funnel.
//   host    (NOW_HOST_PORT, default 7789) serves the control panel and write APIs,
//           gated by a host key. Expose it only to your tailnet with Tailscale Serve.
// Both bind to 127.0.0.1; Tailscale proxies to them.

import http from 'node:http';
import https from 'node:https';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { existsSync, openSync, closeSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectSignals, latestSignals } from './signals.mjs';
import { detect } from './detect.mjs';
import { DATA_DIR } from './paths.mjs';
import { createKeyGate, newViewKey, readClipboard } from './room.mjs';
import { clipboardChange, isRoomLink, launcherUrl, piikIsInFront, piikMajor, roomCodeFrom } from './piik.mjs';
import { loadCertificate } from './tls.mjs';
import { collectSystem, systemStats } from './system.mjs';
import { createPairing, isPrivateAddress, lanAddresses } from './pairing.mjs';
import { collectGames, nowPlaying, recentGames } from './games.mjs';
import { FIELDS as HEALTH_FIELDS, addHistory, freshReadings, mergeReadings, parseReadings } from './health.mjs';
import { isDiscordId, localSteamId, readDiscord, readSteamProfile, steamProfilePath } from './presence.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const HEALTH_FILE = path.join(DATA_DIR, 'health.json');
const DEVICES_FILE = path.join(DATA_DIR, 'devices.json');
// Paired phones reach the panel here by IP address, over the local network or the tailnet.
const DEVICE_PORT = Number(process.env.NOW_DEVICE_PORT ?? 7790);

const BIND = process.env.NOW_BIND ?? '127.0.0.1';
const PUBLIC_PORT = Number(process.env.NOW_PUBLIC_PORT ?? 7788);
const HOST_PORT = Number(process.env.NOW_HOST_PORT ?? 7789);
const PIIK_APP = process.env.PIIK_APP ?? '/Applications/Piik App.app';
const PIIK_BIN = process.env.PIIK_BIN ?? path.join(PIIK_APP, 'Contents/MacOS/piik-app');
const PIIK_PORT = Number(process.env.PIIK_PORT ?? 8787);
// 'link' = Piik public invite (reachable from the internet, a new address on every start);
// 'local' = Piik local room (Tailscale only).
// 'site' (default) = the official Piik site runs the room; Piik App only supplies screen capture.
// 'link' = Piik public invite on this Mac; 'local' = Piik local room (Tailscale only).
const PIIK_MODE = ['local', 'link'].includes(process.env.PIIK_MODE) ? process.env.PIIK_MODE : 'site';
const PIIK_SITE = process.env.PIIK_SITE ?? 'https://demo.piik.tv';
const PIIK_LOG = path.join(DATA_DIR, 'piik-local.log');
const NOW_BROWSER = process.env.NOW_BROWSER ?? 'Google Chrome';
const TAILSCALE = process.env.TAILSCALE_BIN ?? '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

const ACTIVITIES = {
  working: { label: '工作中', color: '#3478e5' },
  browsing: { label: '上網中', color: '#2b9bb3' },
  chatting: { label: '聊天中', color: '#3f9f6b' },
  coding: { label: '寫程式', color: '#6b5ce7' },
  gaming: { label: '打遊戲', color: '#e0833a' },
  meeting: { label: '開會中', color: '#5b6b7a' },
  studying: { label: '學習中', color: '#3a8f8a' },
  watching: { label: '看影片', color: '#d64541' },
  music: { label: '聽音樂', color: '#e05297' },
  drawing: { label: '畫畫', color: '#2fa66a' },
  eating: { label: '吃飯', color: '#c9833a' },
  sleeping: { label: '睡覺中', color: '#4b4f7a' },
  break: { label: '休息一下', color: '#d98e04' },
  away: { label: '暫時離開', color: '#8ea3b8' },
};
const MAX_STATUS = 140;
const MAX_BODY = 16 * 1024;

const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://*.steamstatic.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- persistence ----------
async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJson(file, data) {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await rename(tmp, file);
}

const saved = await readJson(STATE_FILE, {});
// What the public page may show. Off by default for the full URL, since it can carry private query strings.
// Health is private by default; the host has to turn it on.
const DEFAULT_SIGNAL_SETTINGS = { app: true, tab: true, tabUrl: false, game: true, link: true, recentGames: true, health: false, discord: true, steamProfile: true, system: true };
const savedSignals = saved.signalSettings && typeof saved.signalSettings === 'object' ? saved.signalSettings : {};
const state = {
  signalSettings: Object.fromEntries(
    Object.entries(DEFAULT_SIGNAL_SETTINGS).map(([k, v]) => [k, typeof savedSignals[k] === 'boolean' ? savedSignals[k] : v]),
  ),
  status: typeof saved.status === 'string' ? saved.status : '',
  // true: the status and type follow what the Mac is doing; false: what the host typed and picked.
  autoDetect: saved.autoDetect !== false,
  activity: Object.hasOwn(ACTIVITIES, saved.activity) ? saved.activity : 'working',
  // Sharing cannot survive a restart: Piik has to be started again by hand.
  sharing: false,
  inviteUrl: typeof saved.inviteUrl === 'string' ? saved.inviteUrl : '',
  // A link the host copies from the Bilibili app (or anywhere) to show as "正在看".
  nowLink: typeof saved.nowLink === 'string' ? saved.nowLink : '',
  // Accounts for online presence. Empty means nothing is requested from those services.
  discordId: typeof saved.discordId === 'string' ? saved.discordId : '',
  steamProfile: typeof saved.steamProfile === 'string' ? saved.steamProfile : '',
  // Health items the host keeps to themselves even while health is public.
  healthHidden: Array.isArray(saved.healthHidden) ? saved.healthHidden.filter((n) => Object.hasOwn(HEALTH_FIELDS, n)) : [],
  // The room code is only for people who have this key (unless turned off).
  requireKey: saved.requireKey !== false,
  // "看我在幹嘛" for everyone. The address it leads to contains the room code, so turning this off
  // puts the button behind the key too.
  watchPublic: saved.watchPublic !== false,
  viewKey: typeof saved.viewKey === 'string' && saved.viewKey ? saved.viewKey : newViewKey(),
  roomCode: '', // found while sharing; never saved
  // The owner's fixed Piik address, filled in when a share starts (a copied room link replaces it).
  channelUrl: typeof saved.channelUrl === 'string' ? saved.channelUrl : '',
  // Where /watch sends visitors while Piik is sharing. Never printed on the public page.
  watchUrl: typeof saved.watchUrl === 'string' ? saved.watchUrl : '',
  updatedAt: Number(saved.updatedAt) || Date.now(),
};

let config = await readJson(CONFIG_FILE, null);
if (!config?.hostKey) {
  config = { hostKey: randomBytes(24).toString('base64url') };
  await writeJson(CONFIG_FILE, config);
}

// A separate key that can only upload health readings, so the phone or watch never holds the host key.
if (!config.healthKey) {
  config.healthKey = randomBytes(24).toString('base64url');
  await writeJson(CONFIG_FILE, config);
}
// Phone connections are encrypted with this Mac's own certificate. Without it they stay off.
const phoneTls = await loadCertificate(DATA_DIR).catch((err) => {
  console.error('[now-share] no certificate, phone connections are off:', err.message);
  return null;
});
let health = await readJson(HEALTH_FILE, {});
const storedDevices = await readJson(DEVICES_FILE, []);
// Keys issued before the link was encrypted may have been seen on the network: they are not accepted.
const pairing = createPairing(Array.isArray(storedDevices) ? storedDevices.filter((d) => d.tls) : []);
let deviceWrite = Promise.resolve();
function saveDevices() {
  deviceWrite = deviceWrite.then(() => writeJson(DEVICES_FILE, pairing.devices())).catch((err) => console.error('[now-share] devices save failed', err));
  return deviceWrite;
}
// One write at a time: the Mac and the phone can upload at the same moment.
let healthWrite = Promise.resolve();
function saveHealth() {
  healthWrite = healthWrite.then(() => writeJson(HEALTH_FILE, health)).catch((err) => console.error('[now-share] health save failed', err));
  return healthWrite;
}

// The avatar is fetched here and served from this site: Discord's own address would contain the user id.
let avatar = null; // { source, type, body, version }
async function refreshAvatar(source) {
  if (!source) {
    avatar = null;
    return;
  }
  if (avatar?.source === source) return;
  avatar = null; // never show the previous account's picture while fetching
  try {
    const res = await fetch(source, { signal: AbortSignal.timeout(6000) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !/^image\/(png|gif|jpeg|webp)$/.test(type)) return;
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length <= 2 * 1024 * 1024) avatar = { source, type, body, version: Date.now() };
  } catch {
    // Tried again on the next round.
  }
}

// Latest answers from Discord (Lanyard) and Steam.
const online = { discord: null, steam: null };
let onlineRun = 0;
async function refreshOnline() {
  const run = ++onlineRun;
  const discord = state.discordId && state.signalSettings.discord
    ? await readDiscord(state.discordId).catch(() => ({ error: '連不上 Lanyard' }))
    : null;
  const steam = state.steamProfile && state.signalSettings.steamProfile
    ? await readSteamProfile(state.steamProfile).catch(() => ({ error: '連不上 Steam' }))
    : null;
  if (run !== onlineRun) return; // a newer refresh (changed settings) wins
  online.discord = discord;
  online.steam = steam;
  await refreshAvatar(discord?.avatarUrl ?? null);
}

let saving = Promise.resolve();
function saveState() {
  saving = saving.then(() => writeJson(STATE_FILE, state)).catch((err) => console.error('[now-share] save failed', err));
  return saving;
}
function touch() {
  state.updatedAt = Date.now();
}

// ---------- auth ----------
function keyMatches(candidate) {
  if (typeof candidate !== 'string' || !candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(config.hostKey);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookieValue(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function isHostRequest(req) {
  return keyAllows(req.headers['x-host-key']) || keyAllows(cookieValue(req, 'now_host'));
}

// The host key, or the key of a paired phone.
function keyAllows(candidate) {
  return keyMatches(candidate) || Boolean(pairing.find(candidate));
}

function requireHost(req) {
  if (!isHostRequest(req)) throw new HttpError(401, '需要主機金鑰');
}

// Note when each paired phone was last here (saved at most once a minute).
let devicesSaved = 0;
function rememberPhone(req) {
  const device = pairing.find(req.headers['x-host-key']) ?? pairing.find(cookieValue(req, 'now_host'));
  if (!device) return;
  device.seenAt = Date.now();
  if (device.seenAt - devicesSaved > 60_000) {
    devicesSaved = device.seenAt;
    saveDevices();
  }
}

// ---------- helpers ----------
// Browsers use the address as the title of a page that has none. Show just the domain then.
function safeTitle({ title, domain }) {
  const bare = (text) => text.replace(/^[a-z]+:\/\//i, '').replace(/^www\./i, '');
  const host = bare(domain ?? '');
  const rest = bare(title);
  const looksLikeAddress = host && rest.startsWith(host) && /^([/?#:]|$)/.test(rest.slice(host.length));
  return looksLikeAddress ? domain : title;
}

// Only the signals the host allows, and no more detail than allowed (title and domain, not the full URL).
function publicSignals() {
  const cfg = state.signalSettings;
  const s = latestSignals();
  const out = {};
  if (cfg.app && s.app) out.app = s.app;
  // A Piik page could give the room away through its title or address.
  const onPiik = s.tab && (/(^|\.)piik\.cc$|\.trycloudflare\.com$|^127\.0\.0\.1$/.test(s.tab.domain ?? '')
    || s.tab.domain === new URL(PIIK_SITE).hostname || /piik/i.test(s.tab.title ?? ''));
  if (cfg.tab && s.tab && !onPiik) out.tab = cfg.tabUrl ? s.tab : { title: safeTitle(s.tab), domain: s.tab.domain };
  if (cfg.game && s.game) out.game = s.game;
  if (cfg.link && state.nowLink && !isPiikAddress(state.nowLink)) out.link = state.nowLink;
  return out;
}

// What the Mac is doing, from the allowed signals only. `detectedAt` moves when the answer changes.
let detected = { key: '', at: Date.now() };
function detection(signals) {
  const s = latestSignals();
  const found = detect({
    app: signals.app,
    bundleId: signals.app ? s.bundleId : null,
    tab: signals.tab,
    game: signals.game,
    idleSeconds: signals.app || signals.game || signals.tab ? s.idleSeconds : 0,
  });
  const key = found ? `${found.activity}|${found.text}` : '';
  if (key !== detected.key) detected = { key, at: Date.now() };
  return found;
}

// The header shows what the Mac is doing right now: a game first, then the front app's name.
// It uses the same privacy toggles as the feed. With neither, the manual activity is shown.
function presenceOf(signals) {
  if (signals.game) return { kind: 'game', label: `在玩 ${signals.game}`, color: '#1b8fd6' };
  if (signals.app) return { kind: 'app', label: `正在用 ${signals.app}`, color: '#6b5ce7' };
  return null;
}

// Each block is left out unless its toggle is on and it has something real to show.
function publicOnline() {
  const cfg = state.signalSettings;
  const out = {};
  if (cfg.discord && state.discordId && online.discord && !online.discord.error) {
    const { avatarUrl, ...rest } = online.discord;
    out.discord = { ...rest, avatar: avatar && avatar.source === avatarUrl ? `/avatar/discord?v=${avatar.version}` : null };
  }
  if (cfg.steamProfile && state.steamProfile && online.steam && !online.steam.error) out.steam = online.steam;
  if (cfg.system && systemStats()) out.system = systemStats();
  const now = cfg.game ? nowPlaying() : null;
  const recent = cfg.recentGames ? recentGames() : [];
  if (now || recent.length) out.games = { now, recent };
  if (cfg.health) {
    const readings = freshReadings(health, Date.now(), state.healthHidden);
    if (Object.keys(readings).length) {
      out.health = readings;
      // Charts only for items that are shown, today's points only.
      const midnight = new Date().setHours(0, 0, 0, 0);
      out.healthHistory = Object.fromEntries(Object.entries(health.history ?? {})
        .filter(([name]) => readings[name])
        .map(([name, points]) => [name, points.filter((p) => p.at >= midnight)]));
    }
  }
  return out;
}

function publicState() {
  const signals = publicSignals();
  const auto = state.autoDetect ? detection(signals) : null;
  // In auto mode an old manual note is never shown: with nothing detected the page just says online.
  const unknown = state.autoDetect && !auto;
  const activity = auto?.activity ?? state.activity;
  const a = unknown ? { label: '在線', color: '#8ea3b8' } : ACTIVITIES[activity];
  return {
    status: state.autoDetect ? (auto?.text ?? '') : state.status,
    activity,
    activityLabel: a.label,
    activityColor: a.color,
    // In auto mode the headline already says it, so the label stays the activity type.
    presence: auto ? null : presenceOf(signals),
    sharing: state.sharing,
    signals,
    ...publicOnline(),
    watchable: Boolean(state.watchUrl) && state.sharing && state.watchPublic,
    // With a key required, the public page only learns that there is a room.
    room: state.sharing && (state.roomCode || (!state.watchPublic && state.watchUrl))
      ? { locked: state.requireKey, code: state.requireKey ? null : state.roomCode, watchLocked: !state.watchPublic && Boolean(state.watchUrl) }
      : null,
    updatedAt: auto ? Math.max(state.updatedAt, detected.at) : state.updatedAt,
  };
}

let tsCache = { at: 0, value: null };
function tailscaleInfo() {
  if (Date.now() - tsCache.at < 30_000) return Promise.resolve(tsCache.value);
  return new Promise((resolve) => {
    execFile(TAILSCALE, ['status', '--json'], { timeout: 4000 }, (err, stdout) => {
      let value = null;
      if (!err) {
        try {
          const self = JSON.parse(stdout).Self;
          value = {
            dnsName: String(self.DNSName ?? '').replace(/\.$/, ''),
            ip: (self.TailscaleIPs ?? []).find((ip) => !ip.includes(':')) ?? null,
            online: Boolean(self.Online),
          };
        } catch {
          value = null;
        }
      }
      tsCache = { at: Date.now(), value };
      resolve(value);
    });
  });
}

// `owner`: the caller used the host key (not a paired phone's key).
async function hostState(owner = false) {
  return {
    ...publicState(),
    // The form always edits the manual values, even while auto detection is showing.
    status: state.status,
    activity: state.activity,
    autoDetect: state.autoDetect,
    detected: state.autoDetect ? (detection(publicSignals())?.text ?? null) : null,
    inviteUrl: state.inviteUrl,
    activities: ACTIVITIES,
    signalSettings: state.signalSettings,
    signalPreview: latestSignals(),
    discordId: state.discordId,
    steamProfile: state.steamProfile,
    onlineErrors: { discord: online.discord?.error ?? null, steam: online.steam?.error ?? null },
    healthKey: owner ? config.healthKey : null,
    healthPreview: freshReadings(health),
    healthHidden: state.healthHidden,
    devices: pairing.devices().map(({ id, name, seenAt, health: sync }) => ({ id, name, seenAt, health: sync ?? null })),
    pairing: pairing.current(),
    lanAddresses: lanAddresses(),
    devicePort: DEVICE_PORT,
    safetyCode: phoneTls?.code ?? null,
    nowLink: state.nowLink,
    channelUrl: state.channelUrl,
    watchUrl: state.watchUrl,
    requireKey: state.requireKey,
    watchPublic: state.watchPublic,
    viewKey: state.viewKey,
    roomCode: state.roomCode,
    tailscale: await tailscaleInfo(),
    piikAppFound: existsSync(PIIK_BIN),
    // Piik 3 keeps sharing on its own: stopping here only takes it off the public page.
    piikOwnsSharing: (await piikMajor(PIIK_APP)) >= 3,
  };
}

function cleanText(raw) {
  const text = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return Array.from(text).slice(0, MAX_STATUS).join('');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, '內容太大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const body = text ? JSON.parse(text) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
        resolve(body);
      } catch {
        reject(new HttpError(400, '請求格式錯誤'));
      }
    });
    req.on('error', reject);
  });
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
  res.end(JSON.stringify(body));
}

async function sendPublicFile(res, name) {
  const body = await readFile(path.join(PUBLIC_DIR, name));
  res.writeHead(200, {
    'content-type': TYPES[path.extname(name)] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

// Pages ship their CSS and JS inline: the in-app browser blocks subresource requests to this origin,
// which left the page unstyled. A per-response nonce keeps the inline code under CSP.
async function sendPage(res, name) {
  const nonce = randomBytes(16).toString('base64');
  const scriptFile = name === 'host.html' ? 'host.js' : 'now-view.js';
  const [html, css, js] = await Promise.all([
    readFile(path.join(PUBLIC_DIR, name), 'utf8'),
    readFile(path.join(PUBLIC_DIR, 'now-ui.css'), 'utf8'),
    readFile(path.join(PUBLIC_DIR, scriptFile), 'utf8'),
  ]);
  const page = html
    .replace('<link rel="stylesheet" href="/now-ui.css">', () => `<style nonce="${nonce}">${css}</style>`)
    .replace(`<script src="/${scriptFile}" type="module"></script>`, () => `<script type="module" nonce="${nonce}">${js}</script>`);
  res.writeHead(200, {
    'content-type': TYPES['.html'],
    'cache-control': 'no-cache',
    ...SECURITY_HEADERS,
    'content-security-policy': `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' data: https://*.steamstatic.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
  });
  res.end(page);
}

// ---------- Piik local room ----------
// The round button runs Piik's own local room (--local) on this Mac's Tailscale address.
// The screen is still picked by hand, in the Host page that opens in the browser.
const STRIP_ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let room = null; // { child, siteUrl, hostUrl }

// Piik 3 and newer: open its launcher page in Chrome. Sharing is started there, and stopping here
// leaves the App alone.
async function openPiikApp() {
  const url = await launcherUrl(PIIK_APP);
  if (!url) throw new HttpError(500, '打不開 Piik App。如果有舊版 Piik 還在背景，請結束它再試一次。');
  openInBrowser(url);
  return '';
}

// Official site mode: Piik App runs for capture, and the site is opened in Chrome for the rest.
async function startSiteCapture() {
  await mkdir(DATA_DIR, { recursive: true });
  const fd = openSync(PIIK_LOG, 'w');
  const child = spawn(PIIK_BIN, ['--site', PIIK_SITE], { stdio: ['ignore', fd, fd] });
  closeSync(fd);
  const current = { child, siteUrl: PIIK_SITE, hostUrl: null };
  room = current;
  child.on('error', (err) => console.error('[now-share] Piik:', err.message));
  child.on('exit', () => {
    if (room !== current) return;
    room = null;
    state.sharing = false;
    endRoom();
    touch();
    saveState();
  });
  // If the App exits straight away, the start failed.
  await sleep(3000);
  if (room !== current || child.exitCode !== null || child.signalCode !== null) {
    if (room === current) room = null;
    throw new HttpError(500, `Piik App 沒有啟動，請查看 ${PIIK_LOG}`);
  }
  openInBrowser(PIIK_SITE);
  return PIIK_SITE;
}

async function startRoom(lanAddress) {
  if ((await piikMajor(PIIK_APP)) >= 3) return openPiikApp();
  if (room?.siteUrl) return room.siteUrl;
  if (room) throw new HttpError(409, 'Piik 正在啟動中，請稍候');
  if (PIIK_MODE === 'site') return startSiteCapture();
  await mkdir(DATA_DIR, { recursive: true });
  const fd = openSync(PIIK_LOG, 'w');
  const args = PIIK_MODE === 'local'
    ? ['--local', '--port', String(PIIK_PORT), '--lan-address', lanAddress]
    : ['--link', '--port', String(PIIK_PORT)];
  const child = spawn(PIIK_BIN, args, {
    stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  const current = { child, siteUrl: null, hostUrl: null };
  room = current;
  // Piik quit on its own (for example, q in its terminal): end sharing too.
  child.on('error', (err) => console.error('[now-share] Piik:', err.message));
  child.on('exit', () => {
    if (room !== current) return;
    room = null;
    state.sharing = false;
    endRoom();
    touch();
    saveState();
  });

  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline && child.exitCode === null) {
    const text = (await readFile(PIIK_LOG, 'utf8').catch(() => '')).replace(STRIP_ANSI, '');
    const site = text.match(/(?:Site address|站点地址|站點地址)\s*\n\s*(https:\/\/\S+)/);
    if (site) {
      current.siteUrl = site[1];
      current.hostUrl = text.match(/http:\/\/127\.0\.0\.1:\d+\/\?piik-client-port=\d+#\S*/)?.[0] ?? null;
      return current.siteUrl;
    }
    await sleep(400);
  }
  stopRoom();
  throw new HttpError(500, `Piik 本地房間沒有啟動，請查看 ${PIIK_LOG}`);
}

function stopRoom() {
  if (!room) return;
  const current = room;
  room = null; // clear first so the exit handler knows this was on purpose
  current.child.kill('SIGINT');
}

// Opens in Chrome by default (NOW_BROWSER overrides it); falls back to the system default browser.
function openInBrowser(url) {
  execFile('/usr/bin/open', ['-a', NOW_BROWSER, url], (err) => {
    if (!err) return;
    console.error(`[now-share] could not open ${NOW_BROWSER}, using the default browser:`, err.message);
    execFile('/usr/bin/open', [url], (fallbackErr) => {
      if (fallbackErr) console.error('[now-share] could not open the browser:', fallbackErr.message);
    });
  });
}

function openHostPage() {
  if (!room?.hostUrl) return;
  openInBrowser(room.hostUrl);
}

// ---------- the Piik room ----------
const keyGate = createKeyGate();
// While sharing, pick up the room link and the 6-digit room code as the host copies them in Piik.
// Only copies made after sharing started, with a Piik page in front, count.
let lastCopy = null; // the clipboard change number
let linkTaken = false; // one link per share: a later copy does not silently replace it
let watching = false;

async function startRoomWatch() {
  lastCopy = await clipboardChange();
  linkTaken = false;
}

// The room is over: forget its code and addresses, however sharing ended.
function endRoom() {
  lastCopy = null;
  linkTaken = false;
  state.roomCode = '';
  if (isPiikAddress(state.inviteUrl)) state.inviteUrl = '';
  if (isPiikAddress(state.watchUrl)) state.watchUrl = '';
  if (state.channelUrl && state.inviteUrl === state.channelUrl) state.inviteUrl = '';
  if (state.channelUrl && state.watchUrl === state.channelUrl) state.watchUrl = '';
}

function isPiikAddress(value) {
  if (isRoomLink(value)) return true;
  try {
    return new URL(value).origin === new URL(PIIK_SITE).origin;
  } catch {
    return false;
  }
}

async function watchRoom() {
  if (watching || !state.sharing || lastCopy === null) return;
  watching = true;
  try {
    const since = lastCopy;
    const copy = await clipboardChange();
    if (copy === null || copy === since || !state.sharing || lastCopy !== since) return;
    lastCopy = copy;
    const text = await readClipboard();
    const code = roomCodeFrom(text);
    const link = !linkTaken && isRoomLink(text);
    if ((!code && !link) || !(await piikIsInFront()) || !state.sharing) return;
    if (link) {
      linkTaken = true;
      state.inviteUrl = text;
      state.watchUrl = text;
    } else {
      state.roomCode = code;
    }
    touch();
    await saveState();
  } finally {
    watching = false;
  }
}

// ---------- routing ----------
async function route(req, res, role) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const p = url.pathname;
  const method = req.method ?? 'GET';

  // Routes the public listener also serves.
  if (method === 'GET' && p === '/') return sendPage(res, 'index.html');
  if (method === 'GET' && p === '/now-view.js') return sendPublicFile(res, 'now-view.js');
  if (method === 'GET' && p === '/now-ui.css') return sendPublicFile(res, 'now-ui.css');
  if (method === 'GET' && p === '/steam.png') return sendPublicFile(res, 'steam.png');
  if (method === 'GET' && p === '/api/state') return json(res, 200, publicState());

  // Someone with the key asks for the room code and the way in.
  if (method === 'POST' && p === '/api/unlock') {
    const body = await readBody(req);
    // Funnel passes the visitor's address; only the local proxy is trusted to say it.
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    const visitor = (local && String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()) || req.socket.remoteAddress;
    const result = keyGate(body.key, state.viewKey, visitor);
    if (result === 'locked') throw new HttpError(429, '試太多次了，請過幾分鐘再試');
    if (result !== 'ok') throw new HttpError(403, '鑰匙不對');
    return json(res, 200, {
      code: state.sharing && state.roomCode ? state.roomCode : null,
      watchUrl: !state.watchPublic && state.sharing && state.watchUrl ? state.watchUrl : null,
    });
  }

  if (method === 'GET' && p === '/avatar/discord') {
    if (!state.signalSettings.discord || !state.discordId || !avatar) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': avatar.type, 'cache-control': 'public, max-age=86400', ...SECURITY_HEADERS });
    return res.end(avatar.body);
  }

  // "看我在幹嘛": jump to Piik's viewing page. Only while sharing and only when the host has set it.
  // The target stays on the server, so the public page never prints it.
  if (method === 'GET' && p === '/watch') {
    if (!state.watchUrl || !state.sharing || !state.watchPublic) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
      return res.end('現在沒有在分享。');
    }
    res.writeHead(302, { location: new URL(state.watchUrl).href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    return res.end();
  }


  if (role !== 'host') return json(res, 404, { error: 'not found' });
  rememberPhone(req);

  if (method === 'GET' && p === '/host') {
    const key = url.searchParams.get('key');
    if (key && keyAllows(key)) {
      res.writeHead(302, {
        location: '/host',
        'set-cookie': `now_host=${encodeURIComponent(key)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`,
        ...SECURITY_HEADERS,
      });
      return res.end();
    }
    if (!isHostRequest(req)) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
      return res.end('請用啟動時印出的主機網址開啟（含金鑰）。');
    }
    return sendPage(res, 'host.html');
  }
  if (method === 'GET' && p === '/host.js') return sendPublicFile(res, 'host.js');

  // A phone trades the 6-digit code for its own key. No other authentication: the code is the proof.
  if (method === 'POST' && p === '/api/pair') {
    const body = await readBody(req);
    const key = pairing.redeem(body.code, body.name);
    if (!key) throw new HttpError(403, '配對碼不對或已過期');
    await saveDevices();
    console.log('[now-share] a phone was paired');
    return json(res, 200, { key });
  }

  if (method === 'POST' && p === '/api/pair/start') {
    requireHost(req);
    pairing.start();
    return json(res, 200, await hostState());
  }

  if (method === 'POST' && p === '/api/devices/remove') {
    requireHost(req);
    const body = await readBody(req);
    pairing.remove(body.id);
    await saveDevices();
    return json(res, 200, await hostState());
  }

  if (method === 'GET' && p === '/api/host') {
    requireHost(req);
    return json(res, 200, await hostState(keyMatches(req.headers['x-host-key']) || keyMatches(cookieValue(req, 'now_host'))));
  }

  if (method === 'POST' && p === '/api/state') {
    requireHost(req);
    const body = await readBody(req);
    if (body.autoDetect !== undefined) {
      if (typeof body.autoDetect !== 'boolean') throw new HttpError(400, '設定格式錯誤');
      state.autoDetect = body.autoDetect;
    }
    if (body.status !== undefined) {
      if (typeof body.status !== 'string') throw new HttpError(400, '狀態格式錯誤');
      state.status = cleanText(body.status);
    }
    if (body.activity !== undefined) {
      if (typeof body.activity !== 'string' || !Object.hasOwn(ACTIVITIES, body.activity)) {
        throw new HttpError(400, '不認識的類型');
      }
      state.activity = body.activity;
    }
    touch();
    await saveState();
    return json(res, 200, publicState());
  }

  if (method === 'POST' && p === '/api/share') {
    requireHost(req);
    const body = await readBody(req);
    if (typeof body.on !== 'boolean') throw new HttpError(400, '缺少 on');
    let typedInvite = '';
    if (typeof body.inviteUrl === 'string' && body.inviteUrl.trim()) {
      typedInvite = body.inviteUrl.trim();
      if (!/^https?:\/\/\S{1,500}$/.test(typedInvite)) throw new HttpError(400, '邀請連結格式不正確');
    }
    if (body.on) {
      if (!existsSync(PIIK_BIN)) throw new HttpError(409, '找不到 Piik App');
      let lanAddress = '';
      if (PIIK_MODE === 'local') {
        const ts = await tailscaleInfo();
        if (!ts?.ip) throw new HttpError(409, '讀不到 Tailscale 位址，請確認 Tailscale 已登入');
        lanAddress = ts.ip;
      }
      // An address left from an earlier room is not reused.
      if (isPiikAddress(typedInvite)) typedInvite = '';
      endRoom();
      await startRoomWatch(); // note what is already there before the new room is opened
      const siteUrl = await startRoom(lanAddress);
      if (state.channelUrl) {
        state.inviteUrl = state.channelUrl;
        state.watchUrl = state.channelUrl;
      }
      // Site mode: the invite is made on the official site, so keep what the host pasted.
      if (PIIK_MODE !== 'site' || typedInvite) state.inviteUrl = typedInvite || siteUrl;
      // In public mode the "看我在幹嘛" jump follows the room's current public address.
      if (PIIK_MODE === 'link') state.watchUrl = siteUrl;
      state.sharing = true;
      openHostPage();
    } else {
      stopRoom();
      state.sharing = false;
      if (typedInvite) state.inviteUrl = typedInvite;
      endRoom();
    }
    touch();
    await saveState();
    return json(res, 200, await hostState());
  }


  // Host sets where "看我在幹嘛" jumps to. Empty clears it. Only http(s) links are accepted.
  if (method === 'POST' && p === '/api/watch-url') {
    requireHost(req);
    const body = await readBody(req);
    if (typeof body.url !== 'string') throw new HttpError(400, '缺少 url');
    const link = body.url.trim();
    if (link && !(/^https?:\/\/\S{1,500}$/.test(link) && URL.canParse(link))) throw new HttpError(400, '網址格式不正確');
    state.watchUrl = link ? new URL(link).href : '';
    touch();
    await saveState();
    return json(res, 200, await hostState());
  }

  // The owner's fixed Piik address. Empty clears it.
  if (method === 'POST' && p === '/api/channel-url') {
    requireHost(req);
    const body = await readBody(req);
    const link = String(body.url ?? '').trim();
    if (link && !(/^https:\/\/\S{1,300}$/.test(link) && URL.canParse(link))) throw new HttpError(400, '請貼 https:// 開頭的網址');
    // Replace copies of the old address already filled in, so it does not stay public.
    const old = state.channelUrl;
    if (old && state.watchUrl === old) state.watchUrl = state.sharing ? link : '';
    if (old && state.inviteUrl === old) state.inviteUrl = state.sharing ? link : '';
    state.channelUrl = link;
    touch();
    await saveState();
    return json(res, 200, await hostState());
  }

  // The room code typed by hand, when copying was not picked up. Empty clears it.
  if (method === 'POST' && p === '/api/room-code') {
    requireHost(req);
    const body = await readBody(req);
    const raw = String(body.code ?? '').trim();
    if (raw && !state.sharing) throw new HttpError(409, '先開始分享，再填房間碼');
    if (raw && !roomCodeFrom(raw)) throw new HttpError(400, '房間碼是 6 位數字');
    state.roomCode = raw ? roomCodeFrom(raw) : '';
    touch();
    await saveState();
    return json(res, 200, await hostState());
  }

  // Whether a key is needed for the room, and a fresh key.
  if (method === 'POST' && p === '/api/view-key') {
    requireHost(req);
    const body = await readBody(req);
    if (body.required !== undefined) {
      if (typeof body.required !== 'boolean') throw new HttpError(400, '設定格式錯誤');
      state.requireKey = body.required;
    }
    if (body.watchPublic !== undefined) {
      if (typeof body.watchPublic !== 'boolean') throw new HttpError(400, '設定格式錯誤');
      state.watchPublic = body.watchPublic;
    }
    if (body.renew === true) state.viewKey = newViewKey();
    touch();
    await saveState();
    return json(res, 200, await hostState());
  }

  // The link the host is watching now. Empty clears it. Only http(s) links are accepted.
  if (method === 'POST' && p === '/api/now-link') {
    requireHost(req);
    const body = await readBody(req);
    if (typeof body.url !== 'string') throw new HttpError(400, '缺少 url');
    const link = body.url.trim();
    if (link && !/^https?:\/\/\S{1,500}$/.test(link)) throw new HttpError(400, '連結格式不正確');
    state.nowLink = link;
    touch();
    await saveState();
    return json(res, 200, await hostState());
  }

  // Upload from the phone or watch. Accepts the health key (or the host key); tailnet only.
  if (method === 'POST' && p === '/api/health') {
    const key = req.headers['x-health-key'];
    const fromDevice = typeof key === 'string' && key.length === config.healthKey.length
      && timingSafeEqual(Buffer.from(key), Buffer.from(config.healthKey));
    if (!fromDevice) requireHost(req);
    const body = await readBody(req);
    // A paired phone also says how its sync went, so problems show up here without looking at the phone.
    const phone = pairing.find(req.headers['x-host-key']);
    if (phone && typeof body.phoneStatus === 'string') {
      phone.health = { text: cleanText(body.phoneStatus), at: Date.now() };
      console.log(`[now-share] phone health: ${phone.health.text}`);
      await saveDevices();
    }
    const { readings, rejected } = parseReadings(body);
    if (!Object.keys(readings).length) {
      if (typeof body.phoneStatus === 'string') return json(res, 200, { accepted: [], rejected });
      throw new HttpError(400, '沒有可以用的健康數值');
    }
    console.log(`[now-share] health upload: ${Object.keys(readings).join(' ')}`);
    health = { ...mergeReadings(health, readings), history: addHistory(health.history, readings) };
    await saveHealth();
    return json(res, 200, { accepted: Object.keys(readings), rejected });
  }

  // Hide or show one health item on the public page.
  if (method === 'POST' && p === '/api/health/hide') {
    requireHost(req);
    const body = await readBody(req);
    if (!Object.hasOwn(HEALTH_FIELDS, body.name) || typeof body.hidden !== 'boolean') throw new HttpError(400, '設定格式錯誤');
    state.healthHidden = state.healthHidden.filter((n) => n !== body.name);
    if (body.hidden) state.healthHidden.push(body.name);
    await saveState();
    return json(res, 200, await hostState());
  }

  // Forget every stored health reading.
  if (method === 'POST' && p === '/api/health/clear') {
    requireHost(req);
    health = {};
    await saveHealth();
    return json(res, 200, await hostState());
  }

  // Which Discord and Steam accounts to show. Empty removes it. `steamLocal` uses this Mac's Steam sign-in.
  if (method === 'POST' && p === '/api/accounts') {
    requireHost(req);
    const body = await readBody(req);
    if (body.discordId !== undefined) {
      const id = String(body.discordId).trim();
      if (id && !isDiscordId(id)) throw new HttpError(400, 'Discord 使用者 ID 是 17 到 20 位數字');
      state.discordId = id;
    }
    if (body.steamLocal === true) {
      const id = await localSteamId();
      if (!id) throw new HttpError(404, '這台 Mac 找不到登入過的 Steam 帳號');
      state.steamProfile = `profiles/${id}`;
    } else if (body.steamProfile !== undefined) {
      const value = String(body.steamProfile).trim();
      const profile = value ? steamProfilePath(value) ?? steamProfilePath(`https://steamcommunity.com/${value}`) : '';
      if (profile === null) throw new HttpError(400, '請貼 SteamID64 或 steamcommunity.com 的個人檔案網址');
      state.steamProfile = profile;
    }
    await saveState();
    await refreshOnline();
    touch();
    return json(res, 200, await hostState());
  }

  // Privacy toggles for the public page. Each value must be a boolean.
  if (method === 'POST' && p === '/api/signals') {
    requireHost(req);
    const body = await readBody(req);
    for (const key of Object.keys(DEFAULT_SIGNAL_SETTINGS)) {
      if (body[key] === undefined) continue;
      if (typeof body[key] !== 'boolean') throw new HttpError(400, '設定格式錯誤');
      state.signalSettings[key] = body[key];
    }
    touch();
    await saveState();
    await refreshOnline();
    return json(res, 200, await hostState());
  }

  // Saves the invite only. It never touches `sharing`, so a stale page cannot flip the share state.
  if (method === 'POST' && p === '/api/invite') {
    requireHost(req);
    const body = await readBody(req);
    if (typeof body.inviteUrl !== 'string') throw new HttpError(400, '缺少 inviteUrl');
    const invite = body.inviteUrl.trim();
    if (invite && !/^https?:\/\/\S{1,500}$/.test(invite)) throw new HttpError(400, '邀請連結格式不正確');
    state.inviteUrl = invite;
    touch();
    await saveState();
    return json(res, 200, await hostState());
  }

  return json(res, 404, { error: 'not found' });
}

function listen(role, port, bind = BIND, guard = null, tls = null) {
  const handle = (req, res) => {
    if (guard && !guard(req)) return json(res, 403, { error: '只接受區域網路連線' });
    route(req, res, role).catch((err) => {
      if (err instanceof HttpError) return json(res, err.status, { error: err.message });
      console.error('[now-share]', err);
      if (!res.headersSent) json(res, 500, { error: '伺服器錯誤' });
    });
  };
  const server = tls ? https.createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, handle) : http.createServer(handle);
  server.on('error', (err) => console.error(`[now-share] cannot listen on ${bind}:${port}:`, err.message));
  server.listen(port, bind, () => console.log(`[now-share] ${role} listening on ${tls ? 'https' : 'http'}://${bind}:${port}`));
  return server;
}

// Sharing starts off after a restart, so the public page never claims a stale live session.
state.sharing = false;
endRoom();
await saveState();

listen('public', PUBLIC_PORT);
listen('host', HOST_PORT);
// For paired phones: private-network callers only, and only by IP address (so no web page can reach it by name).
if (phoneTls) {
  listen('host', DEVICE_PORT, '0.0.0.0', (req) => isPrivateAddress(req.socket.remoteAddress)
    && /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(req.headers.host ?? ''), phoneTls);
}

// Read the Mac's signals now and every 10 seconds. Failed readers just leave their row out.
collectSignals().catch(() => {});
setInterval(() => collectSignals().catch(() => {}), 10_000);
refreshOnline();
setInterval(refreshOnline, 30_000);
collectGames();
setInterval(collectGames, 60_000);
setInterval(() => watchRoom().catch((err) => console.error('[now-share] room lookup', err.message)), 1_000);
collectSystem().catch(() => {});
setInterval(() => collectSystem().catch((err) => console.error('[now-share] system stats', err.message)), 5_000);
console.log(`[now-share] host panel: http://${BIND}:${HOST_PORT}/host?key=${config.hostKey}`);
console.log('[now-share] keep this URL private: it is the only way to control the page.');

// Ending this server also ends the Piik room it started.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    stopRoom();
    process.exit(0);
  });
}
