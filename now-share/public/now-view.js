// Public page: polls the status API and animates changes. No state is kept in the browser.

const POLL_MS = 3000;
const $ = (id) => document.getElementById(id);

let lastStatus = null;
let lastUpdated = 0;
let feedKey = '';

function agoText(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 45) return '剛剛更新';
  if (s < 3600) return `${Math.round(s / 60)} 分鐘前更新`;
  if (s < 86400) return `${Math.round(s / 3600)} 小時前更新`;
  return `${Math.round(s / 86400)} 天前更新`;
}

function setLive(state, text) {
  $('live').dataset.state = state;
  $('liveText').textContent = text;
}

function swapStatus(text, empty) {
  const el = $('status');
  el.classList.toggle('empty', empty);
  if (lastStatus === null) {
    el.textContent = text;
  } else if (lastStatus !== text) {
    el.classList.add('swap-out');
    setTimeout(() => {
      el.textContent = text;
      el.classList.remove('swap-out');
    }, 220);
  }
  lastStatus = text;
}

// One row per visible signal. Text is set with textContent, so page titles cannot inject markup.
const FEED_ROWS = [
  { key: 'game', icon: '🎮', label: (v) => `在玩 ${v}`, tone: 'game' },
  { key: 'app', icon: '🖥', label: (v) => `正在用 ${v}`, tone: 'app' },
  { key: 'tab', icon: '🔗', label: (v) => v.title || v.domain, tone: 'tab' },
  { key: 'link', icon: '▶', label: (v) => v, tone: 'link' },
];

// Shows a link as clickable text, but only for http(s) URLs.
function linkNode(url) {
  let parsed = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  if (!parsed || !/^https?:$/.test(parsed.protocol)) {
    const plain = document.createElement('span');
    plain.textContent = url;
    return plain;
  }
  const a = document.createElement('a');
  a.href = parsed.href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.className = 'feed-link';
  a.textContent = `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  return a;
}

function renderFeed(signals) {
  if (feedKey === JSON.stringify(signals ?? {})) return;
  feedKey = JSON.stringify(signals ?? {});
  const list = $('feed');
  const rows = [];
  for (const row of FEED_ROWS) {
    const value = signals?.[row.key];
    if (!value) continue;
    const li = document.createElement('li');
    li.className = `feed-row tone-${row.tone}`;
    const icon = document.createElement('span');
    icon.className = 'feed-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = row.icon;
    const text = document.createElement('span');
    text.className = 'feed-text';
    if (row.key === 'link') text.append(linkNode(value));
    else if (row.key === 'tab' && value.url) {
      const a = linkNode(value.url);
      a.textContent = row.label(value);
      text.append(a);
    } else text.textContent = row.label(value);
    li.append(icon, text);
    if (row.key === 'tab' && value.domain) {
      const domain = document.createElement('span');
      domain.className = 'feed-domain';
      domain.textContent = value.domain;
      text.append(domain);
    }
    rows.push(li);
  }
  list.replaceChildren(...rows);
  $('feedEmpty').hidden = rows.length > 0;
}

// Small DOM helper: text is always set with textContent.
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function row(icon, tone, title, detail) {
  const li = el('li', `feed-row tone-${tone}`);
  const mark = el('span', 'feed-icon', icon);
  mark.setAttribute('aria-hidden', 'true');
  const text = el('span', 'feed-text', title);
  if (detail) text.append(el('span', 'feed-domain', detail));
  li.append(mark, text);
  return li;
}

// Rebuild a block only when its data changes, so its entry animation does not replay every poll.
const drawn = new Map();
function changed(key, data) {
  const next = JSON.stringify(data);
  if (drawn.get(key) === next) return false;
  drawn.set(key, next);
  return true;
}

const coverUrl = (appid) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${Number(appid)}/header.jpg`;

function cover(img, game) {
  img.hidden = !game.cover && !game.appid;
  if (img.hidden) return;
  img.onerror = () => { img.hidden = true; };
  img.src = game.cover ?? coverUrl(game.appid);
}

const dayText = (iso) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (!Number.isFinite(days)) return '';
  return days <= 0 ? '今天' : days === 1 ? '昨天' : `${days} 天前`;
};
const playText = (seconds) => (!seconds ? '' : seconds < 3600 ? `玩了 ${Math.max(1, Math.round(seconds / 60))} 分鐘` : `玩了 ${(seconds / 3600).toFixed(1)} 小時`);

