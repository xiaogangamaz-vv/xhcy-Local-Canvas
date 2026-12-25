<p align="center">
  <img src="web/public/logo.svg" width="88" alt="星火画布">
</p>

<h1 align="center">星火画布</h1>

<p align="center">面向图片与视频创作的 AI 视觉创作工作台</p>

<p align="center">简体中文 | <a href="README.en.md">English</a></p>

<p align="center">
  <a href="https://github.com/xiaogangamaz-vv/xhcy-Local-Canvas/stargazers"><img src="https://img.shields.io/github/stars/xiaogangamaz-vv/xhcy-Local-Canvas?style=flat-square" alt="Stars"></a>
  <a href="https://github.com/xiaogangamaz-vv/xhcy-Local-Canvas/network/members"><img src="https://img.shields.io/github/forks/xiaogangamaz-vv/xhcy-Local-Canvas?style=flat-square" alt="Forks"></a>
  <a href="https://github.com/xiaogangamaz-vv/xhcy-Local-Canvas/commits/main"><img src="https://img.shields.io/github/last-commit/xiaogangamaz-vv/xhcy-Local-Canvas?style=flat-square" alt="Last commit"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-%E6%98%9F%E7%81%AB%E7%94%BB%E5%B8%83%E8%AE%B8%E5%8F%AF%E8%AF%81-blue?style=flat-square" alt="License: 星火画布许可证"></a>
</p>

---

## 这是什么

星火画布是一套跑在浏览器里的 AI 视觉创作工作台。它把自由画布、节点编排、图片与视频生成、参考图编辑、提示词库和素材库放在同一个界面里，让一次创作从头到尾不离开画布。

模型通过预置的 [ai.xhcyai.org](https://ai.xhcyai.org) 中转站接入：不用自己找渠道、不用填 Base URL，填入 API Key 就能用，Key 能用的模型会自动同步进画布。画布本身不代收费用、不记录你的密钥（Key 只保存在你浏览器本地）。

## 🧡 赞助与支持

<table><tr><td><a href="https://ai.xhcyai.org"><img src="https://ai.xhcyai.org/brand/xhcy-logo-512.png" width="56" alt="ai.xhcyai.org logo"></a></td><td><a href="https://ai.xhcyai.org"><strong>ai.xhcyai.org</strong></a></td></tr></table>

感谢 [ai.xhcyai.org](https://ai.xhcyai.org) 赞助了本项目！ai.xhcyai.org 是专注 AI 图片/视频生成的 API 中转站，星火画布已预置接入：打开配置填入 API Key 即可使用，模型列表自动同步，无需自己找渠道、不用填 Base URL。图片、视频、音频、文本模型一套接口通吃，按量付费、无月费（NB3 生图 ¥0.16/张起、MiniMax H3 视频低至 ¥0.06/秒，价格以[模型广场](https://ai.xhcyai.org/models)公示为准）。无需部署 GPU，直接在网站生图、生视频。通过[注册链接](https://ai.xhcyai.org)开通即可开用，费用在 ai.xhcyai.org 账户里统一结算。

优惠活动以 ai.xhcyai.org 站内公告为准。
<!-- 优惠活动占位：活动名称/折扣或赠额/适用模型/起止时间待确认后填入此处，确认前不写具体数字。 -->

## 主要能力

**画布**

- 自由画布，节点自由编排、连线、分组、框选、撤销重做、小地图、快捷键
- 生成结果沿连线自动成为下游节点的输入，串联成工作流
- 插件机制可扩展自定义节点类型

**图片**

- 文生图、多图参考改图、遮罩局部重绘
- 裁剪、切图、本地放大、AI 多角度、反推提示词

**视频**

- 文生视频、图生视频、首尾帧、多素材参考
- 任务续查（刷新后继续等待）、抽取首尾帧

**其他**

- 音频生成（TTS）
- 素材库、提示词库、生成记录
- 画布项目 zip 导入导出

## 快速开始

需要 Node 20 或以上。

```bash
cd web
npm install
npm run dev
```

打开 `http://localhost:3000`，进右上角「配置」，填入你在 [ai.xhcyai.org](https://ai.xhcyai.org) 创建的 API Key 就能开始生成（地址已预置，模型自动同步）。

也可以走 Docker：

```bash
docker compose up -d
```

## 接入模型

- 画布预置 [ai.xhcyai.org](https://ai.xhcyai.org) 中转站，配置只填 API Key，地址不用改
- 模型列表按 Key 可用范围自动同步，图片 / 视频 / 文本 / 音频模型在同一 Key 下
- 旧版本导入的其他渠道配置会停用归档保留，不参与生成

## 本地 Agent（可选）

`canvas-agent` 是一个本地服务，把画布桥接给 Codex / Claude Code，让外部 Agent 直接读画布、增删节点、触发生成。

不启动它也能正常生成，属于进阶用法。

## 目录结构

| 目录 | 用途 |
| --- | --- |
| `web/` | 前端应用（Vite + React + Ant Design + Tailwind） |
| `canvas-agent/` | 本地 Agent 服务，可选 |
| `canvas-proxy/` | 本地 CORS 转发，可选 |
| `plugins/` | 画布插件与插件 SDK |
| `docs/` | 使用与开发文档 |

## 数据存放

- 画布、配置、素材元数据：浏览器本地存储（IndexedDB / localStorage）
- 图片与视频的二进制：浏览器本地存储
- 没有服务端数据库。换设备请用项目 zip 导入导出

## 许可证

非商业免费，商业使用需授权，详见 [LICENSE](LICENSE)。个人学习、研究、自用（本地安装）和非营利使用可以免费使用和修改；将本项目用于商业产品、付费服务或经营活动前，请先发送邮件至 2829071970@qq.com 取得书面授权。本项目包含基于 MIT 协议授权的上游与第三方开源代码，其原始版权声明保留在 LICENSE 的附则中。此前以 MIT 发布的 v1.0.0 不受影响。
