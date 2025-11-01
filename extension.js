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
      // 现在使用聚合方式读取同目录下所有 .log 文件并合并数据
      const logPath = getDefaultLogPath();
      if (!logPath) {
        panel.webview.postMessage({ type: 'error', message: '未配置或无法解析日志路径 (workspace 未打开?)' });
        return;
      }
      try {
        sendAggregatedData(panel, logPath, { dayOffsetDays: 0, weekOffsetDays: 0, monthOffsetMonths: 0 });
      } catch (e) {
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
  // 监听目录中所有 .log 文件的变化
  const pattern = new vscode.RelativePattern(path.dirname(logPath), '*.log');
  watcher = vscode.workspace.createFileSystemWatcher(pattern);
  // 文件变更/创建/删除时重新读取并发送数据（合并所有日志）
  watcher.onDidChange(() => sendCurrentData());
  watcher.onDidCreate(() => sendCurrentData());
  watcher.onDidDelete(() => sendCurrentData());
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
    
    // 接收来自 Webview 的消息（支持周和月的独立偏移控制）
    panel.webview.onDidReceiveMessage(msg => {
      const logPath = getDefaultLogPath();
      if (!logPath) {
        panel.webview.postMessage({ type: 'error', message: '未找到日志文件: ' + (logPath || 'workspace 未打开') });
        return;
      }
      if (!msg || msg.command !== 'range') return;
      
      // msg: { command: 'range', range: 'day'|'week'|'month', offset: number }
      if (msg.range === 'day') {
        const offset = msg.offset || 0;
        sendAggregatedData(panel, logPath, { dayOffsetDays: offset, weekOffsetDays: 0, monthOffsetMonths: 0 });
      } else if (msg.range === 'week') {
        const offset = msg.offset || 0;
        sendAggregatedData(panel, logPath, { dayOffsetDays: 0, weekOffsetDays: offset * 7, monthOffsetMonths: 0 });
      } else if (msg.range === 'month') {
        const offset = msg.offset || 0;
        sendAggregatedData(panel, logPath, { dayOffsetDays: 0, weekOffsetDays: 0, monthOffsetMonths: offset });
      }
    });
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
      padding-bottom: 1rem;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
      position: relative;
    }
    .chart-container.chart-canvas {
      height: 390px;
    }
    .chart-container.heatmap {
      height: auto;
      min-height: auto;
      padding-bottom: 1.5rem;
    }
    .chart-wrapper {
      width: 100%;
      height: 285px;
      position: relative;
      overflow: hidden;
    }
    .chart-container canvas {
      max-width: 100%;
      max-height: 100%;
      display: block;
    }
    /* 月度热力图网格 */
    .month-heatmap {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 8px;
      align-items: start;
    }
    .weekday-row {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 8px;
      margin-bottom: 8px;
      color: rgba(255,255,255,0.6);
      font-size: 0.9rem;
      text-align: center;
    }
    .weekday-cell {
      padding: 4px 0;
    }
    .month-day {
      aspect-ratio: 1 / 1;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 6px;
      background: rgba(255,255,255,0.02);
      color: var(--text-color);
      font-size: 0.85rem;
      cursor: default;
      user-select: none;
    }
    .month-day.today {
      box-shadow: 0 0 0 2px var(--warning-color);
    }
    .month-day.empty {
      background: transparent;
    }
    .month-day:hover {
      outline: 2px solid rgba(255,255,255,0.06);
    }
    .chart-title {
      font-size: 1.2rem;
      margin-bottom: 0.75rem;
      padding-bottom: 0.5rem;
      border-bottom: 1px solid var(--vscode-panel-border, #3c3c3c);
      color: var(--vscode-panelTitle-activeForeground, #e7e7e7);
    }
    .chart-controls {
      display: flex;
      gap: 8px;
      margin-bottom: 1.25rem;
      margin-top: 0.5rem;
      justify-content: flex-start;
    }
    .chart-controls button {
      background: var(--vscode-button-background, #0e639c);
      color: var(--vscode-button-foreground, #ffffff);
      border: none;
      padding: 6px 14px;
      border-radius: 4px;
      font-size: 0.85rem;
      cursor: pointer;
      transition: all 0.2s;
      font-weight: 500;
    }
    .chart-controls button:hover {
      background: var(--vscode-button-hoverBackground, #1177bb);
      transform: translateY(-1px);
    }
    .chart-controls button:active {
      background: var(--vscode-button-hoverBackground, #0d5a91);
      transform: translateY(0);
    }
    @media (max-width: 1024px) {
      .chart-container { padding: 1.25rem; }
    }
    @media (max-width: 768px) {
      body { padding: 12px; }
      .chart-container { padding: 1rem; }
      .chart-container.chart-canvas { height: 350px; }
      .chart-wrapper { height: 240px; }
      .chart-controls { flex-wrap: wrap; gap: 6px; }
      .chart-controls button { padding: 5px 12px; font-size: 0.8rem; }
    }
    @media (max-width: 500px) {
      body { padding: 8px; }
      .chart-container { padding: 0.75rem; }
      .chart-container.chart-canvas { height: 320px; }
      .chart-wrapper { height: 220px; }
      .chart-title { font-size: 1rem; }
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
    <div class="chart-container chart-canvas">
      <div class="chart-title" id="todayChartTitle">每小时写作量</div>
      <div class="chart-controls">
        <button id="dayPrevBtn">上一天</button>
        <button id="dayResetBtn">恢复当前</button>
        <button id="dayNextBtn">下一天</button>
      </div>
      <div class="chart-wrapper">
        <canvas id="todayChart"></canvas>
      </div>
    </div>
    <div class="chart-container chart-canvas">
      <div class="chart-title">每日写作量</div>
      <div class="chart-controls">
        <button id="weekPrevBtn">上一周</button>
        <button id="weekResetBtn">恢复当前</button>
        <button id="weekNextBtn">下一周</button>
      </div>
      <div class="chart-wrapper">
        <canvas id="weekChart"></canvas>
      </div>
    </div>
    <div class="chart-container heatmap">
      <div class="chart-title">月写作热力图</div>
      <div class="chart-controls">
        <button id="monthPrevBtn">上一月</button>
        <button id="monthResetBtn">恢复当前</button>
        <button id="monthNextBtn">下一月</button>
      </div>
      <div id="weekdayRow" class="weekday-row" aria-hidden="true"></div>
      <div id="monthHeatmap" class="month-heatmap" aria-label="月写作热力图"></div>
    </div>
  </div>

  <script>
  const vscode = acquireVsCodeApi();
  let todayChart, weekChart;
  let dayOffset = 0;   // 日偏移量：0=今天，1=昨天，-1=明天
  let weekOffset = 0;  // 周偏移量：0=当前周，1=上一周，-1=下一周
  let monthOffset = 0; // 月偏移量：0=当前月，1=上一月，-1=下一月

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
                color: 'rgba(255, 255, 255, 0.6)',
                autoSkip: true,
                maxRotation: 45,
                minRotation: 0
              }
            }
          }
        }
      };
    }

    function initCharts(){
      const tCtx = document.getElementById('todayChart').getContext('2d');
      const wCtx = document.getElementById('weekChart').getContext('2d');

      todayChart = new Chart(tCtx, createChartConfig('每小时', 'rgba(0, 122, 204, 0.6)'));
      weekChart = new Chart(wCtx, createChartConfig('每日', 'rgba(40, 167, 69, 0.6)'));
      
      // 窗口大小变化时重绘图表
      window.addEventListener('resize', () => {
        if (todayChart) todayChart.resize();
        if (weekChart) weekChart.resize();
      });
    }

    // 渲染月度热力图：接收 monthDaily = { labels: ['1','2',...], values: [...], info: { year, month } }
    function renderMonthHeatmap(monthDaily) {
      const container = document.getElementById('monthHeatmap');
      if (!container) return;
      container.innerHTML = '';
      // 渲染星期标题
      const weekdayRow = document.getElementById('weekdayRow');
      if (weekdayRow) {
        const weekdays = ['周日','周一','周二','周三','周四','周五','周六'];
        weekdayRow.innerHTML = '';
        for (let i = 0; i < 7; i++){
          const w = document.createElement('div');
          w.className = 'weekday-cell';
          w.textContent = weekdays[i];
          weekdayRow.appendChild(w);
        }
      }
      const info = monthDaily.info || {};
      const year = info.year || new Date().getFullYear();
      const month = info.month || (new Date().getMonth()+1);

      // 计算该月第一天的星期几 (0=Sun)
      const firstDay = new Date(year, month-1, 1);
      const startWeekday = firstDay.getDay();

      // 填充前置空格
      for (let i = 0; i < startWeekday; i++) {
        const el = document.createElement('div');
        el.className = 'month-day empty';
        container.appendChild(el);
      }

      const values = monthDaily.values || [];
      const labels = monthDaily.labels || [];
      const max = Math.max.apply(null, values.length ? values : [1]);

      const today = new Date();
      for (let i = 0; i < labels.length; i++) {
        const day = Number(labels[i]);
        const val = Number(values[i] || 0);
        const el = document.createElement('div');
        el.className = 'month-day';
        // 颜色映射：从浅到主色，使用 alpha 表示强度
        const ratio = max > 0 ? (val / max) : 0;
        const alpha = val > 0 ? (0.12 + 0.76 * ratio) : 0.03;
        const bg = val > 0 ? ('rgba(0,122,204,' + alpha.toFixed(2) + ')') : 'rgba(255,255,255,0.02)';
        el.style.background = bg;
        // 悬停仅显示写作量
        el.title = String(val);
        // 标记今天
        if (year === today.getFullYear() && month === (today.getMonth()+1) && day === today.getDate()) {
          el.className = 'month-day today';
        }
        el.textContent = String(day);
        container.appendChild(el);
      }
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
        if (d.todayHourly){ 
          todayChart.data.labels = d.todayHourly.labels; 
          todayChart.data.datasets[0].data = d.todayHourly.values;
          // 更新标题显示日期
          if (d.todayHourly.date) {
            document.getElementById('todayChartTitle').textContent = '每小时写作量 - ' + d.todayHourly.date;
          }
          todayChart.update(); 
        }
        if (d.weekDaily){ 
          weekChart.data.labels = d.weekDaily.labels; 
          weekChart.data.datasets[0].data = d.weekDaily.values;
          // 为周图表添加今日标记（当 weekOffset === 0 时）
          if (weekOffset === 0 && d.weekDaily.todayIndex !== undefined) {
            const todayIdx = d.weekDaily.todayIndex;
            weekChart.data.datasets[0].borderWidth = d.weekDaily.labels.map((_, i) => i === todayIdx ? 3 : 1);
            weekChart.data.datasets[0].borderColor = d.weekDaily.labels.map((_, i) => 
              i === todayIdx ? 'rgba(255, 160, 64, 0)' : 'rgba(40, 167, 69, 0.8)'
            );
          } else {
            weekChart.data.datasets[0].borderWidth = 1;
            weekChart.data.datasets[0].borderColor = 'rgba(40, 167, 69, 0.8)';
          }
          weekChart.update(); 
        }
        if (d.monthDaily){ renderMonthHeatmap(d.monthDaily); }
      }
    });

    initCharts();

    // 日图表控件事件
    document.getElementById('dayPrevBtn').addEventListener('click', () => {
      dayOffset++;
      vscode.postMessage({ command: 'range', range: 'day', offset: dayOffset });
    });
    document.getElementById('dayResetBtn').addEventListener('click', () => {
      dayOffset = 0;
      vscode.postMessage({ command: 'range', range: 'day', offset: dayOffset });
    });
    document.getElementById('dayNextBtn').addEventListener('click', () => {
      dayOffset--;
      vscode.postMessage({ command: 'range', range: 'day', offset: dayOffset });
    });

    // 周图表控件事件
    document.getElementById('weekPrevBtn').addEventListener('click', () => {
      weekOffset++;
      vscode.postMessage({ command: 'range', range: 'week', offset: weekOffset });
    });
    document.getElementById('weekResetBtn').addEventListener('click', () => {
      weekOffset = 0;
      vscode.postMessage({ command: 'range', range: 'week', offset: weekOffset });
    });
    document.getElementById('weekNextBtn').addEventListener('click', () => {
      weekOffset--;
      vscode.postMessage({ command: 'range', range: 'week', offset: weekOffset });
    });

    // 月热力图控件事件
    document.getElementById('monthPrevBtn').addEventListener('click', () => {
      monthOffset++;
      vscode.postMessage({ command: 'range', range: 'month', offset: monthOffset });
    });
    document.getElementById('monthResetBtn').addEventListener('click', () => {
      monthOffset = 0;
      vscode.postMessage({ command: 'range', range: 'month', offset: monthOffset });
    });
    document.getElementById('monthNextBtn').addEventListener('click', () => {
      monthOffset--;
      vscode.postMessage({ command: 'range', range: 'month', offset: monthOffset });
    });
  </script>
