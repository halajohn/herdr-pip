# Herdr PiP · Windows 11 預覽版

在 Windows 11 桌面顯示 Herdr 的狀態徽章。適用於 **code-server 和 Herdr 都在同一個 WSL2 發行版內，並使用 Windows 版 Google Chrome** 的環境。既有 GNOME 版可以照常使用。

## 第一次使用

1. 在 Windows 11 上將可攜版 ZIP 完整解壓縮到本機資料夾。若壓縮檔內有 `WebView2Loader.dll`，請讓它和 `herdr-pip.exe` 留在同一個資料夾。這是未簽章的 x64 預覽版。
2. 在 Chrome 把 code-server 分頁拖到獨立視窗，讓該分頁保持選取。視窗標題應包含 `code-server`。可以切去其他應用程式工作，無須安裝 Chrome 擴充套件。
3. 在 code-server 的受信任工作區開啟整合終端機，直接執行 `herdr` 並保留在前景。每個工作階段保留一個互動式 Herdr client。若要讓 PiP 自動顯示正確的終端機及切換已儲存的機器，請在這個 **WSL2 的 code-server** 裝好原有的 **Herdr PiP Terminal** 擴充套件，重新載入分頁。可攜包不含該擴充套件。
4. 從 Windows 檔案總管執行 `herdr-pip.exe`。徽章預設在主要螢幕工作區右上角。若 code-server 使用其他發行版或 Linux 帳號，右鍵點徽章開啟設定，填入對應名稱並儲存。留白會用 WSL 的預設發行版及其預設帳號。Herdr 工作階段留白表示預設工作階段。
5. 左鍵點徽章，選一個正在執行的 agent。確認原有的 Chrome 視窗切到前景，Herdr 選中正確的 pane。若只有一個符合的 Chrome 視窗，即使沒有終端機擴充套件，也能請求切回該視窗。此時請自行顯示 Herdr 所在的終端機和機器。

## 操作

- 紅色代表需要處理，綠色代表完成，藍色代表進行中，空心灰色代表閒置或狀態未知。方格依照選單順序排列。選單打開時會固定項目順序，以免滑鼠下方的 agent 突然改變。
- 拖曳徽章可以跨螢幕移動。系統匣的右鍵選單可重設位置、進入設定或結束程式。左鍵點系統匣圖示也能開啟 agent 選單。
- 預設快捷鍵是 `Win+Shift+H`。如果註冊失敗，程式會嘗試 `Ctrl+Alt+H`。選單下方會顯示實際結果。按 `Esc` 關閉選單。
- 同一次更新有多個 agent 完成或需要處理時，通知會顯示第一個 agent 及其餘數量。點擊可切換到第一個 agent，其他項目可從徽章選單查看。在 Windows 回報忙碌或簡報狀態時，預設暫停通知與音效。此功能使用 Windows 通知狀態 API，與 Windows 11 勿擾設定不一定完全同步。
- 「包含已儲存的遠端機器」預設關閉。啟用後會透過 WSL 內的 Herdr 查詢已啟用的機器。跨機器自動切換依賴終端機擴充套件和 Herdr 預設的機器選單快捷鍵。

## 連線與疑難排解

Windows 程式透過 `wsl.exe` 啟動內嵌的橋接程式，以標準輸入和輸出傳遞訊息，無須開放網路連接埠、另外設定 SSH 或在 Windows 安裝 Herdr。橋接程式優先使用 code-server 隨附的 Node.js，再嘗試 WSL 的 `node`，需要 20 以上版本。本機事件串流中斷時會改用輪詢，預設每 5 秒一次。

### 終端機能用 Herdr，徽章卻顯示找不到

PiP 從 Windows 啟動的 WSL 程序沒有載入 code-server 互動式終端機的啟動設定。從 0.1.1 起，「Herdr 執行檔」留白時會依序搜尋 `~/.local/bin`、WSL 直接啟動時的 `PATH` 及 `~/.cargo/bin`。用 Cargo 安裝的 Herdr 通常不需另外設定。

若仍找不到，請在 code-server 新開終端機執行 `id -un` 和 `command -v herdr`。在 Windows 右鍵點徽章，確認「WSL 發行版」和「Linux 使用者」正確，並將完整 Linux 路徑（例如 `/home/wei/.cargo/bin/herdr`）貼到「Herdr 執行檔」後儲存。請勿使用 `~`、Windows 路徑或附加參數。指定後只會使用該執行檔，清空即可恢復自動搜尋。

在 Windows PowerShell 確認發行版與帳號。下列範例的 `Ubuntu-26.04` 和 `wei` 請換成實際名稱。

```powershell
wsl.exe --list --verbose
wsl.exe --distribution Ubuntu-26.04 --user wei --exec whoami
wsl.exe --distribution Ubuntu-26.04 --user wei --exec /bin/sh -c 'PATH=$HOME/.local/bin:$PATH:$HOME/.cargo/bin herdr agent list'
```

- **徽章呈灰色**。點選徽章查看錯誤。請先確認上述指令能取得 agent，再檢查工作階段名稱。若找不到 Node.js，請在 WSL 內確認 `/usr/lib/code-server/lib/node`、`~/.local/lib/code-server-*/lib/node` 或系統的 `node`。
- **能選取 pane，沒有切回正確的終端機**。請確認 Herdr PiP Terminal 已在同一 Linux 帳號及工作區啟用，Herdr 直接在整合終端機執行。程式會尋找 `$XDG_RUNTIME_DIR/herdr-pip-<shell PID>.sock`，未設定時使用 `/run/user/<uid>`。多個同名工作區或多個符合的 client 可能無法唯一辨識。
- **Chrome 沒有切到前景**。先確認 code-server 是獨立視窗目前選取的分頁。若終端機擴充套件回傳工作區名稱，視窗標題必須包含相符的工作區，例如 `file.ts - Project A - code-server - Google Chrome`。沒有工作區名稱時，只會切到唯一的 code-server 視窗。無法唯一辨識時請手動切換。Windows 也可能限制視窗切換。一般視窗支援置頂，獨佔全螢幕應用程式可能會覆蓋徽章。
- **無法啟動 Windows 程式**。請確認檔案已完整解壓縮，且已安裝 Microsoft Edge WebView2 Runtime。

## 從原始碼建置

在 Windows 安裝 Node.js 24 以上版本、專案指定的 pnpm、Rust stable MSVC、Visual Studio C++ Build Tools、Windows SDK 與 WebView2。於專案根目錄執行以下指令。

```powershell
pnpm install --frozen-lockfile
pnpm run windows:build
```

預設輸出是 `windows/target/release/herdr-pip.exe`。使用 GNU 工具鏈建置時請一併複製同一層的 `WebView2Loader.dll`。

更新前先在 Windows 系統匣右鍵選「結束 Herdr PiP」，再重新建置並啟動新的執行檔。若舊程序還在執行，再開一次只會打開舊版的選單。

`pnpm run windows:smoke` 用 Chrome 執行打包後的介面並模擬原生通訊。建置介面後，`cargo test --manifest-path windows/Cargo.toml --release --locked` 可在 Windows 驗證視窗區域與參數。Linux 下的 `pnpm check` 包含測試用 Herdr、Unix socket、事件和選取目標測試。實機仍須驗證 Windows、WSL2 和 Chrome 之間的完整操作。
