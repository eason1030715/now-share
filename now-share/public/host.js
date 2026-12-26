// Host control panel. Every write goes through the host listener, which checks the host key cookie.

const $ = (id) => document.getElementById(id);
const STATUS_MAX = 140;

let host = null;
let saveTimer = 0;
let toastTimer = 0;
let misses = 0;

async function api(path, body, signal) {
  const res = await fetch(path, {
    signal,
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `請求失敗（${res.status}）`);
  return data;
}

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function setSaveText(text) {
  $('saveState').textContent = text;
}

function updateCount() {
  $('count').textContent = `${Array.from($('status').value).length}/${STATUS_MAX}`;
}

function renderActivities() {
  const box = $('activities');
  box.replaceChildren(
    ...Object.entries(host.activities).map(([key, meta]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip-opt';
      b.setAttribute('role', 'radio');
      b.dataset.key = key;
      b.setAttribute('aria-checked', String(key === host.activity));
      b.textContent = meta.label;
      b.addEventListener('click', () => chooseActivity(key));
      return b;
    }),
  );
}

// While auto detection is on, the manual fields are not what the public sees, so they are hidden.
function renderAuto() {
  const on = host.autoDetect === true;
  $('autoDetect').checked = on;
  $('manual').hidden = on;
  $('detected').textContent = on && host.detected ? `目前辨識：${host.detected}` : '依照正在用的 App、網頁和遊戲';
}

const HEALTH_NAMES = {
  heartRate: '心率', restingHeartRate: '靜止心率', hrv: '心率變異', spo2: '血氧', stress: '壓力', respiratoryRate: '呼吸速率',
  bodyTemp: '體溫', skinTempDelta: '皮膚溫差', systolic: '收縮壓', diastolic: '舒張壓', bloodGlucose: '血糖', vo2max: '最大攝氧量',
  steps: '步數', distanceKm: '距離', calories: '活動熱量', floors: '爬樓', elevationM: '爬升',
  exerciseMinutes: '運動分鐘', speedKmh: '速度', powerW: '功率', cadenceSpm: '步頻', wheelchairPushes: '輪椅推動',
  sleepMinutes: '睡眠分鐘', deepSleepMinutes: '深睡分鐘', lightSleepMinutes: '淺睡分鐘', remSleepMinutes: '快速動眼分鐘',
  awakeMinutes: '清醒分鐘', hydrationMl: '飲水 ml', nutritionKcal: '攝取熱量', heightCm: '身高', watchBattery: '手錶電量',
};

// One switch per received item, so single readings can stay private.
let healthListKey = '';
function renderHealthList() {
  const hidden = host.healthHidden ?? [];
  const items = Object.entries(host.healthPreview ?? {});
  const key = JSON.stringify([items.map(([k, v]) => [k, v.value]), hidden]);
  if (key === healthListKey) return;
  healthListKey = key;
  $('healthList').replaceChildren(...items.map(([name, reading]) => {
    const label = document.createElement('label');
    label.className = 'switch-row';
    const text = document.createElement('span');
    text.textContent = `${HEALTH_NAMES[name] ?? name} ${reading.value}`;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !hidden.includes(name);
    box.addEventListener('change', async () => {
      try {
        host = { ...host, ...(await api('/api/health/hide', { name, hidden: !box.checked })) };
      } catch (err) {
        box.checked = !box.checked;
        toast(err.message);
      }
    });
    label.append(text, box);
    return label;
  }));
}

let deviceKey = '';
function renderPairing() {
  const code = host.pairing;
  $('pairBox').hidden = !code;
  $('pairStart').textContent = code ? '換一組配對碼' : '顯示配對碼';
  if (code) {
    $('pairCode').textContent = `${code.code.slice(0, 3)} ${code.code.slice(3)}`;
    $('safetyCode').textContent = host.safetyCode ?? '沒有憑證，手機無法連線';
    $('pairIp').textContent = host.lanAddresses?.join('　或　') || host.tailscale?.ip || '—';
    $('pairLeft').textContent = `${Math.max(0, Math.ceil((code.expires - Date.now()) / 60000))} 分鐘內有效，只能用一次`;
  }
  const devices = host.devices ?? [];
  const age = (at) => {
    const minutes = Math.round((Date.now() - at) / 60000);
    return minutes < 2 ? '剛剛連線' : minutes < 60 ? `${minutes} 分鐘前` : `${Math.round(minutes / 60)} 小時前`;
  };
  const key = JSON.stringify(devices.map((d) => [d.id, age(d.seenAt), d.health?.text]));
  if (key === deviceKey) return;
  deviceKey = key;
  $('deviceList').replaceChildren(...devices.map((d) => {
    const row = document.createElement('div');
    row.className = 'switch-row';
    const label = document.createElement('span');
    label.textContent = `${d.name}・${age(d.seenAt)}`;
    if (d.health) {
      const detail = document.createElement('small');
      detail.textContent = `健康同步：${d.health.text}`;
      label.append(detail);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'ghost';
    remove.textContent = '移除';
    remove.addEventListener('click', async () => {
      try {
        host = { ...host, ...(await api('/api/devices/remove', { id: d.id })) };
        renderPairing();
      } catch (err) {
        toast(err.message);
      }
    });
    row.append(label, remove);
    return row;
  }));
}

function renderRoomCard() {
  if (document.activeElement !== $('hostRoom')) $('hostRoom').value = host.roomCode ?? '';
  $('hostKeyCode').textContent = host.viewKey ?? '—';
  $('requireKey').checked = host.requireKey === true;
  $('watchPublic').checked = host.watchPublic === true;
}

async function changeKey(body) {
  try {
    host = { ...host, ...(await api('/api/view-key', body)) };
    renderRoomCard();
  } catch (err) {
    toast(err.message);
    renderRoomCard();
  }
}
$('hostRoom').addEventListener('change', async () => {
  try {
    host = { ...host, ...(await api('/api/room-code', { code: $('hostRoom').value })) };
    renderRoomCard();
    toast('房間碼已更新');
  } catch (err) {
    toast(err.message);
  }
});
$('requireKey').addEventListener('change', () => changeKey({ required: $('requireKey').checked }));
$('watchPublic').addEventListener('change', () => changeKey({ watchPublic: $('watchPublic').checked }));
$('renewKey').addEventListener('click', () => changeKey({ renew: true }));

function renderAccounts() {
  const errors = host.onlineErrors ?? {};
  if (document.activeElement !== $('discordId')) $('discordId').value = host.discordId ?? '';
  if (document.activeElement !== $('steamProfile')) $('steamProfile').value = host.steamProfile ?? '';
  for (const [id, error] of [['discordNote', errors.discord], ['steamNote', errors.steam]]) {
    const note = $(id);
    note.dataset.help ??= note.textContent;
    note.textContent = error || note.dataset.help;
    note.classList.toggle('error-note', Boolean(error));
  }
  renderPairing();
  const name = host.tailscale?.dnsName;
  $('healthUrl').textContent = name ? `https://${name}:10443/api/health` : '—';
  $('healthKey').textContent = host.healthKey ?? '—';
  // Paired phones sync through the app, so the manual upload address and key are only for the Mac.
  for (const node of document.querySelectorAll('[data-owner-only]')) node.hidden = !host.healthKey;
  $('phoneHealthHint').hidden = Boolean(host.healthKey);
  const count = Object.keys(host.healthPreview ?? {}).length;
  $('healthNow').textContent = count ? `收到 ${count} 項。關掉的項目不會公開。` : '還沒收到任何數值';
  renderHealthList();
}

function renderShare() {
  const on = Boolean(host.sharing);
  const btn = $('shareBtn');
  btn.classList.toggle('live', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? '停止分享' : '開始分享');
  btn.title = on ? '停止分享' : '開始分享';
  $('shareTitle').textContent = on ? '正在分享' : '準備好就分享';
  // The Android app supplies its own wording for phone mode.
  const hint = window.NOW_COPY?.shareHint ?? {
    on: '朋友可以從公開頁按「看我在幹嘛」進入 Piik。再按一次停止。',
    off: '按下後會在 Chrome 打開 Piik。在那裡開始分享、選畫面，再複製房間碼和邀請連結，這裡會自動填好。',
  };
  $('shareHint').textContent = on
    ? (host.piikOwnsSharing ? '再按一次只會讓公開頁不再顯示；畫面分享要在 Piik 裡停止。' : hint.on)
    : hint.off;
}

function renderTailscale() {
  const ts = host.tailscale;
  if (!ts) {
    $('dnsName').textContent = '—';
    $('ipAddr').textContent = '—';
    $('tsNote').textContent = '讀不到 Tailscale 狀態，請確認 Tailscale 已登入。';
    return;
  }
  $('dnsName').textContent = ts.dnsName || '—';
  $('ipAddr').textContent = ts.ip || '—';
  $('tsNote').textContent = ts.online ? 'Tailscale 已連線。' : 'Tailscale 目前離線。';
}

function renderPiik() {
  if (!host.piikAppFound) {
    $('shareHint').textContent = '找不到 Piik App，請確認它已安裝在 /Applications。';
  }
}

function renderSignals() {
  const cfg = host.signalSettings ?? {};
  for (const box of document.querySelectorAll('[data-sig]')) {
    box.checked = Boolean(cfg[box.dataset.sig]);
  }
  if (document.activeElement !== $('nowLink')) $('nowLink').value = host.nowLink ?? '';
  const p = host.signalPreview ?? {};
  const parts = [];
  if (p.app) parts.push(`App：${p.app}`);
  if (p.tab) parts.push(`分頁：${p.tab.title || p.tab.domain || '—'}`);
  if (p.game) parts.push(`遊戲：${p.game}`);
  $('signalPreview').textContent = parts.length ? parts.join('　·　') : '沒有讀到';
}

function applyHost(next) {
  host = { ...host, ...next };
  if (typeof next.inviteUrl === 'string') $('invite').value = next.inviteUrl;
  renderShare();
  renderPiik();
  for (const b of $('activities').children) {
    b.setAttribute('aria-checked', String(b.dataset.key === host.activity));
  }
}

async function load() {
  host = await api('/api/host');
  $('status').value = host.status ?? '';
  $('invite').value = host.inviteUrl ?? '';
  $('watchUrl').value = host.watchUrl ?? '';
  $('channelUrl').value = host.channelUrl ?? '';
  updateCount();
  renderActivities();
  renderShare();
  renderTailscale();
  renderPiik();
  renderSignals();
  renderAuto();
  renderAccounts();
  renderRoomCard();
}

function saveStatusSoon() {
  setSaveText('儲存中…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const next = await api('/api/state', { status: $('status').value });
      host.status = next.status;
      setSaveText('已儲存');
    } catch (err) {
      setSaveText('沒有儲存成功');
      toast(err.message);
    }
    saveTimer = 0;
  }, 500);
}

