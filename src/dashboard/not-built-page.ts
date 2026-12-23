/**
 * What the dashboard shows before its page has been built.
 *
 * The page is a separate Vite app (src/dashboard/web) that has to be built
 * once. Without the build the server answered every page request with a bare
 * 404, so DASHBOARD=true looked broken. Now it says what to run.
 */
export const DASHBOARD_BUILD_COMMAND = 'npm run build:dashboard'

export function dashboardNotBuiltPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ClaudeBot dashboard: not built yet</title>
<style>
  body { font: 16px/1.6 system-ui, sans-serif; max-width: 40rem; margin: 4rem auto; padding: 0 1rem; color: #1e293b; }
  code { background: #f1f5f9; padding: .15rem .4rem; border-radius: .25rem; }
  pre { background: #0f172a; color: #e2e8f0; padding: 1rem; border-radius: .5rem; overflow-x: auto; }
</style>
</head>
<body>
<h1>The dashboard page is not built yet</h1>
<p>The server is running; its web page has to be built once. In the ClaudeBot folder:</p>
<pre>${DASHBOARD_BUILD_COMMAND}</pre>
<p>Then reload this page. No restart needed.</p>
<p lang="zh-Hant">儀表板的網頁還沒打包。在 ClaudeBot 資料夾跑上面那行，再重新整理這頁，不用重啟 bot。</p>
</body>
</html>
`
}