// What is being played now, from whichever source can see it.
function currentGame(s) {
  if (s.games?.now) return s.games.now;
  if (s.steam?.game) return s.steam.game;
  if (s.signals?.game) return { name: s.signals.game };
  if (s.discord?.game) return { name: s.discord.game.name, detail: s.discord.game.details };
  return null;
}

function renderGames(s) {
  const now = currentGame(s);
  const recent = s.games?.recent ?? [];
  $('gameCard').hidden = !now && !recent.length;
  if (!changed('games', { now, recent })) return;
  $('playing').hidden = !now;
  if (now) {
    $('playingName').textContent = now.name;
    cover($('playingCover'), now);
  }
  $('recentGames').replaceChildren(...recent.map((g) => {
    const li = row('🎮', 'game', g.name, [dayText(g.lastPlayed), playText(g.playSeconds)].filter(Boolean).join('　'));
    if (g.appid) {
      const img = el('img', 'thumb');
      img.alt = '';
      img.onerror = () => img.replaceWith(el('span', 'feed-icon', '🎮'));
      img.src = g.cover ?? coverUrl(g.appid);
      li.firstChild.replaceWith(img);
    }
    return li;
  }));
}

// key, icon, label, unit
const HEALTH_TILES = [
  ['heartRate', '❤️', '心率', 'bpm'],
  ['restingHeartRate', '🫀', '靜止心率', 'bpm'],
  ['hrv', '📈', '心率變異', 'ms'],
  ['spo2', '🫁', '血氧', '%'],
  ['stress', '🧘', '壓力', ''],
  ['respiratoryRate', '💨', '呼吸速率', '次/分'],
  ['bodyTemp', '🌡️', '體溫', '°C'],
  ['skinTempDelta', '🌡️', '皮膚溫差', '°C'],
  ['systolic', '🩺', '收縮壓', 'mmHg'],
  ['diastolic', '🩺', '舒張壓', 'mmHg'],
  ['bloodGlucose', '🩸', '血糖', 'mmol/L'],
  ['vo2max', '🏔️', '最大攝氧量', ''],
  ['steps', '👟', '步數', '步'],
  ['distanceKm', '📍', '距離', '公里'],
  ['calories', '🔥', '活動熱量', '大卡'],
  ['floors', '🪜', '爬樓', '層'],
  ['elevationM', '⛰️', '爬升', '公尺'],
  ['exerciseMinutes', '🏃', '運動', '分鐘'],
  ['speedKmh', '💨', '速度', 'km/h'],
  ['powerW', '⚡', '功率', 'W'],
  ['cadenceSpm', '🦶', '步頻', '步/分'],
  ['wheelchairPushes', '🦽', '輪椅推動', '次'],
  ['sleepMinutes', '🌙', '睡眠', ''],
  ['deepSleepMinutes', '😴', '深睡', ''],
  ['lightSleepMinutes', '💤', '淺睡', ''],
  ['remSleepMinutes', '👁️', '快速動眼', ''],
  ['awakeMinutes', '☀️', '清醒', ''],
  ['hydrationMl', '💧', '飲水', 'ml'],
  ['nutritionKcal', '🍽️', '攝取熱量', '大卡'],
  ['heightCm', '📏', '身高', 'cm'],
  ['watchBattery', '⌚', '手錶電量', '%'],
];

