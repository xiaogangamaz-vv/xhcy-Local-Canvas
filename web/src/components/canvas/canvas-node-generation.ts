import type { AiTextMessage } from "@/services/api/image";
import i18n from "@/i18n";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { getGenerationResourceNodes, getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { buildDirectorPrompt, buildDirectorStyleLabel, sanitizeDirectorSelections, type DirectorSelection } from "@/lib/canvas/director-presets";
import { buildStyleExtrasSuffix, getStyleGradingPreset, sanitizeStylePalette } from "@/lib/canvas/style-palette";
import { buildReferenceRoleManifest, orderReferenceItems, sanitizeReferenceOrder, sanitizeReferenceRoles } from "@/lib/canvas/reference-roles";
import { CONFIG_REFERENCE_PATTERN } from "@/lib/canvas/reference-usage";

export type NodeGenerationContext = {
    prompt: string;
    referenceImages: ReferenceImage[];
    referenceVideos: ReferenceVideo[];
    referenceAudios: ReferenceAudio[];
    textCount: number;
    imageCount: number;
    videoCount: number;
    audioCount: number;
    /** 本次定稿实际拼上了导演后缀时的风格短标签（预设名拼接）；未拼后缀时不存在。派发方据此给结果节点记来源。 */
    directorLabel?: string;
};

type NodeGenerationResourceInput = {
    nodeId: string;
    type: "text" | "image" | "video" | "audio";
    title: string;
    text?: string;
    image?: ReferenceImage;
    video?: ReferenceVideo;
    audio?: ReferenceAudio;
};

type NodeGenerationGroupInput = {
    nodeId: string;
    type: "group";
    title: string;
    children: NodeGenerationResourceInput[];
};

export type NodeGenerationInput = NodeGenerationResourceInput | NodeGenerationGroupInput;

export function buildNodeGenerationContext(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], prompt: string): NodeGenerationContext {
    const inputs = buildNodeGenerationInputs(nodeId, nodes, connections);
    const sourceNode = nodes.find((node) => node.id === nodeId);
    if (sourceNode?.type === CanvasNodeType.Config && Boolean(sourceNode.metadata?.composerContent?.trim())) {
        const composerContext = buildComposerGenerationContext(inputs, prompt);
        // @ 路径的参考图顺序由提及顺序决定，与持久化顺序冲突时以提及为准（honorOrder=false），角色清单仍按最终顺序生成。
        if (composerContext) return appendDirectorSuffix(applyReferenceAnnotation(composerContext, sourceNode, nodes, false), sourceNode, nodes, connections);
    }

    const resourceInputs = flattenGenerationInputs(inputs);
    let textIndex = 0;
    const upstreamText = resourceInputs.flatMap((input) => (input.text ? [textBlock(generationLabel("text", textIndex++), input.text)] : [])).join("\n\n");
    const referenceImages = resourceInputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    const referenceVideos = resourceInputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const referenceAudios = resourceInputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));

    return appendDirectorSuffix(
        applyReferenceAnnotation(
            {
                prompt: upstreamText ? `${prompt}\n\n${upstreamText}` : prompt,
                referenceImages,
                referenceVideos,
                referenceAudios,
                textCount: resourceInputs.filter((input) => input.type === "text").length,
                imageCount: referenceImages.length,
                videoCount: referenceVideos.length,
                audioCount: referenceAudios.length,
            },
            sourceNode,
            nodes,
            true,
        ),
        sourceNode,
        nodes,
        connections,
    );
}

