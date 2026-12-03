/**
 * 起手模板（G3）：项目列表页的预置画布骨架。模板是代码内建的确定性构造器——
 * 同一个模板构造两次得到逐字相同的结果（节点 id 由「模板+角色+序号」按仓库既有
 * 确定性口径派生：canvas-agent 的 deriveCreateId 是 sha256(seed\nrole\nindex)，
 * web 侧无同步 sha256，沿用 storyboard/input-fingerprint 的 djb2 同算法实现）。
 * 不做用户自定义模板系统。江南古镇模板复用 M1 一句话入口同口径：不预置节点，
 * 只带一条待发消息，项目打开后由 Agent 按 scene-building 技能起手。
 */

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import type { StoryboardMirror } from "./storyboard-mirror";

export type ProjectTemplateId = "blank" | "storyboard-short" | "ecommerce-set" | "jiangnan-town";

export const PROJECT_TEMPLATE_IDS: readonly ProjectTemplateId[] = ["blank", "storyboard-short", "ecommerce-set", "jiangnan-town"];

/** 江南古镇模板的固定待发消息（与 M1 一句话入口同口径，原先写在项目列表页，现收归模板构造器单一出处）。 */
export const JIANGNAN_TOWN_TEMPLATE_MESSAGE = "请用 scene-building 技能为我搭建一个江南古镇场景：先确认氛围，再建结构、生成主全景和各分区。";

/** 节点标题文案由调用方（页面）按当前语言传入，构造器本身不读 i18n，保持纯函数。 */
export type ProjectTemplateLabels = {
    script: string;
    storyboardBoard: string;
    config: string;
    productImage: string;
    sellingPoints: string;
};

export type ProjectTemplateBuild = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    /** 项目打开后给 Agent 的首条待发消息（江南古镇模板用，其余模板无）。 */
    pendingAgentMessage?: string;
};

/** djb2（与 storyboard-postprocess 的内容指纹同算法）。 */
function templateHash(text: string): string {
    let hash = 5381;
    for (let i = 0; i < text.length; i++) hash = (hash * 33 + text.charCodeAt(i)) | 0;
    return (hash >>> 0).toString(36);
}

/** 确定性节点 id：同模板同角色同序号永远派生同一个 id（deriveCreateId 的 web 侧同构）。 */
export function deriveTemplateNodeId(templateId: ProjectTemplateId, role: string, index: number): string {
    return `${role}-${templateHash(`${templateId}\n${role}\n${index}`)}`;
}

function templateConnectionId(templateId: ProjectTemplateId, index: number): string {
    return `conn-${templateHash(`${templateId}\nconnection\n${index}`)}`;
}

function node(templateId: ProjectTemplateId, role: string, index: number, type: CanvasNodeType, title: string, x: number, y: number, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    const size = NODE_DEFAULT_SIZE[type];
    return { id: deriveTemplateNodeId(templateId, role, index), type, title, position: { x, y }, width: size.width, height: size.height, metadata };
}

function link(templateId: ProjectTemplateId, index: number, fromNodeId: string, toNodeId: string): CanvasConnection {
    return { id: templateConnectionId(templateId, index), fromNodeId, toNodeId };
}

/** 空分镜镜像（与 storyboard-stage-panel 新建分镜表时 postprocess 的空起步同形态）。 */
const emptyStoryboardMirror = (): StoryboardMirror => ({ version: 1, step: 0, confirmedSteps: [], shots: [] });

/**
 * 构造一个模板的预置画布内容（纯函数）。空白模板即现状（无节点无连线）；
 * 连线全部按连线准入的合法方向预置（文本/图片 → 配置，分镜表居中承接剧本）。
 */
export function buildProjectTemplate(templateId: ProjectTemplateId, labels: ProjectTemplateLabels): ProjectTemplateBuild {
    switch (templateId) {
        case "blank":
            return { nodes: [], connections: [] };
        case "jiangnan-town":
            return { nodes: [], connections: [], pendingAgentMessage: JIANGNAN_TOWN_TEMPLATE_MESSAGE };
        case "storyboard-short": {
            const script = node(templateId, "text", 0, CanvasNodeType.Text, labels.script, 80, 120, { content: "", status: "idle", fontSize: 14 });
            const board = node(templateId, "text", 1, CanvasNodeType.Text, labels.storyboardBoard, 500, 120, { content: "", status: "idle", fontSize: 14, storyboard: emptyStoryboardMirror() });
            const config = node(templateId, "config", 0, CanvasNodeType.Config, labels.config, 920, 120, { content: "", status: "idle", generationMode: "image" });
            return { nodes: [script, board, config], connections: [link(templateId, 0, script.id, board.id), link(templateId, 1, board.id, config.id)] };
        }
        case "ecommerce-set": {
            const product = node(templateId, "image", 0, CanvasNodeType.Image, labels.productImage, 80, 120, { content: "", status: "idle" });
            const selling = node(templateId, "text", 0, CanvasNodeType.Text, labels.sellingPoints, 500, 120, { content: "", status: "idle", fontSize: 14 });
            const config = node(templateId, "config", 0, CanvasNodeType.Config, labels.config, 920, 120, { content: "", status: "idle", generationMode: "image" });
            return { nodes: [product, selling, config], connections: [link(templateId, 0, product.id, config.id), link(templateId, 1, selling.id, config.id)] };
        }
    }
}