// Goals as set on the owner's band.
const RINGS = [
  { key: 'calories', label: '卡路里', goal: 500, unit: '大卡', color: '#f4682f', icon: 'M0-5C3-1 4 1 4 2.6A4 4 0 0 1 -4 2.6C-4 1-2.5-.5-2-2 -1-1 0-1 0-5Z' },
  { key: 'steps', label: '步數', goal: 6000, unit: '步', color: '#6fcf2f', icon: 'M-5-3 -2-3 0 0 4 1C5 1.4 5 3 4 3H-4C-5 3-5 2-5 1Z' },
  { key: 'exerciseMinutes', label: '活動時長', goal: 30, unit: '分鐘', color: '#35bdf2', icon: 'M0-4.5A4.5 4.5 0 1 0 0 4.5A4.5 4.5 0 1 0 0-4.5ZM-.6-2.8H.6V-.2L2.4 1 1.8 2 -.6.4Z' },
];
const SLEEP_PARTS = [
  ['deepSleepMinutes', '深睡', '#5b4fd9'],
  ['lightSleepMinutes', '淺睡', '#8f7ff0'],
  ['remSleepMinutes', '快速動眼', '#c084fc'],
  ['awakeMinutes', '清醒', '#fbbf24'],
];
const hm = (minutes) => `${Math.floor(minutes / 60)} 小時 ${Math.round(minutes % 60)} 分`;
const stamp = (at) => new Date(at).toLocaleString('zh-Hant', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const svg = (tag, attrs) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
};

// A plain estimate from how long the night was (and how much of it was deep sleep).
function sleepGrade(total, deep) {
  if (total < 360) return ['睡太少', 0.15];
  if (total < 420) return ['偏少', 0.4];
  if (deep && deep / total < 0.13) return ['深睡偏少', 0.55];
  if (total <= 540) return ['睡得不錯', 0.85];
  return ['睡得有點久', 0.65];
}

// A full circle round the centre, starting at twelve o'clock and running clockwise.
function ringPath(r) {
  return { d: `M64 ${64 - r}A${r} ${r} 0 1 1 64 ${64 + r}A${r} ${r} 0 1 1 64 ${64 - r}Z`, start: [64, 64 - r] };
}

// The three activity rings, drawn at any size.
function ringsSvg(health) {
  const root = svg('svg', { viewBox: '0 0 128 128', class: 'rings', role: 'img', 'aria-label': '今天的活動環' });
  RINGS.forEach((ring, i) => {
    const { d, start } = ringPath(52 - i * 13);
    const base = { d, fill: 'none', 'stroke-width': 11 };
    root.append(svg('path', { ...base, stroke: ring.color, opacity: 0.18 }));
    const share = Math.min(1, Math.max(0.001, (health[ring.key]?.value ?? 0) / ring.goal));
    const arc = svg('path', { ...base, stroke: ring.color, 'stroke-linecap': 'round', pathLength: 100, 'stroke-dasharray': '100 200', 'stroke-dashoffset': 100, class: 'ring-arc' });
    root.append(arc);
    requestAnimationFrame(() => requestAnimationFrame(() => arc.setAttribute('stroke-dashoffset', 100 * (1 - share))));
    root.append(svg('path', { d: ring.icon, fill: '#14161a', opacity: 0.8, transform: `translate(${start[0]} ${start[1]}) scale(.85)` }));
  });
  return root;
}

function dotted(tag, className, color, text) {
  const node = el(tag, className, text);
  const dot = el('i');
  dot.style.background = color;
  node.prepend(dot);
  return node;
}

function trio(health) {
  const box = el('div', 'trio');
  for (const ring of RINGS) {
    const item = el('div', 'trio-item');
    const value = health[ring.key]?.value;
    item.append(dotted('span', 'trio-head', ring.color, ring.label), el('strong', '', value === undefined ? '--' : value.toLocaleString('zh-Hant')), el('small', '', `/${ring.goal}${ring.unit}`));
    box.append(item);
  }
  return box;
}

// A stage counts only if it belongs to the same night as the total.
const sleepStages = (health) => SLEEP_PARTS.filter(([key]) => health[key]?.value && health[key].at === health.sleepMinutes?.at);

function stageBar(health) {
  const bar = el('div', 'sleep-bar');
  for (const [key, , color] of sleepStages(health)) {
    const block = el('i');
    block.style.background = color;
    block.style.flexGrow = String(health[key].value);
    bar.append(block);
  }
  return bar;
}

function gradeScale(place) {
  const box = el('div');
  const scale = el('div', 'scale');
  const mark = el('i');
  mark.style.left = `${place * 100}%`;
  scale.append(mark);
  const ends = el('div', 'scale-ends');
  ends.append(el('span', '', '有待提高'), el('span', '', '優'));
  box.append(scale, ends);
  return box;
}

