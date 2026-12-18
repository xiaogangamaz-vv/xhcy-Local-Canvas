# 星火画布 Blender 桥接插件

把 Blender 当前 3D 视口截图或当前帧渲染发送到星火画布，落为图片节点（白模参考图工作流）。

## 安装

1. 把 `xhcy_canvas_bridge` 文件夹打包成 zip（或直接用本目录下的文件夹），在 Blender 里打开
   `编辑 > 偏好设置 > 插件 > 安装…`，选择 zip 并启用「星火画布桥接 (XHCY Canvas Bridge)」。
   也可以把文件夹复制到 Blender 的 addons 目录后在插件列表里启用。
2. 要求 Blender 3.6+。

## 使用

1. 先启动本机 **canvas-agent**，并在浏览器打开**星火画布**页面（Agent 与网页需已连接）。
2. 在 Blender 3D 视图按 `N` 打开侧栏，切到「星火画布」页签：
   - **截视口图并发送**：截当前视口画面（所见即所得，含当前着色模式）；
   - **渲染当前帧并发送**：按当前渲染设置渲染当前帧。要白模效果，先把渲染器/材质覆盖调成白模，插件不改你的场景；
   - **仅导出 PNG 到文件夹**：不走 Agent，导出后把文件拖进画布即可（兜底路径）。
3. 发送成功后画布上会出现图片节点「Blender 视口/渲染 · 帧 N」；失败时 Blender 底部会显示错误原文
   （常见：Agent 没启动、画布网页没打开、token 对不上）。

## 偏好设置

插件偏好里可改：

- **canvas-agent 地址**：默认 `http://127.0.0.1:17371`。
- **手动 token**：留空时自动读 `~/.xhcy-canvas/canvas-agent.json` 里的 `token`
  （canvas-agent 与 Blender 同机时零配置）；Agent 在别的机器/配置目录时手动填。
- **导出文件夹**：「仅导出 PNG」的目标目录。
- **发送图片最大边长**：默认 1920px，超限等比缩小后再发送，避免项目文件过大；0 为不缩小。

## 原理与边界

- 直达通道：`POST {agent}/api/tools`，工具 `canvas_create_node`，图片以 data URL 内嵌为图片节点，
  鉴权头 `x-canvas-agent-token`。ops 由 canvas-agent 转发给已打开的画布网页执行，
  所以**画布网页必须开着**；没开时 Agent 回错误，插件原样显示，不假装成功。
- 只发送单张静态图：不做动画序列、深度/法线通道、相机参数同步，也不回写 Blender 场景。
- 图片内嵌进画布项目（data URL），大图先按最大边长缩小；需要原图时用「仅导出 PNG」再拖入。

---

## English summary

Blender addon that sends the current 3D viewport screenshot or a single rendered frame
to the XHCY canvas as an image node. It posts to the local canvas-agent HTTP tool endpoint
(`POST /api/tools`, tool `canvas_create_node`, header `x-canvas-agent-token`; token auto-read
from `~/.xhcy-canvas/canvas-agent.json`). Requirements: canvas-agent running and the canvas
web page open/connected — otherwise the agent error is shown verbatim in Blender.
Fallback: export PNG to a folder and drag it into the canvas. Single still image only;
no animation, depth/normal passes, or camera sync. Blender 3.6+.
