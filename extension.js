// 扩展入口与依赖模块
//  - 本文件实现了一个简单的 VS Code 扩展：读取 Noveler 的日志文件（CSV），
//    在 Webview 中用 Chart.js 可视化当日每小时、本周每日、本月每日的数据。
//  - 重要入口：`activate(context)` 会注册命令 `noveler.showStats`，打开一个 Webview 并监听日志文件变化。
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

/**
 * 解析 record.log 的文本内容（CSV，表头： 时间,计数 ）
 * 返回三个用于图表的数据集合：
 *  - todayHourly: 当日每小时（0..23）的 labels/values
 *  - weekDaily: 近 7 天每日的 labels/values（包含今天）
 *  - monthDaily: 本月从 1 日到今天每日的 labels/values
 *
 * 容错点：
 *  - 时间解析会先把空格替换为 'T'（更接近 ISO），若仍失败则把 '-' 替换为 '/' 再尝试。
 */
function parseLogText(text, workspaceRoot) {
  const lines = String(text).split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  // 如果只有表头或空内容，则返回 null
  if (lines.length <= 1) return null;

  // 将每一行解析为 {time, count}
  const rows = lines.slice(1).map(line=>{
    const parts = line.split(',');
    const time = (parts[0]||'').trim();
    const count = Number((parts[1]||'0').trim());
    return { time, count };
  }).filter(r=>r.time);

  // helper: 解析时间字符串为 Date，做两次尝试以提高兼容性
  function parseTime(s){
    // 把空格替换为 'T'（例如 '2025-10-31 19:11:12' -> '2025-10-31T19:11:12'）
    const t = s.replace(' ', 'T');
    const d = new Date(t);
    if (!isNaN(d)) return d;
    // 兼容老旧解析：把 '-' 换成 '/' 再试
    const d2 = new Date(t.replace(/-/g, '/'));
    return isNaN(d2) ? null : d2;
  }

  const now = new Date();

  // 今天的 00:00 用于判断“属于今天”的记录
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayHourly = new Array(24).fill(0);

  // 构建本周（过去 7 天，包括今天）的标签与计数 Map
  const weekLabels = [];
  const weekMap = new Map();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`;
    weekLabels.push(`${d.getMonth()+1}/${d.getDate()}`);
    weekMap.set(key, 0);
  }

  // 构建本月从 1 日到今天的标签与计数 Map
  const monthLabels = [];
  const monthMap = new Map();
  const daysInMonth = now.getDate();
  for (let d = 1; d <= daysInMonth; d++){
    monthLabels.push(String(d));
    const key = `${now.getFullYear()}-${now.getMonth()+1}-${d}`;
    monthMap.set(key, 0);
  }

  // 遍历所有行，按日期/小时累加计数
  for (const r of rows){
    const d = parseTime(r.time);
    if (!d) continue; // 解析失败跳过
    const key = `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`;
    // 如果是今天，累加到小时桶
    if (d >= today && d < new Date(today.getFullYear(), today.getMonth(), today.getDate()+1)){
      todayHourly[d.getHours()] += r.count;
    }
    // 本周/本月的 Map 中存在则累加
    if (weekMap.has(key)) weekMap.set(key, weekMap.get(key) + r.count);
    if (monthMap.has(key)) monthMap.set(key, monthMap.get(key) + r.count);
  }

  const weekValues = Array.from(weekMap.values());
  const monthValues = Array.from(monthMap.values());

  return {
    todayHourly: { labels: Array.from({length:24}, (_,i)=>String(i)), values: todayHourly },
    weekDaily: { labels: weekLabels, values: weekValues },
    monthDaily: { labels: monthLabels, values: monthValues }
  };
}

function getDefaultLogPath() {
  // 优先读取用户设置 noveler.logPath（如果有），否则使用默认路径
  // 设置支持：
  //  - ${workspaceFolder}/.noveler/record.log （占位符会替换为第一个 workspace 根路径）
  //  - 绝对路径：C:\\path\\to\\record.log
  //  - 相对路径：.noveler/record.log （相对于 workspace 根）
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return null;

  // 从设置读取路径字符串
  const config = vscode.workspace.getConfiguration('noveler');
  let configured = config.get('logPath');
  if (!configured) configured = '${workspaceFolder}/.noveler/record.log';

  // 如果包含 ${workspaceFolder} 占位符，替换为第一个 workspace 的路径
  const wsRoot = folders[0].uri.fsPath;
  if (typeof configured === 'string' && configured.indexOf('${workspaceFolder}') !== -1) {
    return configured.replace(/\$\{workspaceFolder\}/g, wsRoot);
  }

  // 如果是绝对路径，直接返回；否则把相对路径当作相对于工作区根
  try {
    if (path.isAbsolute(configured)) return configured;
  } catch (e) {
    // path.isAbsolute 在极少数环境可能抛错，忽略并继续当作相对路径处理
  }

  return path.join(wsRoot, configured);
}

function activate(context) {
  let panel = null;

  // 捕获未处理的 Promise 拒绝，便于在 Extension Host 中定位来源并打印到输出（防止静默失败）
  try {
    process.on('unhandledRejection', (reason, p) => {
      console.error('Unhandled Rejection at:', p, 'reason:', reason);
    });
  } catch (e) {
    // 在某些测试/受限环境中 process 可能不存在或不可写，忽略此错误并继续
    console.error('无法注册 unhandledRejection 处理器:', e);
  }

  const disposable = vscode.commands.registerCommand('noveler.showStats', function () {
    if (panel) {
      panel.reveal(vscode.ViewColumn.One);
      return;
    }

    panel = vscode.window.createWebviewPanel(
      'novelerStats',
      'Noveler 写作统计',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    const mediaPath = path.join(context.extensionPath, 'media');
    const webviewHtml = getWebviewContent(panel.webview);
    panel.webview.html = webviewHtml;

    const sendCurrentData = () => {
      const logPath = getDefaultLogPath();
      // 如果路径无效或文件不存在，向 Webview 发错误信息（用户可在界面看到）
      if (!logPath || !fs.existsSync(logPath)){
        panel.webview.postMessage({ type: 'error', message: '未找到日志文件: ' + (logPath || 'workspace 未打开') });
        return;
      }
      try {
        // 读取日志并解析为可视化数据结构，然后发给 Webview
        const text = fs.readFileSync(logPath, 'utf8');
        const parsed = parseLogText(text);
        panel.webview.postMessage({ type: 'data', payload: parsed });
      } catch (e) {
        // 读取或解析出错时告知 Webview
        panel.webview.postMessage({ type: 'error', message: String(e) });
      }
    };

    // initial send after short delay to ensure webview is ready
    setTimeout(sendCurrentData, 200);

    // 监听 record.log 的变化，文件被修改/创建/删除时刷新 Webview
    const logPath = getDefaultLogPath();
    let watcher = null;
    if (logPath) {
      try {
        const pattern = new vscode.RelativePattern(path.dirname(logPath), path.basename(logPath));
        watcher = vscode.workspace.createFileSystemWatcher(pattern);
        // 文件变更或创建时重新读取并发送数据
        watcher.onDidChange(() => sendCurrentData());
        watcher.onDidCreate(() => sendCurrentData());
        // 文件被删除时在 Webview 中显示错误
        watcher.onDidDelete(() => panel.webview.postMessage({type:'error', message:'日志已删除'}));
      } catch (e) {
        // 创建监听器失败（例如路径不合法或权限问题），记录并告知 Webview
        console.error('创建文件监听器失败:', e);
        panel.webview.postMessage({ type: 'error', message: '无法监听日志文件: ' + String(e) });
      }
    }

    panel.onDidDispose(() => {
      panel = null;
      if (watcher) watcher.dispose();
    }, null, context.subscriptions);
  });

  context.subscriptions.push(disposable);
}

function getWebviewContent(webview) {
  // Use CDN for Chart.js; simpler for prototype
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Noveler 写作统计</title>
  <style>
    :root {
      --primary-color: #007acc;
      --success-color: #28a745;
      --warning-color: #ff9f40;
      --error-color: #dc3545;
      --bg-color: var(--vscode-editor-background, #1e1e1e);
      --text-color: var(--vscode-editor-foreground, #d4d4d4);
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      padding: 20px;
      max-width: 1200px;
      margin: 0 auto;
      background: var(--bg-color);
      color: var(--text-color);
    }
    .header {
      text-align: center;
      margin-bottom: 2rem;
      padding-bottom: 1rem;
      border-bottom: 1px solid var(--vscode-panel-border, #3c3c3c);
    }
    .header h1 {
      margin: 0;
      font-size: 1.8rem;
      font-weight: 300;
    }
    #msg {
      text-align: center;
      color: var(--error-color);
      padding: 1rem;
      margin: 1rem 0;
      border-radius: 4px;
      background: rgba(220, 53, 69, 0.1);
      display: none;
    }
    #msg:not(:empty) {
      display: block;
    }
    .charts-container {
      display: flex;
      flex-direction: column;
      gap: 2rem;
      padding-bottom: 2rem;
    }
    .chart-container {
      background: var(--vscode-panel-background, #252526);
      border-radius: 8px;
      padding: 1.5rem;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
      height: 300px;
    }
    .chart-title {
      font-size: 1.2rem;
      margin-bottom: 1rem;
      padding-bottom: 0.5rem;
      border-bottom: 1px solid var(--vscode-panel-border, #3c3c3c);
      color: var(--vscode-panelTitle-activeForeground, #e7e7e7);
    }
    @media (max-width: 768px) {
      body { padding: 12px; }
      .chart-container { padding: 1rem; height: 250px; }
    }
  </style>
  <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
</head>
<body>
  <div class="header">
    <h1>Noveler 写作统计</h1>
  </div>
  <div id="msg"></div>

  <div class="charts-container">
    <div class="chart-container">
      <div class="chart-title">今日每小时写作量</div>
      <canvas id="todayChart"></canvas>
    </div>
    <div class="chart-container">
      <div class="chart-title">本周每日写作量</div>
      <canvas id="weekChart"></canvas>
    </div>
    <div class="chart-container">
      <div class="chart-title">本月每日写作量</div>
      <canvas id="monthChart"></canvas>
    </div>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    let todayChart, weekChart, monthChart;

    // Chart.js 全局配置
    Chart.defaults.color = getComputedStyle(document.body).getPropertyValue('--text-color');
    Chart.defaults.scale.grid.color = 'rgba(255, 255, 255, 0.1)';

    function createChartConfig(label, color) {
      return {
        type: 'bar',
        data: {
          labels: [],
          datasets: [{
            label,
            data: [],
            backgroundColor: color,
            borderColor: color.replace('0.6', '0.8'),
            borderWidth: 1,
            borderRadius: 4,
            maxBarThickness: 32
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          aspectRatio: 2,
          plugins: {
            legend: {
              display: false
            },
            tooltip: {
              enabled: true,
              backgroundColor: 'rgba(0, 0, 0, 0.8)',
              titleColor: '#fff',
              bodyColor: '#fff',
              padding: 12,
              displayColors: false,
              callbacks: {
                title: function(items) {
                  const item = items[0];
                  return item.label + (label === '每小时' ? ':00' : '日');
                },
                label: function(item) {
                  return '写作量: ' + item.raw;
                }
              }
            }
          },
          scales: {
            y: {
              beginAtZero: true,
              grid: {
                color: 'rgba(255, 255, 255, 0.08)',
                drawBorder: false
              },
              border: {
                display: false
              },
              ticks: {
                padding: 8,
                maxTicksLimit: 6,
                color: 'rgba(255, 255, 255, 0.6)'
              }
            },
            x: {
              grid: {
                display: false
              },
              border: {
                display: false
              },
              ticks: {
                padding: 8,
                color: 'rgba(255, 255, 255, 0.6)'
              }
            }
          }
        }
      };
    }

    function initCharts(){
      const chartHeight = 250;
      document.querySelectorAll('canvas').forEach(canvas => {
        canvas.height = chartHeight;
      });

      const tCtx = document.getElementById('todayChart').getContext('2d');
      const wCtx = document.getElementById('weekChart').getContext('2d');
      const mCtx = document.getElementById('monthChart').getContext('2d');

      todayChart = new Chart(tCtx, createChartConfig('每小时', 'rgba(0, 122, 204, 0.6)'));
      weekChart = new Chart(wCtx, createChartConfig('每日', 'rgba(40, 167, 69, 0.6)'));
      monthChart = new Chart(mCtx, createChartConfig('每日', 'rgba(255, 159, 64, 0.6)'));
    }

    function showMessage(msg){
      const msgEl = document.getElementById('msg');
      msgEl.textContent = msg || '';
      msgEl.style.display = msg ? 'block' : 'none';
    }

    window.addEventListener('message', event => {
      const msg = event.data;
      if (msg.type === 'error'){
        showMessage(msg.message);
        return;
      }
      if (msg.type === 'data'){
        showMessage('');
        const d = msg.payload || {};
        if (d.todayHourly){ todayChart.data.labels = d.todayHourly.labels; todayChart.data.datasets[0].data = d.todayHourly.values; todayChart.update(); }
        if (d.weekDaily){ weekChart.data.labels = d.weekDaily.labels; weekChart.data.datasets[0].data = d.weekDaily.values; weekChart.update(); }
        if (d.monthDaily){ monthChart.data.labels = d.monthDaily.labels; monthChart.data.datasets[0].data = d.monthDaily.values; monthChart.update(); }
      }
    });

    initCharts();
  </script>
</body>
</html>`;
}

exports.activate = activate;

function deactivate() {}
exports.deactivate = deactivate;``