// 参考图角色标注的唯一消费点：与导演后缀同口径，只认配置节点自身 metadata 的结构化字段，定稿时才生效。
// honorOrder=true（标准路径）按 referenceOrder 重排参考图片/视频/音频（同一份顺序列表，各类内按其相对序；
// 文本不纳入重排）；false（@ 路径）顺序以提及为准、不重排。角色清单只针对图片，按重排后的最终顺序编号
// 拼到提示词末尾（导演后缀再拼在其后）；无任何标注且顺序无变化时原样返回，
// 保证未标注节点的上下文与未引入本功能时逐字节一致。
function applyReferenceAnnotation(context: NodeGenerationContext, sourceNode: CanvasNodeData | undefined, nodes: CanvasNodeData[], honorOrder: boolean): NodeGenerationContext {
    if (sourceNode?.type !== CanvasNodeType.Config) return context;
    if (!context.referenceImages.length && !context.referenceVideos.length && !context.referenceAudios.length) return context;
    const validIds = new Set(nodes.map((node) => node.id));
    const roles = sanitizeReferenceRoles(sourceNode.metadata?.referenceRoles, validIds);
    const order = sanitizeReferenceOrder(sourceNode.metadata?.referenceOrder, validIds);
    const referenceImages = honorOrder && context.referenceImages.length ? orderReferenceItems(context.referenceImages, order) : context.referenceImages;
    const referenceVideos = honorOrder && context.referenceVideos.length ? orderReferenceItems(context.referenceVideos, order) : context.referenceVideos;
    const referenceAudios = honorOrder && context.referenceAudios.length ? orderReferenceItems(context.referenceAudios, order) : context.referenceAudios;
    const manifest = buildReferenceRoleManifest(referenceImages, roles, i18n.language?.startsWith("en") ? "en" : "zh");
    if (!manifest && referenceImages === context.referenceImages && referenceVideos === context.referenceVideos && referenceAudios === context.referenceAudios) return context;
    return { ...context, referenceImages, referenceVideos, referenceAudios, prompt: manifest ? (context.prompt ? `${context.prompt}\n\n${manifest}` : manifest) : context.prompt };
}

// 导演/风格后缀的唯一拼装点：纯文本路径与 composer/@ 路径定稿后都汇合到这里，只拼一次。
// 勾选来源两处、同数据结构：配置节点自身的导演选择器 + 直连到生成节点的独立风格节点；
// 合并顺序为「配置自有在前、风格节点按连线顺序在后」，同维度后者覆盖（buildDirectorPrompt 既有口径），
// 自建配色/调色分级同理取最后一个有定义的。非配置的生成节点（图片/视频/音频/文本）只认连入的风格节点，
// 它自身 metadata 里的勾选字段不生效（与旧口径一致，防结果节点留痕字段误触发）。
// 正文已以该后缀结尾时不重复拼（防二次定稿叠加）；无任何风格输入时原样返回，定稿逐字节不变。
// 语言口径与旧节点面板一致：英文界面用英文后缀，其余用中文。
function appendDirectorSuffix(context: NodeGenerationContext, sourceNode: CanvasNodeData | undefined, nodes: CanvasNodeData[], connections: CanvasConnection[]): NodeGenerationContext {
    if (!sourceNode) return context;
    const styleNodes = connections
        .filter((connection) => connection.toNodeId === sourceNode.id)
        .map((connection) => nodes.find((node) => node.id === connection.fromNodeId))
        .filter((node): node is CanvasNodeData => node?.type === CanvasNodeType.Style);
    const ownSelections = sourceNode.type === CanvasNodeType.Config ? sanitizeDirectorSelections(sourceNode.metadata?.directorSelections) : [];
    const selections: DirectorSelection[] = [...ownSelections, ...styleNodes.flatMap((node) => sanitizeDirectorSelections(node.metadata?.directorSelections))];
    let palette = sourceNode.type === CanvasNodeType.Config ? sanitizeStylePalette(sourceNode.metadata?.stylePalette) : [];
    let gradingId: unknown = sourceNode.type === CanvasNodeType.Config ? sourceNode.metadata?.styleGrading : undefined;
    for (const node of styleNodes) {
        const nodePalette = sanitizeStylePalette(node.metadata?.stylePalette);
        if (nodePalette.length) palette = nodePalette;
        if (getStyleGradingPreset(node.metadata?.styleGrading)) gradingId = node.metadata?.styleGrading;
    }
    if (!selections.length && !palette.length && !getStyleGradingPreset(gradingId)) return context;
    const en = i18n.language?.startsWith("en") ?? false;
    const built = buildDirectorPrompt(selections);
    const directorSuffix = (en ? built.promptEn : built.promptZh) || "";
    const extrasSuffix = buildStyleExtrasSuffix(palette, gradingId, en ? "en" : "zh");
    const suffix = [directorSuffix, extrasSuffix].filter(Boolean).join(en ? "; " : "；");
    if (!suffix) return context;
    const body = context.prompt.replace(/\s+$/, "");
    const prompt = !body ? suffix : body.endsWith(suffix) ? body : `${body}\n${suffix}`;
    const grading = getStyleGradingPreset(gradingId);
    const label = [buildDirectorStyleLabel(selections, en ? "en" : "zh"), grading ? (en ? grading.name.en : grading.name.zh) : ""].filter(Boolean).join(" / ");
    return { ...context, prompt, directorLabel: label || undefined };
}

