<p align="center">
  <img src="web/public/logo.svg" width="88" alt="星火画布">
</p>

<h1 align="center">星火画布</h1>

<p align="center">面向图片与视频创作的 AI 视觉创作工作台</p>

<p align="center">简体中文 | <a href="README.en.md">English</a></p>

---

## 这是什么

星火画布是一套跑在浏览器里的 AI 视觉创作工作台。它把自由画布、节点编排、图片与视频生成、参考图编辑、提示词库和素材库放在同一个界面里，让一次创作从头到尾不离开画布。

模型通过预置的 [ai.xhcyai.org](https://ai.xhcyai.org) 中转站接入：不用自己找渠道、不用填 Base URL，填入 API Key 就能用，Key 能用的模型会自动同步进画布。画布本身不代收费用、不记录你的密钥（Key 只保存在你浏览器本地）。

### 模型与价格：ai.xhcyai.org

星火画布预置 [ai.xhcyai.org](https://ai.xhcyai.org) 作为模型中转站。图片、视频、文本、音频模型都在同一个 Key 下，在 ai.xhcyai.org 创建 Key 后填进画布「配置」，模型列表自动同步，选模型即可生成，费用在 ai.xhcyai.org 账户里统一结算。

公开价格举例（以[模型广场](https://ai.xhcyai.org/models)实时公示为准）：

- Nano Banana 3：1K / 2K ¥0.16/张、4K ¥0.30/张、8K ¥0.40/张
- MAGI-2（1080p、原生带音频）：¥0.65/秒
- Kling 4.5 Preview：¥1.40/秒起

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
