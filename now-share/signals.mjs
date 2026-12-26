// Live signals read from this Mac. Each reader returns null when the signal is unavailable,
// so the page simply leaves that row out. Nothing here is sent anywhere by itself: server.mjs
// decides what the public page may show, using the host's privacy toggles.

import { execFile } from 'node:child_process';
import { collectNowPlaying } from './games.mjs';

// Only Chrome: it says whether a window is incognito, so private pages are never read.
// Safari has no way to tell from a script, so its tabs are left out altogether.
const BROWSER_SCRIPTS = {
  'Google Chrome': `tell application "Google Chrome"
    if mode of front window is "incognito" then return ""
    return (title of active tab of front window) & linefeed & (URL of active tab of front window)
  end tell`,
};

function run(cmd, args, timeout = 4000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : String(stdout).trim());
    });
  });
}

// Front app: the name people know it by (e.g. "哔哩哔哩") and its bundle id. Needs macOS Automation permission.
export async function readFrontApp() {
  const out = await run('/usr/bin/osascript', [
    '-e',
    'tell application "System Events" to tell (first application process whose frontmost is true) to return (displayed name) & linefeed & (bundle identifier)',
  ]);
  if (!out) return null;
  const [name, bundleId] = out.split('\n');
  return name ? { name, bundleId: bundleId ?? '' } : null;
}

// Seconds since the last keyboard or mouse input.
async function readIdleSeconds() {
  const out = await run('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4']);
  const match = out?.match(/"HIDIdleTime" = (\d+)/);
  return match ? Number(match[1]) / 1e9 : 0;
}

// Active tab of Chrome or Safari, only when that browser is the front app (never launches a browser).
async function readBrowserTab(app) {
  const script = BROWSER_SCRIPTS[app];
  if (!script) return null;
  const out = await run('/usr/bin/osascript', ['-e', script]);
  if (!out) return null;
  const [title, url] = out.split('\n');
  let domain = '';
  try {
    domain = new URL(url).hostname;
  } catch {
    domain = '';
  }
  return { title: (title ?? '').trim(), domain, url: (url ?? '').trim() };
}

const latest = { app: null, bundleId: null, tab: null, game: null, idleSeconds: 0, at: 0 };
// This panel itself is not an activity; keep showing what was in front before it.
const OWN_APP = 'com.eason.nowshare.mac';

export function latestSignals() {
  return latest;
}

export async function collectSignals() {
  const [front, game, idleSeconds] = await Promise.all([readFrontApp(), collectNowPlaying(), readIdleSeconds()]);
  if (front?.bundleId !== OWN_APP) {
    const app = front?.name ?? null;
    const isBrowser = app !== null && Object.hasOwn(BROWSER_SCRIPTS, app);
    latest.tab = isBrowser ? await readBrowserTab(app) : null;
    latest.app = app;
    latest.bundleId = front?.bundleId ?? null;
  }
  latest.game = game?.name ?? null;
  latest.idleSeconds = idleSeconds;
  latest.at = Date.now();
}
