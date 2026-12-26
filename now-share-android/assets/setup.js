// First screen of the Android app: pair with the Mac by IP and a 6-digit code, or run on the phone alone.
const $ = (id) => document.getElementById(id);

const saved = JSON.parse(NowBridge.getSetup());
$('ip').value = saved.typed || saved.ip;
$('pairedCard').hidden = !saved.paired;
if (saved.paired) $('pairedAt').textContent = `Mac：${saved.ip}`;

function showError(message) {
  $('error').textContent = message;
  $('error').hidden = !message;
}
showError(saved.error);

// Only addresses on a home network or the tailnet: the link is not encrypted outside of those.
function isPrivate(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

$('pairForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const ip = $('ip').value.trim();
  const code = $('code').value.replace(/\s/g, '');
  if (!isPrivate(ip)) showError('請輸入 Mac 在區域網路的 IP，像 192.168.1.10。');
  else if (!/^\d{6}$/.test(code)) showError('配對碼是 6 位數字。');
  else NowBridge.pair(ip, code);
});
$('reconnectBtn').addEventListener('click', () => NowBridge.reconnect());
$('phoneBtn').addEventListener('click', () => NowBridge.usePhone());

// Health sync (Android 14 and newer). The status changes in the background, so it is polled.
let healthOn = false;
function showHealth() {
  const health = JSON.parse(NowBridge.getHealth());
  $('healthCard').hidden = !health.supported;
  healthOn = health.on;
  $('healthBtn').textContent = health.on ? '停止同步' : '授權並開始同步';
  $('healthStatus').textContent = health.status;
  $('healthGranted').textContent = `目前授權 ${health.granted} 項`;
}
$('healthSettings').addEventListener('click', () => NowBridge.openHealthSettings());
$('healthBtn').addEventListener('click', () => (healthOn ? NowBridge.stopHealth() : NowBridge.startHealth()));
showHealth();
setInterval(showHealth, 2000);
