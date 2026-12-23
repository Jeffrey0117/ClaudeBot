# 截圖

都是程式本身的畫面，用 agent-browser 截。跑在暫存的 repo 副本上，用假資料，所以沒有真實的專案名、聊天內容或主機名。

| 檔案 | 畫面 | 怎麼來的 |
|---|---|---|
| `dashboard-dispatch-zh.png` | 儀表板「派發中心」：一台配對中的電腦、兩個 bot、專案、模型 | `npm run dashboard`（port 3191），`data/heartbeat/` 放兩個假 bot 的心跳（12-24 重拍：新的範例模板，點了「系統狀態」） |
| `dashboard-dispatch-en.png` | 同上，英文介面 | 右上 EN |
| `jarvis-phone.png` | Jarvis 語音頁，手機寬 390 | `startJarvisServer(3192, <假 token>)` |

註：PNG 在 `.gitignore` 裡（`*.png`），這幾張是用 `git add -f` 加的。

## 還缺、只有你截得到的

最能說明這個工具的是 **Telegram 裡的對話**，那要真的 bot 和你的手機。建議錄這幾段（找個示範用專案，不要用真的）：

1. **串流**：傳「把首頁標題改成 Hello」，錄回覆在同一則訊息裡長出來，到最後的檔案改動摘要。十幾秒就好，這段當 README 開頭和 social preview。
2. **中途補充**：它還在跑時再傳「順便把顏色改藍」，錄它停下、接上。
3. **按鈕**：Claude 問選擇時出現的按鈕，或 `/restart` 跳出的 ✅／❌。
4. **語音**：錄一段語音，看到轉出來的文字。
5. **`/projects`**：專案清單的按鈕。

截之前確認畫面上沒有真的專案名、路徑、主機名、chat ID。
