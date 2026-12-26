# 分享控制台（Mac App）

原生 macOS 視窗，畫面和瀏覽器版控制台一樣。打開時如果 now-share 伺服器沒在跑，會自動啟動；關掉 App 時，自己啟動的伺服器會一起關掉。

## 建置和開啟

```bash
cd now-share-app
./build.sh
open "/Applications/分享控制台.app"
```

`build.sh` 會直接安裝到「應用程式」（覆蓋舊版），並把伺服器複製到 `~/Library/Application Support/now-share/app`，改過 `now-share` 的程式後要重新執行一次。

第一次打開時 macOS 可能詢問能否控制其他 App（讀取目前正在用的 App），請按允許。

## 連手機

在控制台的「配對手機」按「顯示配對碼」，手機 App 輸入畫面上的 IP 和六碼。手機要和 Mac 在同一個區域網路。配對過的手機列在同一區，可以移除。

## 檔案

- `mac/main.swift`、`build.sh`：原生版 App 和建置腳本。
- `mac/heart.swift`：讀手環的藍牙心率廣播。
- 圖標由 `../now-share-icon/make-icon.swift` 產生。