// 只有提示词里真正写了 @ 引用、且至少一个引用能对上已连接资源时，才按引用挑选资源；
// 一个引用都对不上（纯文本提示词、引用已失效）时返回 null，由调用方回退到「全部已连接资源」的
// 标准口径——否则连着的参考图会被静默丢掉、生成退化成纯文生图，而配置节点面板上还显示着参考图数量。
function buildComposerGenerationContext(inputs: NodeGenerationInput[], prompt: string): NodeGenerationContext | null {
    const inputByNodeId = new Map(inputs.map((input) => [input.nodeId, input]));
    const selectedInputs: NodeGenerationResourceInput[] = [];
    const labelByNodeId = new Map<string, string>();
    const textBlocks: string[] = [];
    const counts = { image: 0, video: 0, audio: 0, text: 0 };
    let hasToken = false;
    let resolvedAny = false;
    let lastIndex = 0;
    let nextPrompt = "";

    for (const match of prompt.matchAll(CONFIG_REFERENCE_PATTERN)) {
        if (match.index === undefined) continue;
        hasToken = true;
        nextPrompt += prompt.slice(lastIndex, match.index);
        const input = inputByNodeId.get(match[1]);
        if (input) {
            resolvedAny = true;
            const labels = flattenGenerationInputs([input]).map((resource) => {
                let label = labelByNodeId.get(resource.nodeId);
                if (!label) {
                    label = generationLabel(resource.type, counts[resource.type]++);
                    labelByNodeId.set(resource.nodeId, label);
                    if (resource.type === "text") textBlocks.push(textBlock(label, resource.text || ""));
                    else selectedInputs.push(resource);
                }
                return resource.type === "text" ? `【${label}】` : label;
            });
            nextPrompt += labels.join("、");
        }
        lastIndex = match.index + match[0].length;
    }

    nextPrompt += prompt.slice(lastIndex);
    if (textBlocks.length) nextPrompt = `${nextPrompt.trim()}\n\n${textBlocks.join("\n\n")}`;
    const referenceImages = selectedInputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    const referenceVideos = selectedInputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const referenceAudios = selectedInputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));

    if (!hasToken || !resolvedAny) return null;

    return {
        prompt: nextPrompt,
        referenceImages,
        referenceVideos,
        referenceAudios,
        textCount: counts.text,
        imageCount: referenceImages.length,
        videoCount: referenceVideos.length,
        audioCount: referenceAudios.length,
    };
}

export function buildNodeGenerationInputs(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]): NodeGenerationInput[] {
    return getGenerationResourceNodes(nodeId, nodes, connections).flatMap((node): NodeGenerationInput[] => {
        if (node.type === CanvasNodeType.Group) {
            const children = getGroupResourceNodes(node.id, nodes).flatMap(readNodeGenerationResource);
            return children.length ? [{ nodeId: node.id, type: "group", title: node.title, children }] : [];
        }
        return readNodeGenerationResource(node);
    });
}

