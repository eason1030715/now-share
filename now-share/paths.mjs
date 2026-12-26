// Where keys, state and logs live: outside ~/Documents, so the Mac app never needs access to it.
import os from 'node:os';
import path from 'node:path';

export const DATA_DIR = process.env.NOW_DATA_DIR ?? path.join(os.homedir(), 'Library/Application Support/now-share/data');
