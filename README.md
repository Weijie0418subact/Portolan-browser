# Portolan Browser

輕量、免安裝、完全隔離個人資料的 Windows Portable Chromium 瀏覽器（基於 Electron 35 + `WebContentsView`）。

所有快取、Cookie、書籤、歷史紀錄、下載項目、擴充功能、權限記憶、閱讀清單、隨身筆記與桌布，皆隔離保存於執行檔同目錄的 `UserData/`，換電腦或升級內核時只需保留 `UserData/` 即可完整帶走個人環境。

## 核心特色

- **完全攜帶隔離**：在 `app.whenReady()` 前覆寫 Chromium 路徑至執行檔旁的 `UserData/`，零註冊表污染。
- **Chrome 線上應用程式商店相容**：
  - 自動偵測 `chromewebstore.google.com` 擴充頁並顯示「一鍵安裝至 Portolan」提示條。
  - 支援貼上商店網址／32 碼 ID 直接下載 CRX3、匯入 `.crx` / `.zip` 或解壓資料夾，並提供 Electron API 相容性提醒。
- **現代瀏覽器介面與非線性動畫**：
  - 無邊框整合分頁列（原生視窗控制鈕無縫同步 8 組深／淺／跟隨系統主題色票與自訂強調色）。
  - 彩色分頁群組（折疊／展開）、釘選分頁、音訊靜音、分頁拖曳排序、背景分頁休眠、無痕分頁 (`Ctrl+Shift+N`)。
  - 拖曳文字或網址至網址列／分頁列自動開啟或搜尋；拖曳網址至書籤列直接加入書籤。
- **完整書籤資料夾（群組）系統**：
  - 支援將書籤列上的一個書籤直接拖曳到另一個書籤自動合併建立資料夾，或拖入既有資料夾。
  - 書籤列超出可視寬度自動收納至右側「`»`」展開選單；完整支援 Chrome HTML 階層匯入／匯出。
- **內建高效廣告與追蹤器攔截（EasyList + EasyPrivacy + 元素隱藏）**：
  - 內建 `@ghostery/adblocker` 預編譯完整規則引擎，自動離線快取於 `UserData/adblock-engine.bin` 並支援一鍵更新。
  - 支援 **Cosmetic CSS 元素隱藏**（自動移除空白廣告框與橫幅），同時保護 Cloudflare Turnstile / Google reCAPTCHA / OAuth 驗證不誤擋。
- **GitHub 自動更新偵測與重啟熱更新**：自動檢查 GitHub Releases 新版本，支援單檔 `.exe` 自動下載替換重啟，或目錄版 `portolan-app-update.zip` 極速熱更新重啟（完整保留 `UserData/`）。
- **GitHub Private Gist 雲端同步**：透過個人私密 Gist 同步書籤與資料夾、上次開啟分頁、設定、閱讀清單、隨身筆記、廣告名單與網站權限。
- **完整主流多媒體編解碼支援**：原生支援 H.264 (MP4)、H.265/HEVC、VP8、VP9 (4K)、AV1、AAC、MP3、Opus、Vorbis、FLAC，並可於 `chrome://settings` 即時檢測。
- **統合多工具側邊欄**：單一側邊欄快速切換閱讀清單、隨身筆記本、書籤與群組、歷史紀錄、下載項目、廣告攔截（含單站白名單）、擴充功能。
- **進階網頁工具**：瀏覽器內建權限提示條（記憶決定並可於設定撤銷）、畫面截圖 (`Ctrl+Shift+S`)、另存 PDF (`Ctrl+Shift+P`)、網頁強制深色模式、行動版檢視 (Mobile UA)、HTTPS 優先與 Do Not Track。
- **完整 `chrome://` 系統頁**：`chrome://newtab`（含 8 張內建幾何／抽象向量桌布與自訂圖片）、`chrome://settings`、`chrome://cookies`、`chrome://bookmarks`、`chrome://history`、`chrome://downloads`。

## 下載使用

前往 [Releases](https://github.com/Weijie0418subact/Portolan-browser/releases) 下載最新版本的 `Portolan-x.y.z-x64.exe`，放置於任意資料夾或隨身碟直接雙擊即可使用。

## 開發與編譯

```bash
npm install
npm start
```

打包 Windows 免安裝可執行檔：

```bash
# 單一可攜帶 .exe（同時於 dist/win-unpacked 產出免解壓目錄版）
npm run build:win-exe

# 僅產出免解壓目錄版（resources/app 未封裝 asar，方便直接熱更新功能）
npm run build:win-dir
```

## 未來升級內核與功能

- **升級 Chromium / Electron 內核**：更新 `package.json` 的 `electron` 版本並重新執行 `npm run build:win-exe`，以新版 `.exe` 覆蓋舊檔即可保留 `UserData/` 內全部個人資料。
- **熱更新功能**：使用 `dist/win-unpacked/` 目錄版時，可直接替換 `resources/app/` 內的 `.js` / `.html` / `assets/` 檔案生效。