function flattenGenerationInputs(inputs: NodeGenerationInput[]) {
    const resources = inputs.flatMap((input) => (input.type === "group" ? input.children : [input]));
    return [...new Map(resources.map((input) => [input.nodeId, input])).values()];
}

function readNodeGenerationResource(node: CanvasNodeData): NodeGenerationResourceInput[] {
    const image = readReferenceImage(node);
    if (image) return [{ nodeId: node.id, type: "image", title: node.title, image }];
    const video = readReferenceVideo(node);
    if (video) return [{ nodeId: node.id, type: "video", title: node.title, video }];
    const audio = readReferenceAudio(node);
    if (audio) return [{ nodeId: node.id, type: "audio", title: node.title, audio }];
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if (resource?.kind === "image" && resource.url) return [{ nodeId: node.id, type: "image", title: node.title, image: { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata?.mimeType || "image/png", dataUrl: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "video" && resource.url) return [{ nodeId: node.id, type: "video", title: node.title, video: { id: node.id, name: `${node.title || node.id}.mp4`, type: node.metadata?.mimeType || "video/mp4", url: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "audio" && resource.url) return [{ nodeId: node.id, type: "audio", title: node.title, audio: { id: node.id, name: `${node.title || node.id}.mp3`, type: node.metadata?.mimeType || "audio/mpeg", url: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "text" && resource.text) return [{ nodeId: node.id, type: "text", title: node.title, text: resource.text }];
    const text = readNodeTextInput(node);
    return text ? [{ nodeId: node.id, type: "text", title: node.title, text }] : [];
}

export function buildNodeResponseMessages(context: NodeGenerationContext): AiTextMessage[] {
    if (!context.referenceImages.length) {
        return [{ role: "user", content: context.prompt }];
    }

    return [
        {
            role: "user",
            content: [{ type: "text" as const, text: context.prompt }, ...context.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))],
        },
    ];
}

export async function hydrateNodeGenerationContext(context: NodeGenerationContext) {
    const { imageToDataUrl } = await import("@/services/image-storage");
    return { ...context, referenceImages: await Promise.all(context.referenceImages.map(async (image) => ({ ...image, dataUrl: await imageToDataUrl(image) }))) };
}

function readNodeTextInput(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt || "";
    return node.metadata?.prompt || "";
}

function textBlock(label: string, text: string) {
    return `【${label}】\n${text}`;
}

function generationLabel(type: NodeGenerationResourceInput["type"], index: number) {
    if (type === "image") return imageReferenceLabel(index);
    if (type === "video") return i18n.t("canvas.configNode.videoReferences") + ` ${index + 1}`;
    if (type === "audio") return i18n.t("canvas.configNode.audioReferences") + ` ${index + 1}`;
    return i18n.t("canvas.composer.resources.text", { index: index + 1 });
}

function readReferenceImage(node: CanvasNodeData): ReferenceImage | null {
    if (node.type !== CanvasNodeType.Image || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.png`,
        type: node.metadata.mimeType || "image/png",
        dataUrl: node.metadata.content,
        storageKey: node.metadata.storageKey,
    };
}

function readReferenceVideo(node: CanvasNodeData): ReferenceVideo | null {
    if (node.type !== CanvasNodeType.Video || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp4`,
        type: node.metadata.mimeType || "video/mp4",
        url: node.metadata.content,
        storageKey: node.metadata.storageKey,
        bytes: node.metadata.bytes,
        width: node.metadata.naturalWidth,
        height: node.metadata.naturalHeight,
        durationMs: node.metadata.durationMs,
    };
}

function readReferenceAudio(node: CanvasNodeData): ReferenceAudio | null {
    if (node.type !== CanvasNodeType.Audio || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp3`,
        type: node.metadata.mimeType || "audio/mpeg",
        url: node.metadata.content,
        storageKey: node.metadata.storageKey,
        durationMs: node.metadata.durationMs,
    };
}
