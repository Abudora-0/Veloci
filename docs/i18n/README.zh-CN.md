<p align="center">
  <img src="../../docs/logo-dark.svg" width="280" alt="Veloci">
</p>

<h1 align="center">Veloci</h1>

<p align="center">Windows 下载管理器：视频、大文件和整个页面。</p>

<p align="center">
  <a href="https://velocii.vercel.app">网站</a> |
  <a href="https://velocii.vercel.app/download">下载</a> |
  <a href="https://velocii.vercel.app/docs">使用指南</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Windows-0078D6?style=flat-square&logo=windows11&logoColor=white" alt="">
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="">
</p>

<p align="center">
  <a href="../../README.md">English</a> |
  <a href="README.ur.md">اردو</a> |
  <a href="README.hi.md">हिन्दी</a> |
  <a href="README.es.md">Español</a> |
  <b>简体中文</b> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.pt-BR.md">Português</a>
</p>

粘贴链接，Veloci 就会下载文件。暂停或重启后会从原处继续。

## 能做什么

- 大文件最多使用 32 个连接。
- 可以选择视频清晰度，或只保留声音。
- 支持定时和代理。
- 提供 Chrome 和 Edge 扩展。
- 下载 Instagram、TikTok 和 X 的视频与图片。
- 视频上显示下载按钮，右键菜单中有 Download with Veloci。

## 工作原理

<p align="center">
  <img src="../../docs/how-it-works.svg" alt="Veloci: 工作原理">
</p>

1. 你粘贴链接，或从浏览器发送。
2. 基于 yt-dlp 的引擎找到文件并加入队列。
3. 大文件分成多个部分同时下载。

## 安装

[下载安装程序并运行](https://velocii.vercel.app/download)。安装程序没有代码签名，首次运行时 Windows SmartScreen 可能会提示。请选择**更多信息**，再选择**仍要运行**。

合并视频和声音需要 ffmpeg。受 DRM 保护的视频无法下载。

## 更多

- 这是简短版本。完整说明和编译方法请看[英文 README](../../README.md)。
- 欢迎报告问题和提出建议：[CONTRIBUTING](../../CONTRIBUTING.md)
- 许可证：[MIT](../../LICENSE)
