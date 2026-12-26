# 我在幹嘛 · now-share

用自己的 Mac 架一個公開的「我現在在幹嘛」頁面，手機可以當控制台，也能把手環的健康數據放上去。

A self-hosted "what I'm doing right now" page: a zero-dependency Node server on your Mac, published through Tailscale, with a Mac app and an Android app. UI text is in Traditional Chinese.

[![介紹影片](docs/intro.gif)](docs/intro.mp4)

▶ [看完整介紹影片（MP4，無聲、有字幕）](docs/intro.mp4)　影片裡的數值全部是示範資料。

> **Piik 不是我的作品。** 螢幕分享用的 [Piik](https://github.com/TNTcraftHIM/Piik) 是 TNTcraft 和 Piik 貢獻者的專案（MIT 授權），本專案只是打開它，沒有包含它的 App。介面的配色和動態風格也沿用自 Piik，見 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 功能

- **自動辨識現在在做什麼**：依前景 App、Google Chrome 分頁（無痕視窗除外；Safari 和其他瀏覽器讀不到分頁）、正在玩的遊戲和閒置時間。
- **遊戲**：Steam 和 FX Steam Launcher 正在玩、最近玩過。
- **線上狀態**：Discord（透過 Lanyard）和 Steam 公開個人檔案。
- **健康卡片**：活動環、睡眠、心率、血氧，點卡片看詳細。
- **這台 Mac**：CPU、GPU、記憶體、儲存、電力（讀 [Stats](https://github.com/exelban/stats) App 的資料）。
- **一鍵分享螢幕**：按一下打開 [Piik App](https://piik.tv)。頁面上的房間代碼預設要有觀看鑰匙才看得到，但「看我在幹嘛」按鈕**預設所有人都能按**（見「公開之前請先看」）。
- **手機控制台**：用 IP 加六碼配對，連線用 TLS 加密。

## 需要什麼

| 項目 | 用途 | 必要 |
| --- | --- | --- |
| macOS 13 以上、Node.js 20 以上 | 伺服器 | 是 |
| [Tailscale](https://tailscale.com)（開啟 Funnel） | 讓外面的人看得到 | 要公開才需要 |
| Xcode Command Line Tools | 建置 Mac App | 否 |
| Android SDK（platform 36、build-tools 36.0.0）、JDK、python3 | 建置 Android App | 否 |
| Google Chrome | 讀分頁標題、自動抓房間碼和邀請連結 | 否 |
| Piik App | 螢幕分享 | 否 |
| Stats App | 系統資訊 | 否 |

## 開始使用

### 1. 啟動伺服器

```bash
git clone https://github.com/eason1030715/now-share.git
cd now-share/now-share
npm start
```

另開一個終端機，打開控制台（金鑰會自動帶入）：

```bash
cd now-share/now-share   # 換成你 clone 的位置
npm run open
```

公開頁在本機是 `http://127.0.0.1:7788/`。

### 2. 公開到網路上

```bash
/Applications/Tailscale.app/Contents/MacOS/Tailscale funnel --bg --https=443 http://127.0.0.1:7788
```

網址是 `https://<電腦名>.<你的 tailnet>.ts.net/`。**Funnel 開了之後，任何人都能看。** 443 已經被別的服務用掉的話，改用 `--https=10000`。

手機要在外面開控制台，另外開一個只有你的 tailnet 能連的入口：

```bash
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=10443 http://127.0.0.1:7789
```

控制台 `/host` 絕對不要用 Funnel 公開。

### 3. Mac App（可省略）

```bash
cd ../now-share-app
./build.sh
```

會安裝「分享控制台」到「應用程式」。App 沒有 Apple 開發者簽章，每次重新建置後，macOS 可能再問一次權限。

### 4. Android App（可省略）

```bash
cd ../now-share-android
./build.sh
```

產出 `build/nowshare.apk`，傳到手機安裝（需允許安裝未知來源的 App）。打開後，在 Mac 控制台按「顯示配對碼」，手機輸入畫面上的 IP 和六碼，核對兩邊安全碼相同再確認。

### 5. 手環健康數據（可省略）

需要 Android 14 以上的手機（較舊版本不會出現同步選項）。

1. 手環配對**國際版 Mi Fitness**，在「第三方資料」連接 **Health Connect**。
2. 手機 App 連上 Mac 後，按右上角「手機設定」，再按「授權並開始同步」。
3. 在控制台打開健康數據的公開開關（預設關閉）。

不讀取：體重和體脂、生理期和性行為、病歷、運動路線。其他手錶只要會寫入 Health Connect 也能用，但沒有逐一測過。

## 公開之前請先看

打開 Funnel 前，先到控制台的隱私開關確認要露出哪些東西。

**預設是開的：**自動辨識、正在用的 App、瀏覽器分頁（標題和網域）、正在玩和最近玩的遊戲（含最後遊玩時間和時數）、這台 Mac 的系統狀態（有開 Stats 時，含晶片型號和開機時間）、你貼的「正在看」連結、「看我在幹嘛」按鈕。Discord 和 Steam 要填帳號才會顯示。完整網址和健康數據預設不公開。

**螢幕分享要特別注意：**分享中只要抓到邀請連結（你在 Piik 按複製，或填了固定網址），任何訪客按「看我在幹嘛」就能直接進你的房間，不需要鑰匙。只想給朋友看，請關掉控制台的「『看我在幹嘛』所有人都能按」。分享中伺服器會讀剪貼簿，用來抓房間碼和邀請連結。

**健康數據打開後**，手機上傳的項目都會公開，可能包含血壓、血糖、體溫、身高；不想公開的可以逐項關掉。

- 控制台金鑰等於管理權限，不要分享帶 `?key=` 的網址。
- 金鑰、狀態和記錄放在 `~/Library/Application Support/now-share/data`，不要上傳。
- 手機連線用的 `7790` 埠只接受區域網路和 tailnet 的請求。
- 配對過的手機有完整控制權限（包括再配對新裝置）。手機遺失時要在控制台移除它，並檢查有沒有不認識的裝置。

## 已知限制

- 只在一台 Apple Silicon Mac 和一支 Android 16 手機上用過。
- Android 的「直接在手機使用」模式沒有完整測過。
- 螢幕分享要在 Piik 裡自己選畫面。

## 資料夾

| 資料夾 | 內容 |
| --- | --- |
| [`now-share/`](now-share/README.md) | 伺服器和網頁 |
| [`now-share-app/`](now-share-app/README.md) | Mac App（Swift） |
| [`now-share-android/`](now-share-android/README.md) | Android App（不用 Gradle） |
| `now-share-icon/` | App 圖示和產生圖示的程式 |

## 商標

Steam 和 Steam 圖示是 Valve Corporation 的商標。Piik 屬於 TNTcraft 和 Piik 貢獻者；Discord、Tailscale、Stats、Mi Fitness 屬於各自的擁有者。本專案和它們沒有官方關係。
