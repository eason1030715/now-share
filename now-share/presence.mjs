// Online presence from Discord (through Lanyard) and from a public Steam profile.
// Both are opt-in: nothing is requested until the host enters an account.
// The Steam profile also covers games played elsewhere, e.g. in the SteamOS VM or on a Windows PC.

import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const TIMEOUT_MS = 6000;
const STEAM_USERS = path.join(os.homedir(), 'Library/Application Support/Steam/config/loginusers.vdf');

export const isDiscordId = (v) => /^\d{17,20}$/.test(v);

// Accepts a SteamID64, or a steamcommunity.com profile address. Returns the profile path or null.
export function steamProfilePath(input) {
  const v = input.trim().replace(/\/+$/, '');
  if (/^7656\d{13}$/.test(v)) return `profiles/${v}`;
  const m = v.match(/^https:\/\/steamcommunity\.com\/(profiles\/7656\d{13}|id\/[A-Za-z0-9_-]{2,64})$/);
  return m ? m[1] : null;
}

// The account most recently signed in to the Steam client on this Mac.
export async function localSteamId() {
  try {
    const text = await readFile(STEAM_USERS, 'utf8');
    const users = [...text.matchAll(/"(7656\d{13})"\s*\{([^}]*)\}/g)];
    const recent = users.find((u) => /"MostRecent"\s+"1"/i.test(u[2])) ?? users[0];
    return recent ? recent[1] : null;
  } catch {
    return null;
  }
}

async function get(url) {
  return fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'follow', headers: { 'user-agent': 'now-share' } });
}

// Discord's picture for a user, or its default one. Both ids are checked before building the address.
export function discordAvatarUrl(user) {
  if (!user || !isDiscordId(String(user.id ?? ''))) return null;
  if (/^(a_)?[0-9a-f]{32}$/.test(user.avatar ?? '')) {
    return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${user.avatar.startsWith('a_') ? 'gif' : 'png'}?size=128`;
  }
  return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
}

export function parseLanyard(json) {
  const d = json?.data;
  if (!json?.success || !d) return null;
  const game = (d.activities ?? []).find((a) => a.type === 0);
  return {
    avatarUrl: discordAvatarUrl(d.discord_user),
    status: ['online', 'idle', 'dnd', 'offline'].includes(d.discord_status) ? d.discord_status : 'offline',
    game: game ? { name: String(game.name ?? ''), details: String(game.details ?? '') } : null,
    music: d.listening_to_spotify && d.spotify ? { song: String(d.spotify.song ?? ''), artist: String(d.spotify.artist ?? '') } : null,
  };
}

export async function readDiscord(id) {
  const res = await get(`https://api.lanyard.rest/v1/users/${id}`);
  if (res.status === 404) return { error: 'Lanyard 找不到這個帳號，要先加入 Lanyard 的 Discord 伺服器' };
  if (!res.ok) return { error: `Lanyard 回應 ${res.status}` };
  return parseLanyard(await res.json()) ?? { error: 'Lanyard 回應格式不對' };
}

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))</${name}>`));
  return m ? (m[1] ?? m[2] ?? '').trim() : '';
};

export function parseSteamXml(xml) {
  if (!xml.includes('<profile>')) return { error: '找不到這個 Steam 個人檔案' };
  if (tag(xml, 'privacyState') !== 'public') return { error: 'Steam 個人檔案不是公開的' };
  const state = tag(xml, 'onlineState');
  const block = xml.match(/<inGameInfo>([\s\S]*?)<\/inGameInfo>/)?.[1] ?? '';
  const appid = Number(tag(block, 'gameLink').match(/\/app\/(\d+)/)?.[1] ?? 0);
  const name = tag(block, 'gameName');
  return {
    status: state === 'in-game' ? 'in-game' : state === 'online' ? 'online' : 'offline',
    game: state === 'in-game' && name ? { name, appid: appid || null } : null,
  };
}

export async function readSteamProfile(profilePath) {
  const res = await get(`https://steamcommunity.com/${profilePath}/?xml=1`);
  if (!res.ok) return { error: `Steam 回應 ${res.status}` };
  return parseSteamXml(await res.text());
}
