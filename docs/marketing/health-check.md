# 行銷健檢：拿出去講之前會卡住的地方

2026-12-23。三個方向分頭查（新手第一次安裝、對外門面、同類工具），再自己對過程式碼。
這份原本只列問題和建議；12-24 處理完，結果在最後一段「處理結果」。

## 會讓第一批人直接離開的（先修）

1. **文件網站推薦的安裝指令不能用。** `docs/index.html:385` 把 `npx claudebot-app` 標成「推薦：一鍵安裝」，但這個套件不在 npm（`npm view claudebot-app` 回 404，README 自己也這樣寫）。
   建議：網站改成 `git clone` 那條，或真的發佈套件。
2. **第一次啟動就自己 clone 語音辨識 repo、下載模型，而且沒得關。** 主 bot 啟動時 `src/index.ts:82` 呼叫 `isSherpaAvailable()`，找不到就在 ClaudeBot 的上一層資料夾 `git clone` Sherpa_ASR（`src/asr/sherpa-client.ts:159`），再跑 python 下載模型。token 都還沒驗就先做了。
   建議：語音改成要設定才開（例如 `VOICE=true`），不要自動 clone。
3. **沒有 LICENSE 檔。** README 寫 MIT，repo 裡沒有授權檔；issue #1「No license file」從 2026-10-30 開著。
   建議：補標準 MIT LICENSE，關掉 #1。
4. **沒有任何一張用起來的畫面。** README 只有 logo，GitHub social preview 是預設圖。
   建議：README 開頭放一段手機錄影（見 `shots/README.md` 列的那幾張），同一張當 social preview。

## 新手會卡一下的

5. **bot 介面全是中文，英文 README 沒說。** `/start` 歡迎詞、錯誤訊息、插件輸出都是中文（`src/bot/commands/start.ts`）。英文讀者第一則回覆就看不懂。
   建議：英文 README 的前置需求寫一行「bot UI is Traditional Chinese」。
6. **chat ID 打錯只回一句「⛔ 未授權的聊天。」**（`src/bot/middleware/auth.ts:14`），不告訴對方自己的 chat ID。
   建議：回「未授權。你的 chat ID 是 N，加進 ALLOWED_CHAT_IDS」。
7. **token 打錯看到的是 stack trace**（`TelegramError: 401: Unauthorized ... getMe`），前面還多一行誤導的 `setMyCommands failed`。設定精靈驗 token 失敗也照寫（`src/setup.ts:114`）。
   建議：401 時印一句「Telegram 不認這個 BOT_TOKEN，重跑 npm run setup」；精靈驗不過就重問。
8. **relay 在 9877 對所有網卡開著，不管 `REMOTE_ENABLED`。** `src/index.ts:77` 主 bot 一定呼叫 `startRelayServer`，`relay-server.ts:427` 沒指定 host。Windows 第一次跑會跳防火牆詢問。
   建議：沒開遠端就不啟動，或只聽 127.0.0.1。
9. **設定精靈的小問題**：問了密碼但同時寫 `AUTO_AUTH=true`，密碼其實用不到（`setup.ts:148`）；Gemini 的安裝提示寫成 Claude 的指令（`setup.ts:75`）；專案資料夾不存在只給警告。

## 門面過期

10. **文件網站停在 2026-03。** 寫「50+ 指令」「19+ 插件」「3 AI 後端」，README 現在是 21 個插件、六種後端；沒提 Jarvis、常駐 session、Flaude、桌面客戶端。
    建議：網站只留首屏和 README 連結，或照 README 重生一次。
11. **Release 對不上。** 最新 v0.5.3（2026-06-27），附件卻是 `ClaudeBot.Setup.0.3.1.exe`；README 沒提 release。
12. **GitHub 描述只有中文、homepage 空白。**
13. **Plugin Store 14 個 vs README 21 個**，store repo 最後更新 2026-03。說明它是子集合，或同步。
14. **三個 issue 沒回**（#1 授權、#2 4096 字切段掉字、#3 要私下回報安全問題）。#3 最該先回，或加 SECURITY.md。

## 跑起來看到的

- 測試：63 個檔、545 個測試全過。
- 儀表板：README 說要先 build `src/dashboard/web`。正在跑的那份 bot 的資料夾裡沒有 `src/dashboard/web/dist`，所以 127.0.0.1:3100 開著但沒有網頁可看；在暫存副本 build 之後正常（截圖在 `shots/`）。
- 儀表板「派發中心」預設的範例模板是「Chrome 開 YouTube」「開小畫家」，拿來展示有點隨便。

## 處理結果（2026-12-24）

程式在 `d15d414`（審查修正 `7b1a7ba`），文件在 `15434f7`，授權和 SECURITY.md 在 `e5efd76`，都已推上 GitHub。測試 73 個檔、606 個全過（原本 63 / 545）。

