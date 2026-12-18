"""星火画布 Blender 桥接插件（最小可用版）。

把当前 3D 视口截图或当前帧渲染（白模帧）发送到星火画布，落为图片节点。

发送通道（探针结论，2026-12-18）：
- 直达：本机 canvas-agent 的 HTTP 工具端点 POST /api/tools
  （默认 http://127.0.0.1:17371），工具 canvas_create_node 建图片节点，
  图片以 data URL 放 metadata.content。鉴权头 x-canvas-agent-token，
  token 自动读 ~/.xhcy-canvas/canvas-agent.json（与 canvas-agent 同机），
  也可在插件偏好里手动填写覆盖。
- 前提：canvas-agent 正在运行，且画布网页已打开并连上 Agent
  （ops 由 Agent 转发给网页执行）。网页没开时 Agent 会回错误，
  插件把错误原文显示出来，不假装发送成功。
- 兜底：导出 PNG 到指定文件夹，再把文件拖进画布（或用画布上传）。
  这条路不依赖 Agent/网页状态。

边界（不承诺不存在的能力）：
- 只发送单张静态图（视口截图/单帧渲染），不做动画序列、深度/法线
  通道、相机参数同步，也不回写 Blender 场景。
- 图片以 data URL 内嵌进节点；超大图先按偏好里的最大边长缩小，
  避免把项目文件撑爆。原图文件仍保留在临时/导出路径。
"""

import base64
import json
import os
import tempfile
import urllib.error
import urllib.request

import bpy
from bpy.props import IntProperty, StringProperty
from bpy.types import AddonPreferences, Operator, Panel

bl_info = {
    "name": "星火画布桥接 (XHCY Canvas Bridge)",
    "author": "XHCY",
    "version": (0, 1, 0),
    "blender": (3, 6, 0),
    "location": "3D 视图 > 侧栏 (N) > 星火画布",
    "description": "把视口截图/渲染帧发送到星火画布图片节点",
    "category": "Import-Export",
}

DEFAULT_AGENT_URL = "http://127.0.0.1:17371"
AGENT_CONFIG_PATH = os.path.join(os.path.expanduser("~"), ".xhcy-canvas", "canvas-agent.json")


def _prefs(context):
    return context.preferences.addons[__name__].preferences


def read_agent_token(manual_token=""):
    """token 来源：偏好手动填写优先，否则读 canvas-agent 本地配置。读不到返回空串。"""
    if manual_token.strip():
        return manual_token.strip()
    try:
        with open(AGENT_CONFIG_PATH, "r", encoding="utf-8") as handle:
            config = json.load(handle)
        token = config.get("token", "")
        return token if isinstance(token, str) else ""
    except (OSError, ValueError):
        return ""


def build_create_node_payload(title, png_bytes, width, height):
    """组装 canvas_create_node 工具调用体（纯函数，可脱离 Blender 单测）。"""
    data_url = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")
    return {
        "name": "canvas_create_node",
        "input": {
            "nodeType": "image",
            "title": title,
            "width": width,
            "height": height,
            "metadata": {"content": data_url, "status": "success", "mimeType": "image/png"},
        },
    }


