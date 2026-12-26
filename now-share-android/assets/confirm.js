// The owner compares this code with the Mac's before the pairing code is sent.
document.getElementById('safety').textContent = NowBridge.getSafetyCode();
document.getElementById('same').addEventListener('click', () => NowBridge.confirmPair());
