<p align="center">
  <img src="web/public/logo.svg" width="88" alt="星火画布">
</p>

<h1 align="center">星火画布</h1>

<p align="center">面向图片与视频创作的 AI 视觉创作工作台</p>

---

## 这是什么

星火画布是一套跑在浏览器里的 AI 视觉创作工作台。它把自由画布、节点编排、图片与视频生成、参考图编辑、提示词库和素材库放在同一个界面里，让一次创作从头到尾不离开画布。

模型由使用者自己接入（自带 Base URL 与 API Key），画布本身不代收费用、不记录你的密钥。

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
- 画布项目 zip 导入导出、WebDAV 跨设备同步

## 快速开始

需要 Node 20 或以上。

```bash
cd web
npm install
npm run dev
```

打开 `http://localhost:3000`，进右上角「配置」，填入自己的 Base URL 和 API Key 就能开始生成。

也可以走 Docker：

```bash
docker compose up -d
```

## 接入模型

- 多渠道路由，每个渠道单独填 Base URL 与 API Key
- 支持 OpenAI、OpenAI 兼容（chat/completions）、Gemini 三种协议
- 模型列表可从渠道拉取，也可以手动填写任意模型名
- 每个模型可单独标注能力：图片 / 视频 / 文本 / 音频
- 遇到非标准接口，可为单个模型编写调用脚本自行适配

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
- 没有服务端数据库。换设备请用 WebDAV 同步，或用项目 zip 导入导出

## 许可证

MIT。本项目包含基于 MIT 协议授权的第三方开源代码，原始版权声明保留在 [LICENSE](LICENSE) 中。
