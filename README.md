# Noveler Log Viewer

Noveler Log Viewer 是一个用于可视化 Noveler 写作日志的 VS Code 扩展。通过读取日志文件并在 Webview 中展示图表，帮助用户直观了解每日、每周和每月的写作数据。

---

## 功能概述

- **实时日志解析**：支持 CSV 格式的日志文件，自动解析时间和计数。
- **多维度数据展示**：
  - 今日每小时写作量
  - 最近 7 天每日写作量
  - 本月每日写作量
- **动态更新**：监听日志文件的变化，自动刷新图表。
- **快捷键支持**：通过快捷键快速打开统计面板。

---

## 安装与使用

### 安装

1. **从 VSIX 文件安装**：
   - 下载最新版本的 `.vsix` 文件。
   - 在 VS Code 中，打开扩展视图，点击右上角的 `...` 菜单，选择 `Install from VSIX...`。
2. **从 Marketplace 安装**（如果已发布）：
   - 在 VS Code 的扩展视图中搜索 `Noveler Log Viewer` 并安装。

### 使用

1. **打开工作区**：确保日志文件位于工作区根目录下的 `.noveler/record.log`。
2. **运行命令**：
   - 打开命令面板（`Ctrl+Shift+P`），输入 `Noveler: Show Writing Stats` 并回车。
   - 或使用快捷键 `Ctrl+Shift+N` 快速打开统计面板。
3. **查看图表**：
   - 今日每小时写作量
   - 最近 7 天每日写作量
   - 本月每日写作量

---

## 日志文件格式

日志文件为 CSV 格式，第一行为表头，后续行为数据记录：

```
时间,计数
2025-10-31 19:11:12,42
```

- **时间**：建议格式为 `YYYY-MM-DD HH:mm:ss`。
- **计数**：为整数或小数，表示该时间点的写作量。

默认路径：`${workspaceFolder}/.noveler/record.log`。

---

## 开发与调试

1. **启动扩展开发主机**：
   - 在 VS Code 中按 `F5`，启动 Extension Development Host。
2. **调试 Webview**：
   - 在扩展宿主窗口中，选择 `帮助 -> 切换开发者工具`，查看 Webview 的日志输出。
3. **测试解析逻辑**：
   - 使用 `test_parse.js` 测试日志解析：
     ```bash
     node test_parse.js path/to/record.log
     ```

---

## 常见问题

### 日志文件未找到
- 确保日志文件位于工作区根目录下的 `.noveler/record.log`。
- 或在扩展设置中自定义日志路径。

### 图表未显示
- 检查网络连接，确保能访问 Chart.js 的 CDN。
- 或将 Chart.js 替换为本地文件。

### 时间解析失败
- 确保时间格式为 `YYYY-MM-DD HH:mm:ss`。
- 插件会尝试兼容其他格式（如 `T` 或 `/` 分隔符）。

---

## 许可证

本项目使用 [MIT 许可证](./LICENSE)。

---

## 贡献

欢迎提交 Issue 或 Pull Request！
