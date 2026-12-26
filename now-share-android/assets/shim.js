// Injected into pages bundled in the app (never into the Mac's pages). It sends /api calls to the
// app's local store, reads the clipboard natively, and switches the panel to its phone wording.
(() => {
  document.documentElement.dataset.platform = 'phone';
  window.NOW_COPY = {
    shareHint: {
      on: '已標記為分享中。再按一次停止。',
      off: '按下後會在手機瀏覽器打開 demo.piik.tv。在那裡開始分享，再把邀請連結貼到下面。',
    },
  };
  // WebView does not let pages read the clipboard themselves.
  if (navigator.clipboard) navigator.clipboard.readText = async () => NowBridge.readClipboard();

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
    const method = (init.method || 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? init.body : '';
    const reply = JSON.parse(NowBridge.request(method, url.pathname + url.search, body));
    return new Response(reply.body, { status: reply.status, headers: { 'content-type': 'application/json' } });
  };
})();
