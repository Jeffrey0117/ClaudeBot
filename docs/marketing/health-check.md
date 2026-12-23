# 行銷健檢：拿出去講之前會卡住的地方

2026-12-23。三個方向分頭查（新手第一次安裝、對外門面、同類工具），再自己對過程式碼。
這份只列問題和建議，**程式和 GitHub 設定都還沒改**。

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
