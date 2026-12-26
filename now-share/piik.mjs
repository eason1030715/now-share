// Piik 3 and newer: it has no window of its own, only a launcher page on a local port, and its
// invitation links and 6-digit room codes are taken from what the owner copies.

import { execFile } from 'node:child_process';
import path from 'node:path';

const PORTS = Array.from({ length: 10 }, (_, i) => 39721 + i);
const ID = '[A-Za-z0-9_-]{21}[AQgw]';
const ROOM_LINK = new RegExp(`^https?://[^#\\s]+#r=${ID}(?:&i=${ID})?$`);
export const ROOM_CODE = /^(\d{3})[ -]?(\d{3})$/;

export const isRoomLink = (text) => String(text).length <= 500 && ROOM_LINK.test(String(text));
export const roomCodeFrom = (text) => String(text).trim().match(ROOM_CODE)?.slice(1).join('') ?? null;

const run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 4000 }, (err, out) => resolve(err ? null : String(out).trim()));
});

export function piikMajor(app) {
  return run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(app, 'Contents/Info.plist')])
    .then((out) => Number.parseInt(out ?? '', 10) || 0);
}

// The port of a running Piik App whose launcher page actually works. A stale copy left over from
// before an update answers with 404 and is skipped.
export async function findLauncher() {
  for (const port of PORTS) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/app`, { signal: AbortSignal.timeout(800) });
      if (res.ok) return port;
    } catch {
      // nothing on this port
    }
  }
  return null;
}

// Starts Piik if needed (without letting it pick the browser) and returns its launcher address.
export async function launcherUrl(app, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  let port = await findLauncher();
  if (!port) {
    await run('/usr/bin/open', ['-a', app, '--env', 'PIIK_APP_NO_BROWSER=1']);
    for (let i = 0; i < 20 && !port; i += 1) {
      await sleep(500);
      port = await findLauncher();
    }
  }
  return port ? `http://127.0.0.1:${port}/app` : null;
}

// Goes up on every copy, so copying the same text again is seen as new.
export async function clipboardChange() {
  const out = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount']);
  return out === null || out === '' ? null : Number(out);
}

// A copied link or 6-digit number is only taken as a room code while a Piik page is what is in front, so a
// verification code copied from somewhere else is never picked up.
export async function piikIsInFront() {
  const out = await run('/usr/bin/osascript', ['-e', `tell application "System Events" to set frontName to name of first application process whose frontmost is true
if frontName is not "Google Chrome" then return ""
tell application "Google Chrome"
  if mode of front window is "incognito" then return ""
  return (title of active tab of front window) & linefeed & (URL of active tab of front window)
end tell`]);
  return /piik|127\.0\.0\.1:397\d\d/i.test(out ?? '');
}
