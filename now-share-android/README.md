# 分享控制台（Android）

和 Mac 版控制台畫面一樣。兩種用法：

- **連接 Mac**：App 用 Mac 的 IP 和六碼配對後載入控制台，狀態和分享都由 Mac 負責。
- **用這支手機**：不需要 Mac。控制台和 App 一起安裝在手機上，狀態存在手機裡。

## 建置

```bash
cd now-share-android
./build.sh
```

產出是 `build/nowshare.apk`。`build.sh` 會從 `../now-share/public` 複製控制台的檔案，所以兩邊的畫面保持一致。它直接用 Android SDK 的工具編譯，不需要 Gradle。

## 安裝

手機開啟「USB 偵錯」，用 USB 連到這台 Mac，然後執行：

```bash
~/Library/Android/sdk/platform-tools/adb install -r build/nowshare.apk
```

也可以把 `build/nowshare.apk` 傳到手機，用檔案管理員安裝（需允許安裝未知來源的 App）。

## 連接 Mac

1. Mac 打開「分享控制台」，在「配對手機」按「顯示配對碼」。
2. 手機 App 輸入畫面上的 IP 和六碼，按「配對並連接」。

手機和 Mac 要在同一個區域網路（或用 Mac 的 Tailscale IP）。連線用 TLS 加密：輸入後手機會顯示安全碼，和 Mac 上的一樣才按確認；之後只接受那張憑證。配對碼 5 分鐘有效、只能用一次，輸入錯 5 次作廢。

## 直接在手機使用

按「直接在這支手機使用」。狀態存在手機裡，分享按鈕會在手機瀏覽器打開 `demo.piik.tv`。右上角「手機設定」可以回到第一頁。

## 目前的限制

- 健康資料同步需要 Android 14 以上。
- 手機模式的公開頁只能在本機預覽，朋友從網路上看不到。
- 手機模式不讀取手機正在用的 App 或遊戲。
- 邀請連結要從官方網站複製後貼上。
- 「連接 Mac」和健康資料上傳在一支 Android 16 手機上用過；「直接在手機使用」模式沒有在實機上完整測過。

## 檔案

- `src/com/eason/nowshare/MainActivity.java`：設定畫面、WebView、本地頁面的提供。
- `src/com/eason/nowshare/LocalStore.java`：手機模式的狀態，對應 Mac 版的 `/api`。
- `src/com/eason/nowshare/NowBridge.java`：JavaScript 和 Java 之間的橋接。
- `MacLink.java`：配對和固定憑證的 TLS 連線。
- `HealthSync.java`、`HealthUploader.java`、`HealthJobService.java`：讀 Health Connect 並定期上傳。
- `assets/shim.js`：把控制台的 `fetch('/api/...')` 導到手機上的狀態。
- `build.sh`：建置腳本。
- `debug.keystore`：除錯用的簽章金鑰，第一次建置時自動產生，不要公開。
