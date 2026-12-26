// Opens the host control panel in Chrome, with the host key already in the URL.
// Run it with: npm run open

import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { DATA_DIR } from './paths.mjs';

const BROWSER = process.env.NOW_BROWSER ?? 'Google Chrome';
const HOST_PORT = process.env.NOW_HOST_PORT ?? '7789';

const config = JSON.parse(readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8'));
const url = `http://127.0.0.1:${HOST_PORT}/host?key=${encodeURIComponent(config.hostKey)}`;

execFile('/usr/bin/open', ['-a', BROWSER, url], (err) => {
  if (!err) {
    console.log(`已用 ${BROWSER} 打開控制台。`);
    return;
  }
  console.error(`打不開 ${BROWSER}，改用預設瀏覽器。`);
  execFile('/usr/bin/open', [url], (fallbackErr) => {
    if (fallbackErr) console.error('打不開瀏覽器：', fallbackErr.message);
  });
});
