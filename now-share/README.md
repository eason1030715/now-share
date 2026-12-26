# 我在幹嘛 · now-share

A flat, animated "what I'm doing" page for this Mac, with a one-button share
toggle that opens Piik App. It follows Piik's palette and motion. The app has
no dependencies; it only needs Node 20+.

## Run

```bash
cd now-share
npm start
```

To open the control panel in Chrome (the key is filled in for you):

```bash
npm run open
```

Set `NOW_BROWSER` to use another browser, for example `NOW_BROWSER=Safari npm run open`.

On start, the terminal prints a host URL with a key in it. Open that URL once
on this Mac. The key is saved as a cookie, and the URL is then stripped back to
`/host`. Keep the key private: anyone with it can change the page and start
sharing.

| Listener | Default | Serves | Expose with |
| --- | --- | --- | --- |
| public | `127.0.0.1:7788` | the public page and its assets, `GET /api/state`, `POST /api/unlock` (viewing key), `GET /avatar/discord`, `GET /watch` (redirects to the Piik room while sharing) | Tailscale **Funnel** |
| host | `127.0.0.1:7789` | everything, including `/host` and write APIs | Tailscale **Serve** (tailnet only) |
| phones | `0.0.0.0:7790` (TLS) | same as host; only private-network or tailnet callers using an IP address | do not expose |

See the [top-level README](../README.md) for the privacy defaults.

## Tailscale

```bash
# Public page, reachable by anyone on the internet (allowed ports: 443, 8443, 10000)
/Applications/Tailscale.app/Contents/MacOS/Tailscale funnel --bg --https=443 http://127.0.0.1:7788

# Host panel, tailnet only, for your phone
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=10443 http://127.0.0.1:7789
```

The public page is then at `https://<your-mac>.<your-tailnet>.ts.net/` and the
host panel at `https://<your-mac>.<your-tailnet>.ts.net:10443/host`. On another
device, take the key from the printed URL and open
`https://<your-mac>.<your-tailnet>.ts.net:10443/host?key=<key>` once.
Check with `tailscale serve status`.

## Settings (environment variables)

| Variable | Default |
| --- | --- |
| `NOW_PUBLIC_PORT` | `7788` |
| `NOW_HOST_PORT` | `7789` |
| `NOW_BIND` | `127.0.0.1` |
| `PIIK_APP` | `/Applications/Piik App.app` |
| `PIIK_BIN` | `<PIIK_APP>/Contents/MacOS/piik-app` |
| `PIIK_PORT` | `8787` (only used when `PIIK_MODE` is `local` or `link`) |
| `PIIK_MODE` | `site` (or `local`, `link`) |
| `PIIK_SITE` | `https://demo.piik.tv` |
| `NOW_DEVICE_PORT` | `7790` (the Android app is hard-coded to 7790) |
| `TAILSCALE_BIN` | `/Applications/Tailscale.app/Contents/MacOS/Tailscale` |

## Files

- `server.mjs`: the three listeners, the host key, and state storage.
- `public/`: the public page and the host panel, with the same stylesheet.
- Data (keys, state, logs) lives in `~/Library/Application Support/now-share/data`; set `NOW_DATA_DIR` to change it.

## 自動辨識

控制台的「自動辨識」打開後，公開頁的狀態文字和類型會依前景 App、瀏覽器分頁、正在玩的遊戲和閒置時間（10 分鐘算暫時離開）決定，手動輸入框會收起來。規則在 `detect.mjs`，只使用隱私開關允許的資料。

## 遊戲

- FX Steam Launcher：從 `~/Library/Logs/es.fxgam.steamac/steamac-vm.log` 的 `game stats: N started / ended` 讀正在玩的遊戲。
- Mac 原生 Steam：從執行中程式的 `steamapps/common/` 路徑讀。Bongo Cat 這類常駐程式不算正在玩。
- 最近玩過：FX 的 `game-stats.json` 和 Steam 的 appmanifest。
- 封面圖向 Steam 商店查詢，只送遊戲編號。

## Discord 和 Steam 線上狀態

在控制台填帳號才會查詢。Discord 透過 Lanyard（要先加入 discord.gg/lanyard）；Steam 讀公開個人檔案。

## 手錶健康數據

預設不公開。手機或手錶用 HTTP POST 上傳到 `https://<Tailscale 名稱>:10443/api/health`，標頭 `x-health-key`（控制台可複製），內容是 JSON，例如：

```json
{"heartRate": 72, "steps": 5230, "sleepMinutes": 412, "spo2": 98, "watchBattery": 64}
```

常用欄位：`heartRate`、`restingHeartRate`、`steps`、`distanceKm`、`calories`、`sleepMinutes`、`spo2`、`stress`、`watchBattery`；完整清單（含血壓、血糖、體溫、身高等）見 `health.mjs` 的 `FIELDS`。一般數值超過 24 小時不再顯示；步數、熱量這類每日累計過了午夜就不顯示；身高和最大攝氧量保留 365 天。這把金鑰只能上傳健康數值，不能控制分享。

## 小米手環和手錶

- **即時心率**：Mac App 選單「手環 → 讀取手環心率廣播」。手環上要開啟「心率廣播」，而且要在 Mac 附近。支援廣播的包括 Smart Band 9（中國版新韌體）、10、11、多款 Watch；Smart Band 8 和部分 Redmi 手錶不支援。
- **其他健康資料**：手機裝 Android App，先「連接 Mac」，再按「授權並開始同步」。手環要配對**國際版 Mi Fitness**（中國版「小米运动健康」不寫入 Health Connect）。
- Mi Fitness 宣告會寫入的只有步數、心率、睡眠、血氧、活動熱量、距離、速度、爬升和運動。其他項目要有別的 App 寫進 Health Connect 才會出現。壓力值 Health Connect 沒有這個類型。
- 不讀取：體重和體脂等、生理期和性行為、病歷、運動路線。

## 資料位置和配對

- 金鑰、狀態和記錄放在 `~/Library/Application Support/now-share/data`。Mac App 執行的程式是 `build.sh` 安裝到 `~/Library/Application Support/now-share/app` 的副本，改過程式後要重新執行 `../now-share-app/build.sh`。
- 手機用 `7790` 埠以 TLS 配對和連線（只接受區域網路和 tailnet 來的、用 IP 呼叫的請求）。憑證在資料夾的 `phone-cert.pem`，手機配對時記住它；刪掉重產生後手機要重新配對。
- 「這台 Mac」的數字來自 Stats App 的本機資料庫，Stats 沒開就不顯示。
