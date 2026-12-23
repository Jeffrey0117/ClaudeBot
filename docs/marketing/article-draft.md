# 介紹文章（草稿）

> 草稿，給 Jeff 改。用法都是程式現在真的做得到的（對照 README 與 `src/`）；
> 沒寫「安全」「隱私」「你的程式碼不會離開電腦」這類承諾。

---

## 我用 Telegram 叫家裡的電腦寫程式

人不在電腦前的時候，最常想到的是一句很小的修改：標題錯字、某個按鈕顏色、昨天那個 bug 其實是少了一個判斷。
以前只能記下來，回家再做。

現在我在 Telegram 傳一句話，家裡那台電腦上的 Claude Code 就去改。

### 它是什麼

ClaudeBot 是一個跑在你自己電腦上的 Telegram bot。它叫的是你已經登入好的 Claude Code CLI，
所以核心功能不用 API key，只要一個從 @BotFather 拿到的 bot token。

```
手機（Telegram） ──> 你電腦上的 ClaudeBot ──> Claude Code ──> 你的專案資料夾
```

### 平常怎麼用

**選專案，然後講話。** `/projects` 列出專案資料夾裡的專案，點一個，接著傳的每句話都是對那個專案講的。
回覆會邊寫邊更新在同一則訊息裡，不用等它整個做完。

**跑到一半想補充，直接打字。** 每個專案有一個一直開著的 Claude session。
它還在做的時候你再傳一句，它會停下這一回合、接上你的補充繼續。`/cancel` 只停這一回合，前面的對話還在。

**好幾個專案一起跑。** 每個專案一條佇列，不同專案可以同時進行（預設最多 3 個）。
切去別的專案講話，原本那個不會停。

**用講的。** 對 Telegram 錄一段語音，在你電腦上轉成文字，再交給 Claude。走路的時候很好用。

**要它問你。** Claude 想讓你選的時候，訊息底下會出現按鈕；Claude 想替你重啟、部署的時候，會先跳 ✅／❌ 等你按。

**換一台電腦做事。** `/pair` 會給一組配對碼，貼到另一台電腦的客戶端，AI 就能在那台讀檔、改檔、跑指令。

**不花 AI 的小事。** 截圖、系統資訊、提醒、搜尋這些是插件，bot 自己做，不用等 Claude、也不算一回合。

### 開始用

```bash
git clone https://github.com/Jeffrey0117/ClaudeBot.git
cd ClaudeBot
npm install
npm run setup   # 問你 bot token、chat ID、專案資料夾
npm run dev
```

需要 Node.js 20.18+、git、登入好的 Claude Code CLI。

### 先知道的事

- **bot 裡的介面是繁體中文。**
- **預設 Claude 不會停下來問權限**，你的帳號改得到的檔案它都改得到。`PROJECTS_BASE_DIR` 只指向你願意讓它動的資料夾。
- **主要在 Windows 上開發、天天在用**；macOS／Linux 的核心流程能跑，但部分插件（截圖、系統資訊）不完整。
- **它不是官方工具。** Anthropic 自己也有 Remote Control 和 Telegram channel；如果你只想在手機上接著同一個 session，先試官方的也很合理。
  ClaudeBot 適合想要「好幾個專案、好幾個 bot、語音、另一台電腦」一起來的人。

原始碼：github.com/Jeffrey0117/ClaudeBot（MIT）