def send_to_canvas(agent_url, token, title, png_bytes, width, height, timeout=20):
    """POST 到 canvas-agent /api/tools。成功返回 (True, 说明)，失败返回 (False, 错误原文)。"""
    if not token:
        return False, "没找到 canvas-agent token：请先启动 canvas-agent，或在插件偏好里手动填写 token"
    payload = json.dumps(build_create_node_payload(title, png_bytes, width, height)).encode("utf-8")
    request = urllib.request.Request(
        agent_url.rstrip("/") + "/api/tools",
        data=payload,
        headers={"Content-Type": "application/json", "x-canvas-agent-token": token},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")[:500]
        return False, "canvas-agent 返回 HTTP %s：%s" % (error.code, detail)
    except (urllib.error.URLError, OSError) as error:
        return False, "连不上 canvas-agent（%s）：%s。请确认 Agent 已启动" % (agent_url, error)
    try:
        parsed = json.loads(body)
    except ValueError:
        return False, "canvas-agent 返回了无法解析的响应：%s" % body[:300]
    if parsed.get("ok"):
        return True, "已发送到画布（图片节点「%s」）" % title
    return False, "画布未接收：%s（画布网页是否已打开并连上 Agent？）" % parsed.get("error", body[:300])


def _downscale_png(png_path, max_dimension):
    """用 Blender 自带图像 API 把 PNG 长边压到 max_dimension 以内；不需要压缩时原样返回字节与尺寸。"""
    image = bpy.data.images.load(png_path)
    try:
        width, height = image.size
        longest = max(width, height)
        if longest > max_dimension > 0:
            scale = max_dimension / longest
            image.scale(max(1, round(width * scale)), max(1, round(height * scale)))
            image.filepath_raw = png_path
            image.file_format = "PNG"
            image.save()
            width, height = image.size
    finally:
        bpy.data.images.remove(image)
    with open(png_path, "rb") as handle:
        return handle.read(), width, height


def _capture_viewport_png(context, filepath):
    """截当前 3D 视口（opengl 渲染当前视图）到 PNG。"""
    scene = context.scene
    original_filepath = scene.render.filepath
    original_format = scene.render.image_settings.file_format
    try:
        scene.render.filepath = filepath
        scene.render.image_settings.file_format = "PNG"
        bpy.ops.render.opengl(write_still=True)
    finally:
        scene.render.filepath = original_filepath
        scene.render.image_settings.file_format = original_format
    return filepath if os.path.exists(filepath) else filepath + ".png"


def _render_frame_png(context, filepath):
    """按当前渲染设置渲染当前帧（白模帧需用户先把材质/渲染器调成白模，插件不改场景）。"""
    scene = context.scene
    original_filepath = scene.render.filepath
    original_format = scene.render.image_settings.file_format
    try:
        scene.render.filepath = filepath
        scene.render.image_settings.file_format = "PNG"
        bpy.ops.render.render(write_still=True)
    finally:
        scene.render.filepath = original_filepath
        scene.render.image_settings.file_format = original_format
    return filepath if os.path.exists(filepath) else filepath + ".png"


class XHCY_OT_send_to_canvas(Operator):
    """截图/渲染并发送到星火画布"""

    bl_idname = "xhcy.send_to_canvas"
    bl_label = "发送到星火画布"
    bl_options = {"REGISTER"}

    mode: StringProperty(default="viewport")  # viewport | render | export

    def execute(self, context):
        prefs = _prefs(context)
        stamp = context.scene.frame_current
        title = "Blender %s · 帧 %d" % ("视口" if self.mode == "viewport" else "渲染", stamp)
        tmpdir = tempfile.mkdtemp(prefix="xhcy-blender-")
        raw_path = os.path.join(tmpdir, "xhcy-frame.png")
        try:
            if self.mode == "render":
                png_path = _render_frame_png(context, raw_path)
            else:
                png_path = _capture_viewport_png(context, raw_path)
        except RuntimeError as error:
            self.report({"ERROR"}, "截图/渲染失败：%s" % error)
            return {"CANCELLED"}
        if not os.path.exists(png_path):
            self.report({"ERROR"}, "截图/渲染没有产出 PNG 文件：%s" % png_path)
            return {"CANCELLED"}

        if self.mode == "export":
            export_dir = bpy.path.abspath(prefs.export_dir) if prefs.export_dir else tmpdir
            os.makedirs(export_dir, exist_ok=True)
            target = os.path.join(export_dir, "xhcy-frame-%04d.png" % stamp)
            with open(png_path, "rb") as source, open(target, "wb") as sink:
                sink.write(source.read())
            self.report({"INFO"}, "已导出到 %s，把文件拖进画布即可" % target)
            return {"FINISHED"}

        png_bytes, width, height = _downscale_png(png_path, prefs.max_dimension)
        # 节点显示尺寸：按比例缩到画布常规图片节点宽度附近，不改图片数据本身。
        display_width = 512
        display_height = max(1, round(512 * height / max(1, width)))
        ok, message = send_to_canvas(
            prefs.agent_url or DEFAULT_AGENT_URL,
            read_agent_token(prefs.manual_token),
            title,
            png_bytes,
            display_width,
            display_height,
        )
        self.report({"INFO"} if ok else {"ERROR"}, message)
        return {"FINISHED"} if ok else {"CANCELLED"}


class XHCY_PT_panel(Panel):
    bl_label = "星火画布"
    bl_idname = "XHCY_PT_canvas_bridge"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "星火画布"

    def draw(self, context):
        layout = self.layout
        layout.label(text="发送当前画面到画布图片节点")
        operator = layout.operator("xhcy.send_to_canvas", text="截视口图并发送", icon="RESTRICT_RENDER_OFF")
        operator.mode = "viewport"
        operator = layout.operator("xhcy.send_to_canvas", text="渲染当前帧并发送", icon="RENDER_STILL")
        operator.mode = "render"
        layout.separator()
        operator = layout.operator("xhcy.send_to_canvas", text="仅导出 PNG 到文件夹", icon="EXPORT")
        operator.mode = "export"
        layout.label(text="直达需 canvas-agent 运行且画布网页已打开", icon="INFO")


class XHCY_AddonPreferences(AddonPreferences):
    bl_idname = __name__

    agent_url: StringProperty(
        name="canvas-agent 地址",
        description="本机 canvas-agent HTTP 地址",
        default=DEFAULT_AGENT_URL,
    )
    manual_token: StringProperty(
        name="手动 token（可选）",
        description="留空则自动读 ~/.xhcy-canvas/canvas-agent.json 里的 token",
        default="",
        subtype="PASSWORD",
    )
    export_dir: StringProperty(
        name="导出文件夹",
        description="「仅导出 PNG」模式的目标文件夹；留空用系统临时目录",
        default="",
        subtype="DIR_PATH",
    )
    max_dimension: IntProperty(
        name="发送图片最大边长 (px)",
        description="超过此边长的图发送前等比缩小，避免项目文件过大；0 表示不缩小",
        default=1920,
        min=0,
        max=8192,
    )

    def draw(self, context):
        layout = self.layout
        layout.prop(self, "agent_url")
        layout.prop(self, "manual_token")
        layout.prop(self, "export_dir")
        layout.prop(self, "max_dimension")
        layout.label(text="token 自动读取：%s" % AGENT_CONFIG_PATH, icon="INFO")


CLASSES = (XHCY_OT_send_to_canvas, XHCY_PT_panel, XHCY_AddonPreferences)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)


def unregister():
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)


if __name__ == "__main__":
    register()