// A midnight-to-midnight strip with today's readings, like the band app.
function strip(points, range, color, className = 'strip') {
  const chart = svg('svg', { viewBox: '0 0 100 30', class: className, preserveAspectRatio: 'none', role: 'img', 'aria-label': '今天的紀錄' });
  for (let x = 2; x < 100; x += 4) chart.append(svg('rect', { x: x - 0.4, y: 0, width: 0.8, height: 30, class: 'strip-line' }));
  const midnight = new Date().setHours(0, 0, 0, 0);
  for (const p of points ?? []) {
    const x = ((p.at - midnight) / 86400000) * 100;
    const y = 28 - ((Math.min(range[1], Math.max(range[0], p.value)) - range[0]) / (range[1] - range[0])) * 26;
    chart.append(svg('rect', { x: x - 0.9, y: y - 1.5, width: 1.8, height: 3, rx: 0.9, fill: color }));
  }
  const wrap = el('div');
  const ends = el('div', 'scale-ends');
  ends.append(el('span', '', '00:00'), el('span', '', '12:00'), el('span', '', '24:00'));
  wrap.append(chart, ends);
  return wrap;
}

const CHARTS = {
  heartRate: { title: '心率', badge: '❤', unit: ' 次/分', range: [40, 180], color: '#ef5350' },
  spo2: { title: '血氧飽和度', badge: 'O₂', unit: '%', range: [85, 100], color: '#ff6b5e' },
};
const isMinutes = (key) => key.endsWith('SleepMinutes') || key === 'sleepMinutes' || key === 'awakeMinutes';
const shown = (key, value) => (isMinutes(key) ? hm(value) : value.toLocaleString('zh-Hant', { maximumFractionDigits: 2 }));

// Each health item is its own card; tapping one opens its details.
let healthNow = {};
let historyNow = {};

function card(kind, className, children) {
  const button = el('button', `h-card ${className}`);
  button.type = 'button';
  button.dataset.kind = kind;
  button.append(...children);
  button.addEventListener('click', () => openDetail(kind));
  return button;
}

