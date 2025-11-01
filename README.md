## Noveler Log Viewer (Noveler 写作统计)

> 一个用于把 Noveler 生成的日志（CSV 格式）可视化为图表的 VS Code 扩展。通过读取工作区下的日志文件并在 Webview 中用 Chart.js 实时展示当日逐小时、本周及本月的写作次数/计数。

---

## 主要功能

- 实时读取并解析 CSV 格式的 `record.log`（含表头 `时间,计数`）。
- 在 Webview 中使用 Chart.js 展示三组图表：当日每小时、最近 7 天每日、本月每日。
- 监听日志文件变更并自动更新视图。

## 日志文件格式

日志是 CSV，第一行为表头，后面每行为一条记录：

时间,计数
2025-10-31 19:11:12,42

- 时间字段建议格式：`YYYY-MM-DD HH:mm:ss`（插件内部也支持用 `T` 或 `/` 分隔以提高兼容性）。
- 计数字段为数字（允许正/负数），插件会按时间汇总加总。

默认读取路径：工作区根目录下 `.noveler/record.log`（插件会基于第一个打开的工作区根目录计算路径）。

如果没有找到文件，Webview 会提示错误信息，请确保已打开工作区且日志文件位于上述路径。

## 快速开始

1. 打开本仓库所在的文件夹为 VS Code 工作区（确保工作区已打开）。
2. 在命令面板（Ctrl+Shift+P）中运行命令：`Noveler: Show Writing Stats`。
3. 如果是开发/调试模式：按 F5 或使用 `Launch Extension` 配置启动扩展主机，然后在新的扩展开发窗口中执行命令。

## 在本地快速预览解析输出

仓库内包含 `test_parse.js`，可以用 Node.js 对任意 `record.log` 做快速解析并将结果以 JSON 打印：

PowerShell 示例：

```powershell
# 使用指定日志文件
node test_parse.js .\\record.log

# 或者传入完整路径
node test_parse.js C:\\path\\to\\record.log
```

输出为 JSON，包含三组数据：

- `todayHourly`：当日 0..23 小时的 labels 与 values。
- `weekDaily`：近 7 天（含今天）的 labels 与 values。
- `monthDaily`：本月从 1 日到今天的 labels 与 values。

## 开发与调试

- 在 VS Code 中按 F5（或运行 `Launch Extension` 配置）会打开一个 Extension Development Host，用以调试 Webview。当前仓库已包含 `.vscode/launch.json`。
- Webview 使用 Chart.js CDN（https://cdn.jsdelivr.net/npm/chart.js），调试时需要网络访问该 CDN，若需离线请替换为本地静态文件并在 `extension.js` 中调整引用。

## 文件说明

- `extension.js` - 扩展主入口，包含命令注册、文件监听、解析逻辑与 Webview HTML。
- `package.json` - 扩展清单（命令、激活事件等）。
- `test_parse.js` - 一个独立的 Node 脚本，用于命令行下解析并打印解析结果，方便调试。
- `record.log` - 示例/测试日志文件（示例数据）。

## 常见问题与排查

- 未找到日志：确认已打开正确工作区（第一个 workspace folder）且日志位于 `.noveler/record.log`，或者在工作区根放置 `record.log`（用于测试）。
- 时间无法解析：请确认时间格式为 `YYYY-MM-DD HH:mm:ss`，插件会尝试用 `T` 或将 `-` 替换为 `/` 做兼容解析，但仍建议使用标准格式。
- 图表不显示：检查是否有网络访问 Chart.js CDN，或打开开发者工具查看 Webview 控制台错误（在扩展宿主窗口中选择 “帮助: 切换开发者工具”）。

## 贡献

欢迎提交 Issue 或 PR。请尽量提供复现步骤与示例日志片段。

## 许可

MIT（如需其它许可，请在仓库中添加 LICENSE 文件并更新本节）。

---

如果你需要，我可以：

- 把 Chart.js 换成本地依赖以支持离线使用；
- 增加用户在设置中自定义日志路径的功能；
- 添加单元测试以验证解析逻辑的边界情况（空行、负值、时区等）。

告诉我你接下来想做哪一项，我可以继续实现。 
