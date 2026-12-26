// Turns the live signals into "what I'm doing": an activity key and one sentence.
// It only receives signals the host's privacy toggles allow, so it cannot reveal more than the feed does.

export const AWAY_AFTER_SECONDS = 10 * 60;
const MAX_TITLE = 60;

// Matched against "<bundle id> <app name>". First match wins.
const APP_RULES = [
  { activity: 'away', match: /loginwindow|ScreenSaver/i, text: () => '暫時離開' },
  { activity: 'coding', match: /VSCode|Visual Studio|\bCode\b|Xcode|Terminal|終端機|iterm|Unity|Cursor|AIoT|Claude|Codex|ChatGPT/i, text: (a) => `在用 ${a} 寫東西` },
  { activity: 'watching', match: /bilibili|哔哩|嗶哩|Kazumi|com\.apple\.TV\b|QuickTime|IINA|VLC|Netflix/i, text: (a) => `在用 ${a} 看影片` },
  { activity: 'music', match: /com\.apple\.Music|音樂|音乐|Spotify|SlowRadio|Podcast/i, text: (a) => `在用 ${a} 聽音樂` },
  { activity: 'meeting', match: /FaceTime|zoom|Teams|Webex/i, text: (a) => `在用 ${a} 通話` },
  { activity: 'chatting', match: /\bLINE\b|jp\.naver\.line|MobileSMS|訊息|Discord|Telegram|WeChat|微信|QQ/i, text: (a) => `在 ${a} 聊天` },
  { activity: 'drawing', match: /Photoshop|Figma|Procreate|Krita|無邊記|freeform|BambuStudio/i, text: (a) => `在用 ${a} 做設計` },
  { activity: 'gaming', match: /\bNTE\b|minecraft|PlayCover/i, text: (a) => `在玩 ${a}` },
  { activity: 'gaming', match: /steam/i, text: (a) => `在用 ${a}` },
];

const SITE_RULES = [
  { activity: 'music', match: /^music\.youtube\.com$|spotify\.com$/, verb: '在聽' },
  { activity: 'watching', match: /(youtube|bilibili|twitch|netflix|iyf|gimy)\./, verb: '在看' },
  { activity: 'coding', match: /github\.com$|stackoverflow\.com$|developer\./, verb: '在查' },
  { activity: 'meeting', match: /meet\.google\.com$|zoom\.us$/, verb: '在開會' },
  { activity: 'drawing', match: /figma\.com$|canva\.com$/, verb: '在設計' },
];

// Activities where no keyboard or mouse input is normal, so idleness does not mean "away".
const PASSIVE = new Set(['watching', 'music', 'meeting']);

function short(text) {
  const chars = Array.from(text);
  return chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE).join('')}…` : text;
}

function fromApp({ app, bundleId, tab }) {
  if (tab) {
    const site = SITE_RULES.find((r) => r.match.test(tab.domain ?? ''));
    const title = short(tab.title || tab.domain || '');
    if (site) return { activity: site.activity, text: title ? `${site.verb} ${title}` : `${site.verb}網頁` };
    return { activity: 'browsing', text: title ? `在看 ${title}` : '在上網' };
  }
  if (!app) return null;
  if (/Safari|Chrome|Firefox|Edge|Arc\b/i.test(`${bundleId ?? ''} ${app}`)) return { activity: 'browsing', text: '在上網' };
  const rule = APP_RULES.find((r) => r.match.test(`${bundleId ?? ''} ${app}`));
  return rule ? { activity: rule.activity, text: rule.text(app) } : { activity: 'working', text: `正在用 ${app}` };
}

// Returns { activity, text }, or null when there is nothing to go on (the manual status is then shown).
export function detect({ app, bundleId, tab, game, idleSeconds }) {
  if (game) return { activity: 'gaming', text: `在玩 ${game}` };
  const found = fromApp({ app, bundleId, tab });
  if (idleSeconds >= AWAY_AFTER_SECONDS && !PASSIVE.has(found?.activity)) return { activity: 'away', text: '暫時離開' };
  return found;
}
