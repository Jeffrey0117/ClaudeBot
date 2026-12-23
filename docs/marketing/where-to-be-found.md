# 會在哪裡被找到、從哪裡開始（草稿）

2026-12-23 查的。星數、規則會變，動手前再看一次；標「未確認」的沒有實際讀到規則。

## 先面對的事：大家會拿什麼來比

| 對手 | 是什麼 | 跟 ClaudeBot 的差別 |
|---|---|---|
| Anthropic Remote Control（官方） | Claude app / claude.ai/code 接著電腦上的 session | 官方、免架設；沒有 Telegram、語音、佇列、插件 |
| Claude Code Channels 的 Telegram 插件（官方，研究預覽） | 把 Telegram 訊息送進一個正在跑的 session | 串流、語音、多專案未確認 |
| slopus/happy（約 25k★） | 手機／網頁 app，支援多家 CLI | 要裝它的 app；生態大很多 |
| RichardAtCT/claude-code-telegram（約 2.8k★） | 最像的直接對手：Python、每專案 session、語音 | ClaudeBot 多了：串流編輯訊息、多 bot + worktree、配對另一台電腦、插件 |

**第一個留言一定是「為什麼不用官方的 Remote Control？」**，任何貼文都要先回答它。
誠實的答案：同時好幾個專案、好幾個 bot、語音在本機轉文字、AI 能去另一台電腦做事、插件不花 AI 回合。

## 人會搜什麼

- 英文：claude code telegram bot、control claude code from phone、claude code mobile、claude code remote control alternative、claude code voice telegram
- 中文：手機遙控 Claude Code、Claude Code Telegram 機器人、手機寫程式 Claude、手机远程控制 Claude Code

這些字詞應該出現在 GitHub 描述、topics、README 第一段。

## 從哪裡開始（建議順序）

1. **GitHub 自己的門面**（不用發文就會被搜到）：
   描述改成中英雙語、填 homepage、topics 加 `claude-code-telegram`、`remote-control`、`self-hosted`、`voice`、上傳 social preview 圖。
   先修完 `health-check.md` 的前幾條，不然別的地方導過來的人第一步就卡住。
2. **awesome-claude-code**（hesreallyhim/awesome-claude-code）：只收網頁 issue 表單，不收 PR、不能用 `gh`，要本人送；一次一個項目。ClaudeBot 符合條件。
3. **Threads（台灣開發者）**：一則短貼文 + 一段手機螢幕錄影，比文章有用。
4. **V2EX 分享創造**：已經有好幾篇「手機控制 Claude Code」的討論，帶上和它們的差別。（版規未確認）
5. **Show HN**：要能馬上試。先準備好英文 README 的動圖、說清楚 bot 介面是中文。不要請人按讚。
6. **長文**：iThome、vocus、Medium、少數派、掘金，用 `article-draft.md` 改。

## 先不要

- **Product Hunt**：自架、要自己設定的工具，在那裡吃虧，同類已經上過好幾個。
- **Telegram bot 目錄**：這是每個人自己架的 bot，沒有一個公開 bot 可以列。
- **PTT Soft_Job**：自我宣傳規定嚴，發之前先讀版規。（未確認）

## 參考連結

- https://code.claude.com/docs/en/remote-control
- https://code.claude.com/docs/en/channels
- https://github.com/slopus/happy
- https://github.com/RichardAtCT/claude-code-telegram
- https://github.com/hesreallyhim/awesome-claude-code
- https://news.ycombinator.com/showhn.html
