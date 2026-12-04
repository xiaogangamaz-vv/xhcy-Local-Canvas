# 字体（思源黑体 SC / Source Han Sans SC）

全站界面字体为 Adobe 思源黑体简体中文（Source Han Sans SC，SIL 开放字体许可
OFL 1.1，免费商用）。现在的加载顺序：

1. 本机已安装的思源黑体（globals.css 的 @font-face 经 local() 命中，零下载）；
2. 随应用打包分发的 **Noto Sans SC**——与思源黑体同一套字型设计（Adobe 与
   Google 联合开发、Google 侧命名），同为 SIL OFL 1.1。它经 npm 包
   `@fontsource/noto-sans-sc`（400/500/700 三个字重，main.tsx 引入）进入构建
   产物，装好依赖构建后即生效，不依赖本机字体、离线可用；
3. 两者都不可用时，按多层降级字体栈回退到系统黑体。

本目录是旧机制的遗留：早期曾计划把 woff2 字体文件放在这里随应用分发，但
GitHub 推送通道传不了二进制文件，该方案已废弃，**不需要再往本目录放任何
字体文件**。本文件仅作口径说明保留。
