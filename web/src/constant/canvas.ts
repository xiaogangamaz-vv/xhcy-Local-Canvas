import i18n from "@/i18n";
import { CanvasNodeType } from "@/types/canvas";
import type { CanvasNodeMetadata } from "@/types/canvas";
import { getNodeSpec as getRegistryNodeSpec } from "@/lib/canvas/node-registry";

type CanvasNodeSpec = {
    width: number;
    height: number;
    title: string;
    metadata?: CanvasNodeMetadata;
};

export const NODE_DEFAULT_SIZE = {
    [CanvasNodeType.Image]: { width: 340, height: 240, get title() { return i18n.t("canvas.nodeTypes.image"); } },
    [CanvasNodeType.Text]: { width: 340, height: 240, get title() { return i18n.t("canvas.nodeTypes.text"); } },
    [CanvasNodeType.Config]: { width: 340, height: 240, get title() { return i18n.t("canvas.nodeTypes.config"); } },
    [CanvasNodeType.Video]: { width: 420, height: 236, get title() { return i18n.t("canvas.nodeTypes.video"); } },
    [CanvasNodeType.Audio]: { width: 340, height: 220, get title() { return i18n.t("canvas.nodeTypes.audio"); } },
    [CanvasNodeType.Group]: { width: 760, height: 480, get title() { return i18n.t("canvas.nodeTypes.group"); } },
    [CanvasNodeType.Character]: { width: 420, height: 640, get title() { return i18n.t("canvas.nodeTypes.character"); } },
    [CanvasNodeType.Director3d]: { width: 480, height: 360, get title() { return i18n.t("canvas.nodeTypes.director3d"); } },
    [CanvasNodeType.Style]: { width: 340, height: 440, get title() { return i18n.t("canvas.nodeTypes.style"); } },
    [CanvasNodeType.Sequence]: { width: 360, height: 300, get title() { return i18n.t("timeline4e.nodeTitle"); } },
} satisfies Record<CanvasNodeType, { width: number; height: number; title: string }>;

export const NODE_SPECS = {
    [CanvasNodeType.Image]: {
        width: 340, height: 240, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Image].title; },
        metadata: { content: "", status: "idle" },
    },
    [CanvasNodeType.Text]: {
        width: 340, height: 240, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Text].title; },
        metadata: { content: "", status: "idle", fontSize: 14 },
    },
    [CanvasNodeType.Config]: {
        width: 340, height: 240, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Config].title; },
        metadata: { content: "", status: "idle", generationMode: "image" },
    },
    [CanvasNodeType.Video]: {
        width: 420, height: 236, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Video].title; },
        metadata: { content: "", status: "idle" },
    },
    [CanvasNodeType.Audio]: {
        width: 340, height: 220, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Audio].title; },
        metadata: { content: "", status: "idle" },
    },
    [CanvasNodeType.Group]: {
        width: 760, height: 480, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Group].title; },
        metadata: { status: "idle" },
    },
    [CanvasNodeType.Character]: {
        width: 420, height: 640, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Character].title; },
        metadata: { content: "", prompt: "", status: "idle" },
    },
    [CanvasNodeType.Director3d]: {
        width: 480, height: 360, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Director3d].title; },
        metadata: { status: "idle" },
    },
    [CanvasNodeType.Style]: {
        width: 340, height: 440, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Style].title; },
        metadata: { status: "idle", directorSelections: [] },
    },
    // 智能剪辑节点：成片序列的画布入口（封面/进度摘要 + 打开全屏编辑器），编辑数据在项目 sequence 字段，不落节点 metadata。
    [CanvasNodeType.Sequence]: {
        width: 360, height: 300, get title() { return NODE_DEFAULT_SIZE[CanvasNodeType.Sequence].title; },
        metadata: { status: "idle" },
    },
} satisfies Record<CanvasNodeType, CanvasNodeSpec>;

// Return built-in specs directly and resolve plugin types from the registry.
export function getNodeSpec(type: string) {
    if ((Object.values(CanvasNodeType) as string[]).includes(type)) return NODE_SPECS[type as CanvasNodeType];
    const spec = getRegistryNodeSpec(type);
    return { width: spec.width, height: spec.height, title: spec.title, metadata: spec.metadata };
}
