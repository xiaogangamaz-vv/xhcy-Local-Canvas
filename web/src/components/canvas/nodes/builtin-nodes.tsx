import { Clapperboard, FileText, Group, Image as ImageIcon, Music2, Palette, Scissors, Settings2, User, Video } from "lucide-react";

import i18n from "@/i18n";

import { NODE_SPECS } from "@/constant/canvas";
import { registerNodeDefinitions } from "@/lib/canvas/node-registry";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { CanvasNodeDefinition, CanvasNodeResource } from "@/types/canvas-plugin";
import { AudioNodeContent } from "./audio-node-content";
import { CharacterNodeContent } from "./character-node-content";
import { Director3dNodeContent } from "./director3d-node-content";
import { GroupNodeContent } from "./group-node-content";
import { EmptyImageContent, ImageNodeContent } from "./image-node-content";
import { SequenceNodeContent } from "./sequence-node-card";
import { StyleNodeContent } from "./style-node-content";
import { TextContent } from "./text-node-content";
import { VideoNodeContent } from "./video-node-content";

// Extensible metadata for built-in nodes, reusing NODE_SPECS for size and initial metadata.
// Built-in renderers register through InternalContent like every other node type; the
// canvas-node skeleton only dispatches, it no longer owns a private renderer table.
function builtinResource(node: CanvasNodeData): CanvasNodeResource | null {
    if (node.type === CanvasNodeType.Image && node.metadata?.content) return { kind: "image", url: node.metadata.content };
    if (node.type === CanvasNodeType.Video && node.metadata?.content) return { kind: "video", url: node.metadata.content };
    if (node.type === CanvasNodeType.Audio && node.metadata?.content) return { kind: "audio", url: node.metadata.content };
    if (node.type === CanvasNodeType.Text && (node.metadata?.content || node.metadata?.prompt)) return { kind: "text", text: node.metadata.content || node.metadata.prompt };
    if (node.type === CanvasNodeType.Character && node.metadata?.content) return { kind: "image", url: node.metadata.content };
    return null;
}

const iconClass = "size-4";

const BUILTIN_DEFINITIONS: CanvasNodeDefinition[] = [
    { type: CanvasNodeType.Text, title: i18n.t("assets.kinds.text"), icon: <FileText className={iconClass} />, minimapColor: undefined, resource: builtinResource, InternalContent: TextContent },
    { type: CanvasNodeType.Image, title: i18n.t("assets.kinds.image"), icon: <ImageIcon className={iconClass} />, minimapColor: "#10b981", keepAspectRatio: (node: CanvasNodeData) => !node.metadata?.freeResize, resource: builtinResource, InternalContent: ImageNodeContent },
    { type: CanvasNodeType.Video, title: i18n.t("assets.kinds.video"), icon: <Video className={iconClass} />, minimapColor: "#f97316", keepAspectRatio: () => true, resource: builtinResource, InternalContent: VideoNodeContent },
    { type: CanvasNodeType.Audio, title: i18n.t("assets.kinds.audio"), icon: <Music2 className={iconClass} />, minimapColor: "#a855f7", resource: builtinResource, InternalContent: AudioNodeContent },
    // Config nodes are normally rendered by the host's renderNodeContent; EmptyImageContent is
    // only the registry fallback when no host renderer is supplied (unchanged from the old table).
    { type: CanvasNodeType.Config, title: i18n.t("canvas.configNode.title"), icon: <Settings2 className={iconClass} />, minimapColor: "#60a5fa", hasSourceHandle: false, InternalContent: EmptyImageContent },
    { type: CanvasNodeType.Group, title: i18n.t("canvas.node.group"), icon: <Group className={iconClass} />, minimapColor: "#94a3b8", InternalContent: GroupNodeContent },
    // 角色卡：点击/创建不自动开面板（hidePanel），点卡内「重新编辑」才经 openPanel 打开
    // 与图片节点同构的下方宽生图面板（useBuiltinPanel image + writeBackToSelf 回写角色图）。
    { type: CanvasNodeType.Character, title: i18n.t("canvas.nodeTypes.character"), icon: <User className={iconClass} />, minimapColor: "#eab308", hidePanel: true, useBuiltinPanel: { mode: "image" as const, writeBackToSelf: true }, resource: builtinResource, InternalContent: CharacterNodeContent },
    // 3D 导演台：卡内底条已有统计/截图/打开导演台，单击不落 image 生图面板（批2 D07/P42 错位修复）。
    { type: CanvasNodeType.Director3d, title: i18n.t("canvas.nodeTypes.director3d"), icon: <Clapperboard className={iconClass} />, minimapColor: "#f43f5e", hidePanel: true, InternalContent: Director3dNodeContent },
    // 风格节点：只输出风格（勾选/配色/调色定稿拼后缀），不产出资源、不开提示词面板；连线准入见 canvas-node-geometry。
    { type: CanvasNodeType.Style, title: i18n.t("canvas.nodeTypes.style"), icon: <Palette className={iconClass} />, minimapColor: "#d946ef", hidePanel: true, InternalContent: StyleNodeContent },
    // 智能剪辑节点：成片序列入口（封面/进度摘要 + 全屏编辑器），不产出资源、不开提示词面板；
    // 素材连入同步、作源拒绝的准入口径见 canvas-node-geometry。InternalContent 为兜底渲染，
    // 集成者经 renderNodeContent 直传 film + onOpenEditor（见 sequence-node-card 挂载说明）。
    { type: CanvasNodeType.Sequence, title: i18n.t("timeline4e.nodeTitle"), description: i18n.t("timeline4e.createDescription"), icon: <Scissors className={iconClass} />, minimapColor: "#0891b2", hidePanel: true, InternalContent: SequenceNodeContent },
].map((def) => {
    const spec = NODE_SPECS[def.type];
    return { ...def, title: spec.title, defaultSize: { width: spec.width, height: spec.height }, defaultMetadata: spec.metadata };
});

let registered = false;
export function registerBuiltinNodes() {
    if (registered) return;
    registered = true;
    registerNodeDefinitions(BUILTIN_DEFINITIONS, "builtin");
}