| # | 結果 | 怎麼做的、證據 |
|---|---|---|
| 1 | ✓ | 文件網站的安裝改成 `git clone`，`npx claudebot-app` 那段拿掉；線上頁面已用 `15434f7` 重建，搜不到 `claudebot-app`。 |
| 2 | ✓ | 新設定 `VOICE`：預設 `auto` 只用已經裝好的 Sherpa_ASR，不會自己 clone 或下載；`true` 才安裝，`false` 關掉。沒裝時傳語音會回一句怎麼開（`src/asr/voice-plan.ts`）。 |
| 3 | ✓ | 加了 MIT `LICENSE` 和 package.json 的 `license` 欄位；issue #1 已回覆並關閉。 |
| 4 | 部分 | 儀表板兩張截圖用新模板重拍（`shots/`）。Telegram 錄影和 social preview 只有 Jeff 做得到，還沒做。 |
| 5 | ✓ | 英文 README 的前置需求寫明 bot 介面是繁體中文、還沒有英文介面。 |
| 6 | ✓ | 不在名單的私人對話會收到自己的 chat ID 和要加到哪裡（中英各一行）；群組只說只回私人對話（`src/bot/middleware/unauthorized-reply.ts`）。 |
| 7 | ✓ | 啟動時先問 Telegram 認不認這個 token；不認就印一段白話說明、以代碼 78 結束，啟動器看到 78 不再重開；誤導的 `setMyCommands failed` 不會出現。設定精靈驗不過會重問（`src/config/token-check.ts`）。 |
| 8 | ✓ | relay 預設只聽 127.0.0.1，設了遠端（`REMOTE_ENABLED` 等）才對外，`RELAY_HOST` 可以指定；`/pair` 會說明現在只有這台連得到（`src/remote/relay-host.ts`）。 |
| 9 | ✓ | 精靈：有設密碼才寫 bcrypt 雜湊和 `AUTO_AUTH=false`；Gemini 提示改成 `npm install -g @google/gemini-cli`；資料夾不存在會問要不要建立（`src/setup-steps.ts`）。 |
| 10 | ✓ 內容 | 數字改成 100+ 指令、21 插件、6 後端；功能說明補上常駐 session、Flaude、桌面客戶端、Jarvis。版面要不要砍成只剩首屏屬於門面，沒動，等 Jeff 決定。 |
| 11 | ✓ | v0.5.3 的發佈說明補上檔名說明（0.3.1 是當時沒改版本號，11-09 已修正）；README 指向 Releases。 |
| 12 | ✓ | GitHub 描述改成英文加一句中文，homepage 設成文件網站。 |
| 13 | ✓ | README 寫明 store 列的 14 個是內建 21 個的子集合、最後更新 2026-03，已內建的插件 `/install` 只會啟用。沒有去同步 store。 |
| 14 | ✓ | 三個 issue 都回覆並關閉；開了 GitHub 的私下回報漏洞功能，加了 `SECURITY.md`。 |

跑起來看到的兩點：

- 儀表板：新增 `npm run build:dashboard`；還沒建時 3100 會回一頁說明怎麼建。正在跑的那份已經建好，127.0.0.1:3100 有網頁了。
- 派發中心的預設模板換成：系統狀態、沒提交的改動、開發工具版本、跑測試。

順手修的：

- **12-23 10:53 起五個 bot 全離線**：看門狗重開主 bot 時 `spawn` 丟 `UNKNOWN`，沒有人接，整個啟動器跟著結束。現在丟錯會每 15 秒重試並通知管理員（`src/launcher-spawn.ts`）。12-24 01:18 已重開啟動器，五個 bot 都回來了。
- `build:dashboard` 第一版用 `npm --prefix` 安裝，npm 10 會把整個 repo 當成相依套件連進儀表板資料夾；改成進資料夾再裝，加了測試。

審查（codex、agy 額度都用完，改由另一個獨立審查代理看 `c0895d9..15434f7`）：1 條重要、5 條小問題，都在 `7b1a7ba` 修好並補了測試（舊寫法放回去時 9 個測試會紅）：

- 重要：relay 的 port 被占用時錯誤沒人接，主 bot 會當掉；現在記一行、bot 照跑。`RELAY_HOST` 只收 `127.0.0.1`／`0.0.0.0`，本機自己的工具不會被擋在外面。
- 小：只開給本機時 `/pair` 顯示 127.0.0.1；副 bot 也判斷得出來；啟動器每個 bot 只留一個重試；精靈的 chat ID 檢查變嚴、`~` 會展開；`/newbot` 的密碼改存雜湊，不會被主 bot 的雜湊蓋掉。
- 刻意保留：以前沒設 `REMOTE_ENABLED` 也能用區網配對，現在要設（第 8 項的目的），README 有寫。