async function chooseActivity(key) {
  if (key === host.activity) return;
  try {
    const next = await api('/api/state', { activity: key });
    host.activity = next.activity;
    for (const b of $('activities').children) {
      b.setAttribute('aria-checked', String(b.dataset.key === key));
    }
    setSaveText('已儲存');
  } catch (err) {
    toast(err.message);
  }
}

async function toggleShare() {
  const next = !host.sharing;
  const btn = $('shareBtn');
  // Show the change at once, then confirm with the server; roll back if the request fails.
  host.sharing = next;
  renderShare();
  btn.disabled = true;
  if (next) toast('正在啟動 Piik…');
  try {
    const invite = $('invite').value.trim();
    const updated = await api('/api/share', { on: next, inviteUrl: invite });
    applyHost(updated);
    toast(next ? '已開始，請在 Piik 的分享頁面選擇畫面' : host.piikOwnsSharing ? '公開頁已停止顯示。Piik 裡的分享要在 Piik 停止' : '已停止分享');
  } catch (err) {
    host.sharing = !next;
    renderShare();
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function copyField(id) {
  const text = $(id).textContent.trim();
  if (!text || text === '—') return;
  try {
    await navigator.clipboard.writeText(text);
    toast('已複製');
  } catch {
    toast('無法自動複製，請手動選取');
  }
}

async function saveNowLink(url) {
  try {
    const next = await api('/api/now-link', { url });
    host.nowLink = next.nowLink;
    $('nowLink').value = next.nowLink;
    setSaveText(next.nowLink ? '連結已更新' : '已清除連結');
  } catch (err) {
    toast(err.message);
  }
}

for (const box of document.querySelectorAll('[data-sig]')) {
  box.addEventListener('change', async () => {
    try {
      const next = await api('/api/signals', { [box.dataset.sig]: box.checked });
      host.signalSettings = next.signalSettings;
      toast('已更新公開內容');
    } catch (err) {
      box.checked = !box.checked;
      toast(err.message);
    }
  });
}

$('watchUrl').addEventListener('change', async () => {
  try {
    const next = await api('/api/watch-url', { url: $('watchUrl').value.trim() });
    host.watchUrl = next.watchUrl;
    setSaveText(next.watchUrl ? '跳轉網址已儲存' : '已清除跳轉網址');
  } catch (err) {
    toast(err.message);
  }
});

$('nowLink').addEventListener('change', () => saveNowLink($('nowLink').value.trim()));
$('pasteLink').addEventListener('click', async () => {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    $('nowLink').value = text;
    await saveNowLink(text);
  } catch {
    toast('無法讀取剪貼簿，請手動貼上');
  }
});

$('autoDetect').addEventListener('change', async () => {
  try {
    await api('/api/state', { autoDetect: $('autoDetect').checked });
    host = { ...host, ...(await api('/api/host')) };
    renderAuto();
  } catch (err) {
    $('autoDetect').checked = !$('autoDetect').checked;
    toast(err.message);
  }
});

async function saveAccounts(body) {
  try {
    host = { ...host, ...(await api('/api/accounts', body)) };
    renderAccounts();
    toast('已更新帳號');
  } catch (err) {
    toast(err.message);
  }
}
$('discordId').addEventListener('change', () => saveAccounts({ discordId: $('discordId').value }));
$('steamProfile').addEventListener('change', () => saveAccounts({ steamProfile: $('steamProfile').value }));
$('steamLocal').addEventListener('click', () => saveAccounts({ steamLocal: true }));
$('healthClear').addEventListener('click', async () => {
  try {
    host = { ...host, ...(await api('/api/health/clear', {})) };
    renderAccounts();
  } catch (err) {
    toast(err.message);
  }
});

$('pairStart').addEventListener('click', async () => {
  try {
    host = { ...host, ...(await api('/api/pair/start', {})) };
    renderPairing();
  } catch (err) {
    toast(err.message);
  }
});

$('channelUrl').addEventListener('change', async () => {
  try {
    host = { ...host, ...(await api('/api/channel-url', { url: $('channelUrl').value })) };
    toast('固定網址已儲存');
  } catch (err) {
    toast(err.message);
  }
});

$('shareBtn').addEventListener('click', toggleShare);
$('status').addEventListener('input', () => {
  updateCount();
  saveStatusSoon();
});
$('invite').addEventListener('change', async () => {
  try {
    const next = await api('/api/invite', { inviteUrl: $('invite').value.trim() });
    host.inviteUrl = next.inviteUrl;
    setSaveText('邀請連結已儲存');
  } catch (err) {
    toast(err.message);
  }
});
document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyField(b.dataset.copy)));

