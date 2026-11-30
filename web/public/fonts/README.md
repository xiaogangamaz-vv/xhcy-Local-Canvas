# 字体文件（思源黑体 SC / Source Han Sans SC）

全站界面字体为 Adobe 思源黑体简体中文（Source Han Sans SC，SIL 开放字体许可
OFL 1.1，免费商用）。加载顺序：本机已安装的思源黑体 → 本目录下的 woff2
字体文件 → 多层降级字体栈（Noto Sans SC、苹方、微软雅黑等系统黑体）。

如果你的电脑没有安装思源黑体，又想让随应用分发的字体生效，把下面三个
woff2 文件放到本目录即可（缺哪个字重，回退到相邻字重显示）：

- `SourceHanSansSC-Regular.woff2` — 常规 400
- `SourceHanSansSC-Medium.woff2` — 中粗 500
- `SourceHanSansSC-Bold.woff2` — 粗体 700

官方来源：Adobe Fonts 的 GitHub 发布页
https://github.com/adobe-fonts/source-han-sans/releases
（下载 `09_SourceHanSansSC.zip`，内含 `OTF/SimplifiedChinese/` 下各字重的
OTF 文件；官方只发布 OTF，woff2 由 OTF 无损转换得到，字形与度量不变。）

本仓库不直接收录字体二进制文件；没有字体文件时界面会自动按降级字体栈
显示，不影响使用。
