<p align="center">
  <img src="claudebot-logo.png" alt="ClaudeBot" width="160" />
</p>

<h1 align="center">ClaudeBot</h1>

<p align="center">
  <strong>不是接 Claude 的管子，是你手機上的指揮中心。</strong>
</p>

<p align="center">
  繁體中文 | <a href="README.md">English</a>
</p>

<p align="center">
  <a href="https://jeffrey0117.github.io/ClaudeBot/">文件網站</a> ·
  <a href="https://jeffrey0117.github.io/ClaudeBot/guide.html">使用指南</a> ·
  <a href="https://github.com/Jeffrey0117/claudebot-plugins">Plugin Store</a>
</p>

---

發一則 Telegram 訊息，Claude 就改你專案資料夾裡的程式，邊做邊把過程串流到聊天裡。跑到一半想補充就直接打字，切換專案、把工作交給另一台電腦，全在手機上完成。

ClaudeBot 用的是你電腦上已經登入的 Claude Code CLI，所以核心功能不需要任何 AI 的 API key，只要一個 Telegram bot token。少數選用功能有自己的金鑰（見[設定](#設定)）。

## 為什麼選 ClaudeBot？

大部分「Telegram + AI」專案都是薄薄的轉發器：貼個 prompt，拿個回覆。ClaudeBot 是一個**平台**：

- **你發訊息，AI 改你的程式碼** — 真實檔案、真實 git repo、專案自己的上下文
- **即時串流** — 私人對話裡，回覆會一邊產生一邊寫進同一則訊息（最快每 300ms 更新一次）
- **一直開著的 session** — 每個本機專案保有一個常駐的 Claude session；跑到一半再傳訊息會中斷目前回合、接上你的補充，`/cancel` 只停這一回合，session 還在
- **每專案一條佇列** — 工作依專案排隊，不同專案可以同時跑（最多 `MAX_PARALLEL` 個，預設 3），跨 bot 的鎖檔避免兩個 bot 同時動同一個資料夾
- **Session 記憶** — 每個專案透過 `--resume` 接續對話；session 過期或輪替時，下一個 session 從存下來的摘要接手
- **選模型** — `/model` 切換 Claude Haiku / Sonnet / Opus、Gemini 或 Auto（各自實際的行為見 [AI 後端](#ai-後端)）
- **插件** — 截圖、骰子、計時器、系統資訊、網頁搜尋等，由 bot 自己執行，不花 AI 回合
- **一份程式碼跑多個 Bot** — 一個啟動器替每個 `.env`、`.env.bot2`… 各開一個 bot；`/newbot` 可從 Telegram 新增
- **語音** — 對著 Telegram 講話，本機 Sherpa-ONNX 辨識，AI 直接執行
- **遠端配對** — `/pair` 另一台電腦，AI 透過 WebSocket + MCP 在那台讀、寫、執行
- **AI 指令** — Claude 可以觸發 bot 指令、傳檔案、發布網頁、用按鈕問你
- **記憶** — 書籤、上下文釘選、AI 記憶、訊息索引
- **Git Worktree 隔離** — 多個 bot 可以在不同分支上做同一個專案
- **`/deep`** — Opus、兩倍回合上限，外加要求分派 subagent 的提示
- **`/parallel`** — 同時跑多個任務，每個任務一個 worktree
- **跨專案委派** — `@run(專案)` 把任務排到另一個專案

## 與其他方案比較

| | ClaudeBot | tmux bridge | API wrapper |
|---|---|---|---|
| 輸出 | 串流進訊息（私人對話） | 完成後才回傳 | 不適用 |
| 併發 | 每專案佇列 + 跨 bot 檔案鎖 | 單一請求 | 不適用 |
| 認證 | Chat ID 白名單、選用密碼（支援 bcrypt 雜湊）、速率限制 | 無 | API key |
| 多專案 | 每專案獨立 session，自動接續 | 單一 session | 不適用 |
| 介面 | 按鈕、語音、選用的後續建議 | 純文字 | Web 表單 |
| 擴充 | 插件系統 + Plugin Store | Shell 腳本 | YAML 設定 |
| 記憶 | 書籤／釘選／AI 記憶／訊息索引 | 無 | 無狀態 |
| 遠端 | WebSocket 配對，AI 可用 25 個 MCP 工具 | 僅 SSH | 不適用 |

## 架構

```
Telegram ──> ClaudeBot ──> Claude Code CLI（預設）／Gemini CLI
  (你)          │              │
              插件           專案 ──> @run(其他專案)
         (不花 AI 回合)        │
                          已配對的電腦（WebSocket relay）
```

## 功能

### AI 後端

| 後端 | 是什麼 | 怎麼用到 |
|------|--------|----------|
| `channel` | 每個專案一個常駐的 Claude Code session。跑的時候打字會中斷目前回合，接著處理你的訊息。 | 本機專案的預設。`/channel off` 讓該專案改回「每則訊息跑一次 CLI」；`/channel status` 查看。 |
| `claude` | 每則訊息跑一次 Claude Code CLI（`--resume` 接續對話）。 | `/channel off` 之後；配對的遠端 session 也一律走這條，除非設了 `CHANNEL_REMOTE=1`。 |
| `gemini` | Gemini CLI（Flash-Lite／Flash／Pro）。 | `/model`，需安裝 Gemini CLI。文字訊息只有在 `channel` 關閉的專案才會用到它。照片不會傳給 Gemini。 |
| `auto` | 關鍵字分流：架構、設計類字眼 → Opus，寫程式類字眼 → Sonnet，其餘用 `DEFAULT_MODEL`。 | `/model` → Auto。 |
| `flaude` | 把對話交給同一台電腦上的 [Flaude](docs/flaude-door.md)。 | 設定 `FLAUDE_DOOR_URL`，然後用 `/flaude`、`/today`。 |
| `bat-remote` | 讓回合在 Better Agent Terminal 主機上跑。 | `BAT_REMOTE_*` 設定，見 [docs/bat-remote-protocol.md](docs/bat-remote-protocol.md)。 |

`codex` 後端有註冊，但只是佔位：它會回「尚未提供」。

### AI 指令系統

Claude 可以在回覆裡寫指令（各佔一行），bot 會把它們從文字中拿掉並執行：

| 指令 | 功能 | 範例 |
|------|------|------|
| `@cmd(/command)` | 執行 bot 指令 | `@cmd(/schedule bitcoin 09:00)` |
| `@file(path)` | 把專案裡的檔案傳給你 | `@file(report.md)` |
| `@confirm(q\|a\|b)` | 顯示選擇按鈕 | `@confirm(用哪個資料庫？\|PostgreSQL\|SQLite)` |
| `@notify(msg)` | 另發一則通知 | `@notify(Build 完成，0 errors)` |
| `@upload(path)` | 上傳檔案並回傳網址（圖片需設 `DUK_UPLOAD_URL`／`DUK_API_KEY`） | `@upload(chart.png)` |
| `@page(path\|title)` | 把生成的 HTML 頁面發布在 relay 上並傳回網址 | `@page(report.html\|週報)` |
| `@run(專案) 任務` | 把任務排到另一個專案 | `@run(CloudPipe) 更新 API endpoint` |
| `@pipe(service.action)` | 呼叫 CloudPipe | `@pipe(monitor.status)` |
| `@pin(文字)`／`@unpin(N)`／`@pin_update(N, 文字)` | 管理上下文釘選 | `@pin(我們用 Prisma)` |
| `@learn(規則)` | 記下一條規則給之後的回合用 | |

會改動東西的指令（`/restart`、`/deploy`、`/land`、`/sync`、`/install`、`/uninstall`、遠端控制類指令等）不會因為 Claude 說了就執行：你會先看到 ✅／❌ 按鈕。`@file` 和 `@upload` 只交出專案內的檔案，而且不交出憑證類檔案（`.env*`、金鑰、session 與配對資料）。

### 記憶

| 層級 | 指令 | 存在哪 | 用途 |
|------|------|--------|------|
| **書籤** | 回覆某則訊息並打 `/save` → 📌 | `data/clips.json`，依聊天（最多 20 則）；`/recall`、`/unsave` | 快速找回片段 |
| **上下文釘選** | `/save` → 📎，或 `/context pin` | 依專案（最多 10 則），每次送給 Claude 的 prompt 都帶上 | 「我們用 Prisma 不用 Sequelize」 |
| **AI 記憶** | `/save` → 🧠 | 請 AI 用另外安裝的 `claude-mem` 工具存起來 | 長期筆記 |
| **Vault** | `/vault` | 你發的文字訊息的索引（每則存 100 字預覽） | 搜尋、`/vault inject`、`/vault summary` |

`/save`、`/recall`、`/unsave` 來自 `clip` 插件，`/vault` 來自 `vault` 插件，兩者都要列在 `PLUGINS` 裡才有。`/vault inject`、`/vault summary` 和 🧠 各會花一個 AI 回合。

**Context Digest** — Claude 每次回覆結尾會寫一段 `[CTX]`（狀態、摘要、待辦、下一步、檔案）。bot 把它從你看到的文字裡拿掉，依專案存起來；當你只回一句短話（「好」「OK」）或開新 session 時，會把它放回你的訊息前面。`/ctx` 查看、`/ctx clear` 清除、`/ctx reload` 重新讀取規格檔。

### 智慧 UI

- **選項偵測** — 帶「請選一個」提示的編號清單會變成按鈕
- **是否偵測** — 回覆結尾的是非問句會附上確認按鈕
- **平行任務偵測** — 在 git 專案裡發一串任務，會建議用 `/parallel`
- **後續建議** — 回覆後最多 3 個下一步按鈕；預設關閉，設 `SUGGESTIONS_ENABLED=1` 才有

### 多 Bot 與 Git Worktree

啟動器（`npm run dev`）替每個設定檔開一個 bot：`.env`、`.env.bot2`、`.env.bot3`…。`/newbot <BOT_TOKEN>` 會寫出下一個；啟動器只在啟動時讀設定檔清單，所以要重新執行啟動器，新 bot 才會上線。在主 `.env` 設 `BOT_SLEEP_AFTER_MIN`，閒置的副 bot 會被停掉，下一則訊息來時再啟動。

在某個 bot 的設定檔裡設 `WORKTREE_BRANCH`，那個 bot 就在自己的 git worktree 裡工作：

```
ProjectName/           ← master
ProjectName--bot1/     ← WORKTREE_BRANCH=bot1
ProjectName--bot2/     ← WORKTREE_BRANCH=bot2
```

- `WORKTREE_PROJECTS` 可以把範圍限定在指定的專案
- 佇列、鎖、session 都以 worktree 路徑為 key
- `/deploy <commit 訊息>` — commit → 併入 `master` → push（並同步其他 worktree）
- `/land` — 只把這個 bot 的分支併入 `master` 並 push
- `/sync` — 把 `master` 併進每個 worktree，遇到衝突或型別錯誤就還原
- 基準分支固定是 `master`；主分支叫別的名字的 repo 不支援

### 遠端配對

配對另一台電腦，AI 就在那台工作：

```
Telegram → Bot (你的電腦) ← WebSocket relay ← Agent (遠端電腦)
                                              └── AI 可以呼叫的工具：
                                                  16 個 remote_*（讀、寫、列目錄、搜尋、grep、
                                                  執行、系統資訊、專案總覽、下載、上傳、刪除、
                                                  搬移、剪貼簿、通知、背景啟動、打包下載）
                                                  9 個 ab_* 瀏覽器工具
```

1. 設定 `REMOTE_ENABLED=true`。主 bot 在 `RELAY_PORT`（預設 9877）提供 relay。同一個區網這樣就夠；跨網路請設 `RELAY_TUNNEL=true`（cloudflared 或 localtunnel 通道）或 `RELAY_PUBLIC_URL`。這幾個（或 `REMOTE_CHAT_IDS`）都沒設之前，relay 只聽 127.0.0.1，剛裝好的 bot 不會對網路開 port；要自己決定就設 `RELAY_HOST=0.0.0.0` 或 `RELAY_HOST=127.0.0.1`。
2. 傳 `/pair`。bot 會回覆 relay 網址和一組一次性配對碼，5 分鐘內有效。
3. 在另一台電腦上，把它們貼進桌面客戶端（Windows 安裝檔在 [Releases](https://github.com/Jeffrey0117/ClaudeBot/releases)，或用 `npm run pack` 自己打包），或直接跑 agent：

```bash
npm run remote -- <relay-url> <code> [base-dir]
```

- `/machines` — 列出已配對的電腦並切換；`/unpair` — 斷開
- `/grab <path>` — 從遠端下載檔案；`/rstatus`、`/rlog` — 系統狀態與 log
- `/rx`、`/rls`、`/rshot`、`/ropen`、`/ron`、`/rkill`、`/rclip`、`/rnotify`、`/rpull`、`/rpower` — 跑指令、列資料夾、截圖、開網址或程式等等
- `/js` — 透過 DevTools Protocol 在遠端電腦的 Chrome 執行 JavaScript
- **檔案推送** — 配對中把非圖片的檔案傳給 bot，會存到遠端的 `~/Downloads`（說明文字可指定其他路徑）
- **遠端專屬使用者** — 列在 `REMOTE_CHAT_IDS`、但不在 `ALLOWED_CHAT_IDS` 裡的 chat ID 只能使用配對的電腦，碰不到這台主機
- **額度** — `allot` 插件替每個配對的聊天設定速率限制與每週預算
- agent 上有黑名單，拒絕破壞性的 shell 指令（`rm -rf`、`format`、殺掉所有 Node 程序…）

更多說明：[docs/remote-pairing.md](docs/remote-pairing.md)。

### 語音管線

```
Telegram 語音 → OGG → ffmpeg 16kHz 單聲道 WAV → Sherpa-ONNX（本機，Python）
     → 標點後備（biaodian）→ Gemini CLI 整理顯示的文字（完成前標 ⚡）
```

- 裝了辨識器才會開：bot 用它找得到的（`SHERPA_SERVER_PATH`，或 ClaudeBot 旁邊的 `Sherpa_ASR` 資料夾），自己不下載任何東西。設 `VOICE=true` 才會把它裝到那裡（git clone，第一次啟動再下載語音模型）；`VOICE=false` 關掉語音
- 辨識在本機進行；多個 bot 時只有主 bot 載入模型，其他 bot 透過本機 port 向它要結果
- 有序訊息緩衝會等語音轉錄完才放行後面的訊息，所以語音和文字通常照你發送的順序送到 AI
- `/asr` — 只把下一則語音轉成文字、不送 AI；`/asr on` 維持這個模式 5 分鐘；`/asr off` 結束

### 有序訊息緩衝

訊息可能亂序到達 bot（網路、轉錄延遲）。緩衝把順序排回來：

- 每個聊天依 Telegram `message_id` 排序
- 語音條目是 `pending`，轉錄完成前不會送出
- 單獨一則文字等 350ms，還有訊息陸續進來時等 1 秒；超過 30 秒的會被清掉
- 切換專案時送出

### 插件

`src/plugins/` 內附 21 個插件。插件要列在 `PLUGINS` 才會執行（設定精靈建議的是 `screenshot,dice,reminder,sysinfo,browse,cost`）；沒啟用的插件，它的指令會回覆「未啟用」。

| 插件 | 指令 | 功能 |
|------|------|------|
| allot | `/allot` | 配對聊天的速率限制與每週預算 |
| browse | `/browse` | 互動式瀏覽器（有設 `PINCHTAB_URL` 用 PinchTab，否則用 Playwright） |
| calc | `/calc` | 計算機 |
| chain | `/chain` | 把步驟（`bv`、`pipe`、`notify`、`wait`、`/指令`）串成工作流；`{{prev}}`／`{{step.N}}`；每日排程 |
| clip | `/save` `/recall` `/unsave` | 書籤／釘選／AI 記憶 |
| cost | `/cost` `/usage` | 花費面板；`/usage` 需要 `ANTHROPIC_ADMIN_KEY` |
| dice | `/dice` `/coin` | 骰子與擲硬幣 |
| github | `/star` `/follow` | Star repo、追蹤使用者（`GITHUB_TOKEN`） |
| map | `/map` | 把存下的地點變成 Google Maps 連結 |
| mcp | `/mcp` | 列出並呼叫 MCP server 的工具 |
| mdfix | `/mdfix` | 把 GitHub Markdown 轉成 Telegram 顯示得出來的格式 |
| reminder | `/remind` | 計時器：`/remind 5m 喝水`（秒、分、時；重啟後消失） |
| remote | `/desktop` `/downloads` `/ls` `/rcat` `/rwrite` `/rinfo` `/rexec` `/find` | 配對電腦的檔案與指令面板 |
| scheduler | `/schedule` | 每日比特幣價格推播：`/schedule bitcoin 09:00` |
| screenshot | `/screenshot` | 桌面或網址截圖 |
| search | `/search` | DuckDuckGo 搜尋 |
| stats | `/stats` | 活動統計 |
| sysinfo | `/sysinfo` | CPU、記憶體、磁碟 |
| task | `/task` | 每日時間表與通知 |
| vault | `/vault` | 訊息索引：搜尋、注入、摘要 |
| write | `/write` `/writenote` | AI 寫文章或筆記 — 用 `ANTHROPIC_API_KEY` 呼叫 Anthropic API |

**Plugin Store** — 從 [registry](https://github.com/Jeffrey0117/claudebot-plugins) 安裝更多：

```
/store          ← 瀏覽 registry
/install name   ← 從 registry 安裝插件
/uninstall name ← 移除插件（會刪掉 src/plugins 下的資料夾）
/reload         ← 不重啟就重新載入插件
```

registry 目前收了上表 21 個裡的 14 個，沒有額外的（最後更新 2026 年 3 月）。已經內附的插件，`/install` 只會把它啟用。

### 生產力工具

- **待辦**（`/todo`、`/todos`）— 每專案清單，`/todos all` 跨專案檢視
- **靈感**（`/idea`、`/ideas`）— 帶標籤的靈感記錄；`#dev`、`#biz`、`#life` 有各自的圖示
- **任務規劃**（`/task`，插件）— 每日時間表（✅🔔⏰⬜）與通知
- **指令鏈**（`/chain`，插件）— 存下多步驟工作流，可設每日 `HH:MM` 執行
- **提醒**（`/remind`，插件）— 一次性計時器
- **專案捷徑**（`/fav`、`/1`–`/9`）— 跳到加了書籤的專案
- **`/run <專案> <prompt>`** — 不切換專案，對另一個專案下一次指令
- **`/last`** — 重送最近的訊息

### 網頁工具

- **`/bv <url> [指令]`** — Browser Vision：Playwright 開啟網頁，Gemini 看截圖；給了指令就自己點、自己打字直到完成。`/bv save`／`/bv play` 把一次操作存成 playbook 再重播。需要 `GEMINI_API_KEY`。有 CAPTCHA 或重度防機器人的網站可能會被擋。
- **`/sniff <url> [秒數]`** — 用 Chrome 開啟網頁，列出它呼叫的 JSON API
- **`/us`** — 保存油猴腳本（`/us add`）並在某個網頁上執行（`/us run <名稱> <url>`），下載的檔案會傳回來
- **`/igdl <連結>`** — 下載 Instagram 貼文或 Reel
- **`/ig`** — 透過已登入的 Chrome 立即或排程發 Instagram 貼文

`/sniff`、`/us`、`/js`、`/ig` 是透過 DevTools Protocol（port 9222）操作一個專用設定檔的 Chrome。

### 跨專案委派

```
你：「更新 API 格式，然後讓 ClaudeBot 用新格式」
Claude：修好 ClaudeBot 的程式碼，然後寫：
  @run(CloudPipe) 更新 API endpoint 接受新格式
```

bot 會把這個任務排到指定的專案；找不到專案時會告訴你。

### CloudPipe 整合

如果你有跑 CloudPipe（作者自架的部署伺服器；設定 `CLOUDPIPE_URL`，或把它放在旁邊的 `CloudPipe` 資料夾），Claude 可以用 `@pipe` 呼叫它：

```
@pipe(monitor.status)         ← 所有監控中的 URL
@pipe(monitor.add, URL)       ← 新增健康檢查
@pipe(gateway.tools)          ← 列出 gateway 工具
@pipe(health)                 ← CloudPipe 是否在跑？
```

另有 `monitor.check`／`monitor.remove`、`gateway.call`／`gateway.pipelines`／`gateway.refresh`。`/x1 <想做的事>` 會問 CloudPipe 的索引哪個專案做得到，`/repo` 顯示目前專案的 `.repo` 檔。

### 即時草稿串流

- **節流更新** — 最快每 300ms 編輯一次；變動很小時會多等一下，被 Telegram 限速時自動放慢
- **`[CTX]` 會被拿掉** — 串流時就先濾掉
- **後備** — 先用 Markdown 編輯，失敗改純文字編輯，再不行就刪掉草稿、另發一則新訊息
- **僅限私人對話** — 群組只收到最後的訊息

### 深度分析模式

```
/deep 分析 auth 模組的安全漏洞
```

- **Opus**
- **兩倍回合上限** — 2 × `MAX_TURNS`，沒設時為 30
- **要求 Claude 把問題分給 subagent 的提示。** 可以另外放一份 `data/subagent-spec.md` 加上你自己的規範；repo 沒有附這個檔。

### 平行執行

```
/parallel
1. 前端加登入頁
2. 資料庫建 user 表
3. 寫 API 認證端點
```

你按下確認後，每個任務在自己的 git worktree 裡同時進行。最多 `MAX_PARALLEL` 個任務（預設 3，上限 10）。

- `/parallel status` — 進度
- `/parallel cancel` — 放棄這批工作並移除 worktree
- 任務完成後，它分支上的 commit 會併回 `master`；有衝突的分支會留著讓你處理

### 其他入口

- **Jarvis** — 全螢幕紅點網頁：點一下、說話、聽回答。聽和說都由瀏覽器負責（瀏覽器沒聽到時改用本機辨識），並和管理員聊天共用同一個 session 與選定的專案。設了 `JARVIS_TOKEN` 和 `ADMIN_CHAT_ID` 才會在 `JARVIS_PORT`（3106）啟動。
- **Web 儀表板** — 在 `127.0.0.1:3100` 看 bot 心跳、執行中的任務、聊天面板，以及派工給配對電腦的派發中心。設 `DASHBOARD=true`，並用 `npm run build:dashboard` 打包一次網頁；還沒打包時，那個網址會告訴你要跑什麼。
- **桌面客戶端** — 給另一台電腦配對與聊天用的 Electron 程式。Windows 安裝檔在 [Releases](https://github.com/Jeffrey0117/ClaudeBot/releases)；它用自簽憑證簽章，先匯入附檔的 `codesign.cer` 一次（`scripts/trust-cert.ps1`），不然 Windows 可能會擋。從 clone 下來的資料夾：`npm run pack` 打包、`npm run chat` 執行。
- **Flaude** — 設了 `FLAUDE_DOOR_URL` 之後，`/flaude` 把聊天接到一場 Flaude 對話，`/today` 顯示它的結果板。見 [docs/flaude-door.md](docs/flaude-door.md)。

### 更多功能

- **自動 commit** — 設 `AUTO_COMMIT=true` 後，AI 改完檔案 bot 會 commit **並 push**（訊息為 `bot: auto-sync <時間>`）；在 worktree 裡還會併入 `master`
- **`/claudemd`** — 讓 AI 撰寫或更新專案的 `CLAUDE.md`
- **Bot 簡介** — bot 在 Telegram 的簡介會顯示目前選定的專案
- **圖片分析** — 傳照片，Claude 會讀
- **等待小知識** — 長時間等待時的小內容，需設 `TIDBITS_ENABLED=true`
- **`/restart`** — 重啟這個 bot，或 `/restart all`；回來後會通知所有允許的聊天
- **純文字捷徑** — 「部署 …」「重啟 …」這類短句不經 AI 直接處理
- **啟動器通知** — 當機、重生、啟動事件會發到 `ADMIN_CHAT_ID`
- **`/chat`** — 不選專案直接聊；`/new` 開新對話；`/status` 看佇列

在 bot 裡打 `/help` 可以看到全部指令。

## 安全性

- **Chat ID 白名單** — 只有 `ALLOWED_CHAT_IDS` 會得到回應
- **密碼登入** — 選用：`AUTO_AUTH=true`（預設）時白名單裡的聊天不用 `/login`；設 `AUTO_AUTH=false` 才需要密碼。`LOGIN_PASSWORD_HASH` 用 bcrypt 比對，`LOGIN_PASSWORD` 是明文比對
- **速率限制**，依聊天計（`RATE_LIMIT_WINDOW_MS` 內最多 `RATE_LIMIT_MAX` 則，預設每分鐘 10 則）
- **AI CLI 以 `shell: false` 啟動**
- **設定在啟動時用 zod 驗證**
- **危險的 `@cmd` 要你確認** — AI 不能沒經你點按就重啟、部署或控制遠端電腦
- **憑證檔不外流** — `@file`／`@upload` 拒絕 `.env*`、金鑰、session 與配對資料，以及專案外的任何檔案
- **遠端指令黑名單** — 配對電腦上的 agent 拒絕破壞性指令
- **跨 bot 檔案鎖** — `.claudebot.lock` 避免兩個 bot 同時在同一個本機專案資料夾工作

注意：預設（`SKIP_PERMISSIONS`）Claude CLI 不會跳出權限詢問，所以 AI 可以改動你的使用者帳號改得到的任何檔案。`PROJECTS_BASE_DIR` 請只指向你願意讓它改的資料夾。

發現安全問題？請私下回報：[SECURITY.md](SECURITY.md)。

## 快速開始

```bash
git clone https://github.com/Jeffrey0117/ClaudeBot.git
cd ClaudeBot
npm install
npm run setup    # 互動式精靈 — 寫出 .env
npm run dev      # 或在 Windows 雙擊 start.bat
```

精靈會問 bot token（並向 Telegram 確認它有效）、你的 chat ID、專案資料夾、選填的密碼、預設模型和要啟用的插件。之後 bot 若回「未授權」，同一則訊息會告訴你該填進 `ALLOWED_CHAT_IDS` 的 chat ID。

> **前置需求：** Node.js 20.18+、git、[Claude CLI](https://docs.anthropic.com/en/docs/claude-code)（已登入）、從 @BotFather 拿到的 Telegram bot token。
>
> **介面語言：** bot 自己的訊息（歡迎詞、按鈕、錯誤、插件輸出）是繁體中文，目前沒有英文介面。
>
> 選裝：
> - **Gemini CLI** — Gemini 後端，以及語音轉錄文字的整理
> - **語音** — Python 與 [Sherpa_ASR](https://github.com/Jeffrey0117/Sherpa_ASR)（以 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 為基礎），並裝好它的相依套件與模型。bot 先用 `SHERPA_SERVER_PATH`，沒有就找 ClaudeBot 旁邊的 `Sherpa_ASR` 資料夾。設了 `VOICE=true`、兩者都沒有時，才會把那個 repo clone 到那裡；沒設就什麼都不下載。
> - **瀏覽器功能**（`/screenshot`、`/browse`、`/bv`）— `npx playwright install chromium`
>
> ffmpeg 隨安裝附帶（`ffmpeg-static`）。

<details>
<summary>引導式安裝腳本</summary>

`node bin/cli.mjs`（在 clone 下來的資料夾裡）會替你做同樣的步驟：詢問安裝資料夾（預設 `~/claudebot`）、從 GitHub 下載 repo、執行 `npm install` 與設定精靈，最後問你要不要啟動 bot。已經裝過的話會改顯示選單：啟動、更新、重跑設定、顯示路徑。`package.json` 把它命名為 `claudebot-app` 以便用 `npx` 執行，但這個套件還沒發佈到 npm。

</details>

| 指令 | 做什麼 |
|------|--------|
| `npm run dev` | 啟動器：每個設定檔一個 bot |
| `npm run dev:single` | 只跑一個 bot，不經啟動器 |
| `npm run setup` | 設定精靈 |
| `npm test` | 測試（vitest） |
| `npm run build` | 編譯到 `dist/` |
| `npm start` | 用編譯後的程式跑一個 bot，不經啟動器 |
| `npm run remote -- <relay-url> <code>` | 在要配對的電腦上跑遠端 agent |
| `npm run dashboard` | 單獨跑儀表板伺服器 |
| `npm run build:dashboard` | 打包儀表板網頁（做一次） |
| `npm run pack` | 打包桌面客戶端（Windows；另有 `pack:mac`、`pack:linux`） |

## 設定

設定寫在 `.env`（見 [.env.example](.env.example)）；其他 bot 用 `.env.bot2`、`.env.bot3`…。

| 變數 | 預設 | 用途 |
|------|------|------|
| `BOT_TOKEN` | 必填 | Telegram bot token |
| `ALLOWED_CHAT_IDS` | 必填 | 允許使用 bot 的 chat ID，逗號分隔 |
| `PROJECTS_BASE_DIR` | 必填 | 放專案的資料夾，可用逗號分隔多個 |
| `AUTO_AUTH` | `true` | 白名單裡的聊天不用 `/login` |
| `LOGIN_PASSWORD`／`LOGIN_PASSWORD_HASH` | 空 | 密碼，`AUTO_AUTH=false` 時必填其一 |
| `DEFAULT_MODEL` | `sonnet` | `haiku`、`sonnet` 或 `opus` |
| `MAX_TURNS` | 未設 | 每次請求的回合上限 |
| `PLUGINS` | 空 | 要啟用的插件，逗號分隔 |
| `SKIP_PERMISSIONS` | `true` | Claude CLI 不跳權限詢問 |
| `ADMIN_CHAT_ID` | 未設 | 啟動器事件發到哪；Jarvis 也需要 |
| `AUTO_COMMIT` | `false` | AI 改完後 commit 並 push |
| `WORKTREE_BRANCH`／`WORKTREE_PROJECTS` | 空 | 這個 bot 的 worktree 隔離 |
| `MAX_PARALLEL` | `3` | 同時進行的專案數／`/parallel` 任務數（2–10） |
| `REMOTE_ENABLED` | `false` | 遠端配對 |
| `RELAY_PORT`／`RELAY_TUNNEL`／`RELAY_PUBLIC_URL` | `9877`／`false`／空 | 配對電腦用的 relay |
| `RELAY_HOST` | 空 | relay 聽的位址：空 = 設好遠端存取後聽所有網卡，否則只聽 127.0.0.1；也可填 `127.0.0.1` 或 `0.0.0.0` |
| `REMOTE_CHAT_IDS` | 空 | 只能用配對電腦的聊天 |
| `DASHBOARD`／`DASHBOARD_PORT` | `false`／`3100` | Web 儀表板 |
| `JARVIS_TOKEN`／`JARVIS_PORT` | 空／`3106` | Jarvis 語音頁 |
| `VOICE` | `auto` | `auto`：有裝 Sherpa_ASR 就用；`true`：沒裝就裝；`false`：關掉語音 |
| `SHERPA_SERVER_PATH`、`BIAODIAN_PATH` | 空 | 語音辨識伺服器、標點工具 |
| `ASR_SHARE_PORT`／`ASR_IDLE_UNLOAD_MIN` | `3107`／`0` | 共用辨識器的 port；閒置時卸載模型 |
| `BOT_SLEEP_AFTER_MIN` | 未設 | 讓閒置的副 bot 睡眠（寫在主 `.env`） |
| `GEMINI_API_KEY` | 空 | `/bv` 視覺 |
| `ANTHROPIC_API_KEY` | 未設 | `write` 插件 |
| `ANTHROPIC_ADMIN_KEY` | 空 | `/usage` |
| `GITHUB_TOKEN` | 空 | `github` 插件 |
| `CLOUDPIPE_URL`／`CLOUDPIPE_TOKEN` | 未設／空 | `@pipe` 的目標；CloudPipe webhook 的密鑰 |
| `FLAUDE_DOOR_URL` | 空 | Flaude 橋接 |
| `PLUGIN_REGISTRY_URL` | claudebot-plugins 的 registry | Plugin Store 來源 |
| `PREVENT_SLEEP` | `false` | bot 執行時不讓電腦睡眠 |

完整清單與預設值以 [src/config/env.ts](src/config/env.ts) 的 schema 為準。

## 完整文件

文件網站：**[jeffrey0117.github.io/ClaudeBot](https://jeffrey0117.github.io/ClaudeBot/)** · repo 內：[遠端配對](docs/remote-pairing.md)、[Flaude door](docs/flaude-door.md)、[BAT remote 協定](docs/bat-remote-protocol.md)。

---

## 生態系

ClaudeBot 是同一位作者的幾個工具之一：

| 工具 | 做什麼 |
|------|--------|
| [**DevUp**](https://github.com/Jeffrey0117/DevUp) | 在新電腦上重建工作環境 |
| [**ZeroSetup**](https://github.com/Jeffrey0117/ZeroSetup) | GitHub 專案雙擊就跑 |
| **ClaudeBot** | 在手機上用 AI 寫程式、改程式碼 — *你在這裡* |
| **CloudPipe** | 自架部署；ClaudeBot 用 `@pipe` 跟它溝通，並接收它的事件 |
| [**MemoryGuy**](https://github.com/Jeffrey0117/MemoryGuy) | 記憶體與 port 儀表板 |

## Star History

<a href="https://www.star-history.com/?repos=Jeffrey0117%2FClaudeBot&type=Date&legend=top-left#gh-light-mode-only">
  <img src="https://api.star-history.com/svg?repos=Jeffrey0117/ClaudeBot&type=Date&legend=top-left" alt="Star History Chart" width="100%" />
</a>
<a href="https://www.star-history.com/?repos=Jeffrey0117%2FClaudeBot&type=Date&legend=top-left#gh-dark-mode-only">
  <img src="https://api.star-history.com/svg?repos=Jeffrey0117/ClaudeBot&type=Date&theme=dark&legend=top-left" alt="Star History Chart" width="100%" />
</a>

## 授權

MIT — 見 [LICENSE](LICENSE)。
