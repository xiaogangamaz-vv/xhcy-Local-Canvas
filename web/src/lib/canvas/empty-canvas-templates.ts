import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

/**
 * 空画布连线模板补齐（ComfyReel 第二批泳道B）：在既有起手模板（分镜短片/电商套图，
 * project-templates.ts）之外新增五条现成连线。口径与既有模板一致：只建节点与连线，
 * 不自动生成，用户在配置节点手动确认才生成。
 * 节点 id 由 seed 派生：项目列表起手用默认 seed（确定性），往已有画布插入时调用方
 * 传唯一 seed（如时间戳）避免与已有节点撞 id。
 */

export type EmptyCanvasTemplateId = "one-line-image" | "image-to-motion" | "image-soundtrack" | "clips-to-film" | "from-document";

export const EMPTY_CANVAS_TEMPLATE_IDS: readonly EmptyCanvasTemplateId[] = ["one-line-image", "image-to-motion", "image-soundtrack", "clips-to-film", "from-document"];

/** 节点标题/预置提示词由调用方按当前语言传入，构造器不读 i18n，保持纯函数。 */
export type EmptyCanvasTemplateLabels = {
    ideaText: string;
    imageConfig: string;
    sourceImage: string;
    videoConfig: string;
    reverseText: string;
    audioConfig: string;
    /** 看图配乐降级说明：平台暂无音乐模型时写进音频配置提示词，明示这是配音/音效提示词草稿。 */
    soundtrackPrompt: string;
    clipGroup: string;
    clip: string;
    documentText: string;
};

export type EmptyCanvasTemplateBuild = { nodes: CanvasNodeData[]; connections: CanvasConnection[] };

function templateHash(text: string): string {
    let hash = 5381;
    for (let i = 0; i < text.length; i++) hash = (hash * 33 + text.charCodeAt(i)) | 0;
    return (hash >>> 0).toString(36);
}

export function deriveEmptyTemplateNodeId(templateId: EmptyCanvasTemplateId, role: string, index: number, seed: string = templateId): string {
    return `${role}-${templateHash(`${seed}\n${templateId}\n${role}\n${index}`)}`;
}

function node(templateId: EmptyCanvasTemplateId, seed: string, role: string, index: number, type: CanvasNodeType, title: string, x: number, y: number, metadata: CanvasNodeData["metadata"]): CanvasNodeData {
    const size = NODE_DEFAULT_SIZE[type];
    return { id: deriveEmptyTemplateNodeId(templateId, role, index, seed), type, title, position: { x, y }, width: size.width, height: size.height, metadata };
}

function link(templateId: EmptyCanvasTemplateId, seed: string, index: number, fromNodeId: string, toNodeId: string): CanvasConnection {
    return { id: `conn-${templateHash(`${seed}\n${templateId}\nconnection\n${index}`)}`, fromNodeId, toNodeId };
}

export function buildEmptyCanvasTemplate(templateId: EmptyCanvasTemplateId, labels: EmptyCanvasTemplateLabels, seed: string = templateId): EmptyCanvasTemplateBuild {
    switch (templateId) {
        case "one-line-image": {
            // 一句话出图：文本（写一句话）→ 配置（生图）。
            const text = node(templateId, seed, "text", 0, CanvasNodeType.Text, labels.ideaText, 80, 120, { content: "", status: "idle", fontSize: 14 });
            const config = node(templateId, seed, "config", 0, CanvasNodeType.Config, labels.imageConfig, 500, 120, { content: "", status: "idle", generationMode: "image" });
            return { nodes: [text, config], connections: [link(templateId, seed, 0, text.id, config.id)] };
        }
        case "image-to-motion": {
            // 图片动起来：图片（放图）→ 配置（生视频）。
            const image = node(templateId, seed, "image", 0, CanvasNodeType.Image, labels.sourceImage, 80, 120, { content: "", status: "idle" });
            const config = node(templateId, seed, "config", 0, CanvasNodeType.Config, labels.videoConfig, 500, 120, { content: "", status: "idle", generationMode: "video" });
            return { nodes: [image, config], connections: [link(templateId, seed, 0, image.id, config.id)] };
        }
        case "image-soundtrack": {
            // 看图配乐：图片 → 文本（反推氛围/配乐提示词）→ 配置（音频）。
            // 平台暂无音乐生成模型：音频配置只预置配音/音效提示词草稿并明示降级，
            // 不冒充音乐生成；音乐模型上线后同一连线即可改走音乐模式。
            const image = node(templateId, seed, "image", 0, CanvasNodeType.Image, labels.sourceImage, 80, 120, { content: "", status: "idle" });
            const text = node(templateId, seed, "text", 0, CanvasNodeType.Text, labels.reverseText, 500, 120, { content: "", status: "idle", fontSize: 14 });
            const config = node(templateId, seed, "config", 0, CanvasNodeType.Config, labels.audioConfig, 920, 120, { content: "", status: "idle", generationMode: "audio", prompt: labels.soundtrackPrompt });
            return { nodes: [image, text, config], connections: [link(templateId, seed, 0, image.id, text.id), link(templateId, seed, 1, text.id, config.id)] };
        }
        case "clips-to-film": {
            // 片段拼成片：组框 + 三个视频片段占位（成员带 groupId），拼片走既有底部时间线
            // 入口（左轨时间线按钮）；组节点不作连线目标，故不预置连线。
            const group = node(templateId, seed, "group", 0, CanvasNodeType.Group, labels.clipGroup, 80, 80, { status: "idle" });
            group.width = 1420;
            group.height = 380;
            const clips = [0, 1, 2].map((index) => node(templateId, seed, "video", index, CanvasNodeType.Video, `${labels.clip} ${index + 1}`, 120 + index * 460, 140, { content: "", status: "idle", groupId: group.id }));
            return { nodes: [group, ...clips], connections: [] };
        }
        case "from-document": {
            // 从文档开始：文本节点 + 其空状态「导入文本」入口（.txt/.md 本机解析，既有能力）。
            const text = node(templateId, seed, "text", 0, CanvasNodeType.Text, labels.documentText, 80, 120, { content: "", status: "idle", fontSize: 14 });
            return { nodes: [text], connections: [] };
        }
    }
}