function badge(text, className) {
  const node = el('span', `badge ${className}`, text);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function healthCards(health, history) {
  const cards = [];
  if (RINGS.some((r) => health[r.key])) {
    cards.push(card('activity', 'wide', [el('strong', 'h-title', '活動'), ringsSvg(health), trio(health)]));
  }
  if (health.sleepMinutes) {
    const [grade, place] = sleepGrade(health.sleepMinutes.value, sleepStages(health).find(([k]) => k === 'deepSleepMinutes') && health.deepSleepMinutes.value);
    cards.push(card('sleep', '', [badge('🛏', 'badge-sleep'), el('strong', 'h-title', '睡眠'), el('strong', 'h-value', hm(health.sleepMinutes.value)), el('span', 'h-sub', grade), gradeScale(place)]));
  }
  for (const [key, c] of Object.entries(CHARTS)) {
    const reading = health[key];
    if (!reading) continue;
    cards.push(card(key, '', [badge(c.badge, 'badge-red'), el('strong', 'h-title', c.title), el('strong', 'h-value', `${reading.value}${c.unit}`), el('span', 'h-sub', stamp(reading.at)), strip(history?.[key], c.range, c.color)]));
  }
  const elsewhere = new Set([...RINGS.map((r) => r.key), 'sleepMinutes', ...Object.keys(CHARTS), ...(health.sleepMinutes ? SLEEP_PARTS.map(([k]) => k) : [])]);
  for (const [key, icon, label, unit] of HEALTH_TILES) {
    const reading = health[key];
    if (!reading || elsewhere.has(key)) continue;
    cards.push(card(key, 'small', [el('span', 'h-icon', icon), el('strong', 'h-value', `${shown(key, reading.value)}${unit ? ` ${unit}` : ''}`), el('span', 'h-sub', label)]));
  }
  return cards;
}

const rows = (pairs) => {
  const list = el('dl', 'detail-rows');
  for (const [name, value] of pairs) list.append(el('dt', '', name), el('dd', '', value));
  return list;
};

function detailFor(kind) {
  const health = healthNow;
  if (kind === 'activity') {
    const parts = [el('h3', '', '今天的活動'), ringsSvg(health)];
    for (const ring of RINGS) {
      const reading = health[ring.key];
      const percent = Math.round(((reading?.value ?? 0) / ring.goal) * 100);
      const item = el('div', 'goal');
      item.append(dotted('span', 'trio-head', ring.color, ring.label), el('strong', '', `${reading ? reading.value.toLocaleString('zh-Hant') : '--'} / ${ring.goal} ${ring.unit}`), el('span', 'h-sub', reading ? `達成 ${percent}%　${stamp(reading.at)}` : '還沒有資料'));
      const bar = el('div', 'goal-bar');
      const fill = el('i');
      fill.style.background = ring.color;
      fill.style.width = `${Math.min(100, percent)}%`;
      bar.append(fill);
      item.append(bar);
      parts.push(item);
    }
    return parts;
  }
  if (kind === 'sleep' && health.sleepMinutes) {
    const total = health.sleepMinutes.value;
    const stages = sleepStages(health);
    const deep = stages.find(([k]) => k === 'deepSleepMinutes') ? health.deepSleepMinutes.value : undefined;
    const [grade, place] = sleepGrade(total, deep);
    const parts = [el('h3', '', '睡眠'), el('strong', 'detail-big', hm(total)), el('span', 'h-sub', `${grade}　起床約 ${stamp(health.sleepMinutes.at)}`), gradeScale(place)];
    if (stages.length) {
      parts.push(stageBar(health), rows(stages.map(([key, label]) => [label, `${hm(health[key].value)}（${Math.round((health[key].value / total) * 100)}%）`])));
    }
    parts.push(el('p', 'h-sub', '建議 7 到 9 小時。評價依時間長短估算，不是手環給的分數。'));
    return parts;
  }
  const chart = CHARTS[kind];
  if (chart && health[kind]) {
    const reading = health[kind];
    const points = historyNow?.[kind] ?? [];
    const values = points.map((p) => p.value);
    const parts = [el('h3', '', chart.title), el('strong', 'detail-big', `${reading.value}${chart.unit}`), el('span', 'h-sub', `最近一次 ${stamp(reading.at)}`), strip(points, chart.range, chart.color, 'strip big')];
    if (values.length) {
      parts.push(rows([['今天最低', `${Math.min(...values)}${chart.unit}`], ['今天平均', `${Math.round(values.reduce((a, b) => a + b, 0) / values.length)}${chart.unit}`], ['今天最高', `${Math.max(...values)}${chart.unit}`], ['紀錄筆數', String(values.length)]]));
      parts.push(el('h4', '', '最近的紀錄'), rows(points.slice(-8).reverse().map((p) => [stamp(p.at), `${p.value}${chart.unit}`])));
    }
    return parts;
  }
  const tile = HEALTH_TILES.find(([key]) => key === kind);
  if (!tile || !health[kind]) return [el('p', 'h-sub', '這項資料目前沒有公開')];
  const [, icon, label, unit] = tile;
  return [el('h3', '', `${icon} ${label}`), el('strong', 'detail-big', `${shown(kind, health[kind].value)} ${unit}`), el('span', 'h-sub', `量測於 ${stamp(health[kind].at)}`)];
}

let openKind = null;
function openDetail(kind) {
  openKind = kind;
  $('detailBody').replaceChildren(...detailFor(kind));
  if (!$('detail').open) $('detail').showModal();
}
$('detailClose').addEventListener('click', () => $('detail').close());
$('detail').addEventListener('click', (event) => {
  if (event.target === $('detail')) $('detail').close(); // a tap on the backdrop
});
$('detail').addEventListener('close', () => { openKind = null; });

function renderHealth(health, history) {
  healthNow = health ?? {};
  historyNow = history ?? {};
  const all = HEALTH_TILES.filter(([key]) => health?.[key]);
  $('healthCard').hidden = !all.length;
  if (!all.length) {
    if ($('detail').open) $('detail').close();
    return;
  }
  $('healthAge').textContent = agoText(Math.max(...all.map(([key]) => health[key].at)));
  if (!changed('health-cards', [all.map(([key]) => [key, health[key].value, health[key].at]), history])) return;
  $('healthGrid').replaceChildren(...healthCards(healthNow, historyNow));
  if (openKind) $('detailBody').replaceChildren(...detailFor(openKind));
}

const DISCORD_STATUS = { online: '線上', idle: '閒置', dnd: '請勿打擾', offline: '離線' };
const STEAM_STATUS = { online: '線上', 'in-game': '遊戲中', offline: '離線' };

// The Discord picture with its coloured status dot; the emoji stays if the picture cannot load.
function avatarNode(src, status) {
  const box = el('span', 'avatar');
  const img = el('img');
  img.alt = 'Discord 頭貼';
  img.onerror = () => box.replaceWith(el('span', 'feed-icon', '💬'));
  img.src = src;
  box.append(img, el('i', `presence presence-${Object.hasOwn(DISCORD_STATUS, status) ? status : 'offline'}`));
  return box;
}

function renderOnline({ discord, steam }) {
  $('onlineCard').hidden = !discord && !steam;
  if (!changed('online', { discord, steam })) return;
  const rows = [];
  if (discord) {
    const item = row('💬', 'discord', `Discord ${DISCORD_STATUS[discord.status] ?? ''}`, discord.game ? `正在玩 ${discord.game.name}` : '');
    if (discord.avatar) item.firstChild.replaceWith(avatarNode(discord.avatar, discord.status));
    rows.push(item);
    if (discord.music) rows.push(row('🎵', 'music', discord.music.song, discord.music.artist));
  }
  if (steam) {
    const item = row('🎮', 'game', `Steam ${STEAM_STATUS[steam.status] ?? ''}`, steam.game ? `正在玩 ${steam.game.name}` : '');
    const logo = el('img', 'app-icon');
    logo.alt = 'Steam';
    logo.onerror = () => logo.replaceWith(el('span', 'feed-icon', '🎮'));
    logo.src = '/steam.png';
    item.firstChild.replaceWith(logo);
    rows.push(item);
  }
  $('onlineList').replaceChildren(...rows);
}

const gb = (bytes) => (bytes >= 1e12 ? `${(bytes / 1e12).toFixed(2)} TB` : `${Math.round(bytes / 1e9)} GB`);
const gib = (bytes) => `${(bytes / 2 ** 30).toFixed(1)} GB`;

// Meters are created once and then only resized, so the bars glide instead of jumping.
const METERS = [
  ['cpu', 'CPU', (s) => (s.cpu === null ? null : { percent: s.cpu, text: `${s.cpu}%` })],
  ['gpu', 'GPU', (s) => (s.gpu === null ? null : { percent: s.gpu, text: `${s.gpu}%` })],
  ['ram', 'RAM', (s) => (s.ramUsed === null || !s.ramTotal ? null : { percent: (100 * s.ramUsed) / s.ramTotal, text: `${gib(s.ramUsed)} / ${Math.round(s.ramTotal / 2 ** 30)} GB` })],
  ['disk', '儲存空間', (s) => (s.diskUsed === null || !s.diskTotal ? null : { percent: (100 * s.diskUsed) / s.diskTotal, text: `${gb(s.diskUsed)} / ${gb(s.diskTotal)}` })],
];

function meter(id, label) {
  let node = $(`meter-${id}`);
  if (node) return node;
  node = el('div', 'meter');
  node.id = `meter-${id}`;
  const head = el('div', 'meter-head');
  head.append(el('span', '', label), el('span', 'meter-text'));
  const bar = el('div', 'meter-bar');
  bar.append(el('i', `meter-fill fill-${id}`));
  node.append(head, bar);
  $('meters').append(node);
  return node;
}

function renderSystem(system) {
  $('systemCard').hidden = !system;
  if (!system) return;
  const days = Math.floor(system.uptimeSeconds / 86400);
  const hours = Math.floor((system.uptimeSeconds % 86400) / 3600);
  $('systemInfo').textContent = `${system.chip}　已開機 ${days ? `${days} 天 ` : ''}${hours} 小時`;
  $('watts').textContent = system.watts === null ? '—' : `${system.watts} W`;
  $('wh').textContent = system.wh === null ? '—' : system.wh >= 1000 ? `${(system.wh / 1000).toFixed(2)} kWh` : `${system.wh} Wh`;
  for (const [id, label, read] of METERS) {
    const value = read(system);
    const node = meter(id, label);
    node.hidden = !value;
    if (!value) continue;
    node.querySelector('.meter-text').textContent = value.text;
    const fill = node.querySelector('.meter-fill');
    fill.style.width = `${Math.min(100, Math.max(2, value.percent))}%`;
    fill.classList.toggle('hot', value.percent >= 85);
  }
}

// ---------- room code ----------
// The code only arrives after the right key; without it the card shows three bars.
const LOCKED = '--- ---';
const grouped = (code) => (code ? `${code.slice(0, 3)} ${code.slice(3)}` : null);
let viewKey = '';
let unlocked = null; // { code, watchUrl } for the key above

function showRoom(room) {
  const open = room && !room.locked ? { code: room.code, watchUrl: unlocked?.watchUrl ?? null } : unlocked;
  $('roomCode').textContent = grouped(open?.code) ?? LOCKED;
  $('roomCode').classList.toggle('open', Boolean(open?.code));
  const needsKey = (room?.locked && !open?.code) || (room?.watchLocked && !unlocked?.watchUrl);
  $('keyForm').hidden = !needsKey;
  const link = open?.watchUrl && /^https?:/.test(open.watchUrl) ? open.watchUrl : null;
  $('roomWatch').hidden = !link;
  if (link) $('roomWatch').href = link;
}

async function unlock() {
  if (!viewKey) return;
  const res = await fetch('/api/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: viewKey }),
    cache: 'no-store',
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok) {
    unlocked = body.code || body.watchUrl ? body : null;
    $('keyNote').textContent = '';
  } else {
    unlocked = null;
    if (res.status === 403) viewKey = ''; // keep a key that was only rate-limited
    $('keyNote').textContent = body.error ?? '打不開';
  }
}

let roomStamp = 0;
let lastRoom = null;
function renderRoom(room, updatedAt) {
  $('roomCard').hidden = !room;
  lastRoom = room;
  if (!room) {
    unlocked = null;
    roomStamp = 0;
    return;
  }
  // The room or its address changed: ask again with the same key.
  if ((room.locked || room.watchLocked) && viewKey && updatedAt !== roomStamp) {
    roomStamp = updatedAt;
    unlock().then(() => showRoom(lastRoom)).catch(() => {});
  }
  showRoom(room);
}

$('keyForm').addEventListener('submit', (event) => {
  event.preventDefault();
  viewKey = $('viewKey').value.trim();
  unlock().then(() => showRoom(lastRoom)).catch(() => { $('keyNote').textContent = '連不上，請再試一次'; });
});

function render(s) {
  renderRoom(s.room, s.updatedAt);
  renderSystem(s.system);
  renderGames(s);
  renderHealth(s.health, s.healthHistory);
  renderOnline(s);
  // The jump button appears only while Piik is sharing and the host has set a watch address.
  $('watchCta').hidden = !s.watchable;
  renderFeed(s.signals);
  // Header: the automatic presence (game or front app) when there is one, otherwise the manual activity.
  const p = s.presence;
  document.documentElement.style.setProperty('--act', p ? p.color : s.activityColor);
  $('activityLabel').textContent = p ? p.label : s.activityLabel;
  $('sharingNote').hidden = !s.sharing;
  if (s.sharing) setLive('sharing', '分享中');
  else if (p?.kind === 'game' || s.signals?.game) setLive('game', '遊戲中');
  else setLive('idle', '在線');

  const trimmed = (s.status ?? '').trim();
  swapStatus(trimmed || '目前沒有留言', !trimmed);
  lastUpdated = s.updatedAt;
  $('meta').textContent = agoText(lastUpdated);
}

async function refresh() {
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    render(await res.json());
  } catch {
    setLive('offline', '離線');
    $('meta').textContent = '暫時連不上，稍後會自動重試';
  }
}

refresh();
setInterval(refresh, POLL_MS);
setInterval(() => {
  if (lastUpdated) $('meta').textContent = agoText(lastUpdated);
}, 15000);