// Keep the panel in step with the server, so a change made elsewhere (another tab, or the
// Piik room stopping on its own) shows here without a reload. Skips while a toggle is in flight.
async function sync() {
  if ($('shareBtn').disabled) return;
  try {
    const next = await api('/api/host', undefined, AbortSignal.timeout?.(8000));
    misses = 0;
    host = { ...host, ...next };
    renderShare();
    renderPiik();
    // Reflect changes made on another device, without overwriting what is being typed here.
    if (!saveTimer && document.activeElement !== $('status')) {
      $('status').value = next.status ?? '';
      updateCount();
    }
    for (const b of $('activities').children) b.setAttribute('aria-checked', String(b.dataset.key === host.activity));
    renderSignals();
    renderAuto();
    renderAccounts();
    renderRoomCard();
    if (document.activeElement !== $('invite')) $('invite').value = next.inviteUrl ?? '';
    if (document.activeElement !== $('watchUrl')) $('watchUrl').value = next.watchUrl ?? '';
    renderTailscale();
  } catch (err) {
    // The next tick retries; after a few in a row, say so instead of showing old numbers silently.
    misses += 1;
    if (misses >= 3) toast(`連不到 Mac：${err.name === 'TimeoutError' ? '沒有回應' : err.message}`);
  }
}

// Pages reached by IP over plain HTTP have no clipboard access: use the system's long-press copy and paste.
if (!window.isSecureContext) {
  for (const button of document.querySelectorAll('#pasteLink, [data-copy]')) button.hidden = true;
}

load()
  .then(() => setInterval(sync, 2000))
  .catch((err) => toast(err.message));