</body>
</html>`;
}

exports.activate = activate;

function deactivate() {}
exports.deactivate = deactivate;

// ---------- 新增：多文件读取与聚合逻辑 ----------
// 解析单个文件文本为 rows: [{ time: Date, count: Number }, ...]
function parseRowsFromText(text) {
  const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const rows = [];

  function parseTime(s){
    const t = String(s).replace(' ', 'T');
    const d = new Date(t);
    if (!isNaN(d)) return d;
    const d2 = new Date(t.replace(/-/g, '/'));
    return isNaN(d2) ? null : d2;
  }

  for (const line of lines) {
    const parts = line.split(',');
    if (parts.length < 2) continue;
    const timeStr = (parts[0]||'').trim();
    const countStr = (parts[1]||'0').trim();
    const d = parseTime(timeStr);
    if (!d) continue; // 跳过表头或无法解析的行
    const c = Number(countStr) || 0;
    rows.push({ time: d, count: c });
  }
  return rows;
}

// 读取同目录下所有 .log 文件并返回合并后的 rows
function readAllLogRows(logPath) {
  const dir = path.dirname(logPath);
  let files = [];
  try {
    files = fs.readdirSync(dir);
  } catch (e) {
    throw new Error('无法读取日志目录: ' + String(e));
  }
  const logFiles = files.filter(f => f.toLowerCase().endsWith('.log'));
  if (logFiles.length === 0) {
    // 如果没有 .log 文件，但 logPath 指向一个具体文件，尝试读取它
    if (fs.existsSync(logPath)) logFiles.push(path.basename(logPath));
    else throw new Error('日志目录中未找到任何 .log 文件');
  }

  const allRows = [];
  for (const f of logFiles) {
    try {
      const txt = fs.readFileSync(path.join(dir, f), 'utf8');
      const rows = parseRowsFromText(txt);
      allRows.push(...rows);
    } catch (e) {
      // 单个文件读取失败时记录但继续处理其它文件
      console.error('读取日志文件失败:', f, e);
    }
  }
  // 按时间排序，便于后续处理
  allRows.sort((a,b)=>a.time - b.time);
  return allRows;
}

// 根据 rows 计算三个数据集（todayHourly, weekDaily, monthDaily）
// dayOffsetDays: 0 -> 今天，1 -> 昨天，-1 -> 明天
// weekOffsetDays: 0 -> 包含今天的最近7天；7 -> 上一周（基于今天向前偏移7天）
// monthOffsetMonths: 0 -> 本月从1日到今天；1 -> 上一个月（整月）
function computeDatasetsFromRows(rows, opts = {}) {
  const now = new Date();
  const dayOffsetDays = opts.dayOffsetDays || 0;
  const weekOffsetDays = opts.weekOffsetDays || 0;
  const monthOffsetMonths = opts.monthOffsetMonths || 0;

  // todayHourly (基于日期偏移)
  const targetDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOffsetDays);
  const nextDay = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate()+1);
  const todayHourly = new Array(24).fill(0);
  for (const r of rows) {
    if (r.time >= targetDay && r.time < nextDay) {
      todayHourly[r.time.getHours()] += r.count;
    }
  }
  // 格式化日期为 "月.日" 格式
  const dateStr = `${targetDay.getMonth()+1}.${targetDay.getDate()}`;
  
  // 用于判断"今天"
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // weekDaily: 构建以 referenceDay 作为结尾的 7 天窗口
  const refWeekDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - weekOffsetDays);
  const weekLabels = [];
  const weekMap = new Map();
  const weekDates = [];
  let todayIndex = -1;
  const todayKey = `${today.getFullYear()}-${today.getMonth()+1}-${today.getDate()}`;
  
  for (let i = 6; i >= 0; i--) {
    const d = new Date(refWeekDay.getFullYear(), refWeekDay.getMonth(), refWeekDay.getDate() - i);
    const key = `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`;
    weekLabels.push(`${d.getMonth()+1}/${d.getDate()}`);
    weekMap.set(key, 0);
    weekDates.push(key);
    if (key === todayKey) todayIndex = 6 - i;
  }
  for (const r of rows) {
    const d = r.time;
    const key = `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`;
    if (weekMap.has(key)) weekMap.set(key, weekMap.get(key) + r.count);
  }
  const weekValues = Array.from(weekMap.values());

  // monthDaily: 基于 monthOffsetMonths 计算目标月份
  // 0 -> 当前月整月，1 -> 上一个月整月，-1 -> 下一个月整月
  let monthLabels = [];
  const monthMap = new Map();
  const targetMonth = new Date(now.getFullYear(), now.getMonth() - monthOffsetMonths, 1);
  const y = targetMonth.getFullYear();
  const m = targetMonth.getMonth();
  const days = new Date(y, m + 1, 0).getDate();
  
  for (let d = 1; d <= days; d++) {
    monthLabels.push(String(d));
    const key = `${y}-${m+1}-${d}`;
    monthMap.set(key, 0);
  }
  var monthInfo = { year: y, month: m+1 };
  for (const r of rows) {
    const d = r.time;
    const key = `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`;
    if (monthMap.has(key)) monthMap.set(key, monthMap.get(key) + r.count);
  }
  const monthValues = Array.from(monthMap.values());

  return {
    todayHourly: { labels: Array.from({length:24}, (_,i)=>String(i)), values: todayHourly, date: dateStr },
    weekDaily: { labels: weekLabels, values: weekValues, todayIndex: todayIndex },
    monthDaily: { labels: monthLabels, values: monthValues, info: monthInfo }
  };
}

// 统一入口：读取目录中所有日志并计算数据，发送到 webview
function sendAggregatedData(panel, logPath, opts) {
  const rows = readAllLogRows(logPath);
  const datasets = computeDatasetsFromRows(rows, opts);
  panel.webview.postMessage({ type: 'data', payload: datasets });
}
