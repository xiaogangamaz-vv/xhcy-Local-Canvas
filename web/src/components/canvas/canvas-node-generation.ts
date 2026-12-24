import type { AiTextMessage } from "@/services/api/image";
import i18n from "@/i18n";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { getGenerationResourceNodes, getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { buildDirectorPrompt, buildDirectorStyleLabel } from "@/lib/canvas/director-presets";
import { buildStyleExtrasSuffix, getStyleGradingPreset } from "@/lib/canvas/style-palette";
import { resolveStyleSources, type StyleSource } from "@/lib/canvas/style-resolution";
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
    /** 本次定稿的风格来源与冲突标注（own < group < direct，见 style-resolution）；无风格输入时不存在。 */
    styleSources?: StyleSource[];
    /** 连入文本/剧本的结构化注入清单（视频定稿时填充）；文本不是媒体附件，见文件内注入说明。 */
    textInjections?: Array<{ nodeId: string; title: string; structured: boolean; chars: number }>;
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
        const composerContext = buildComposerGenerationContext(inputs, prompt, sourceNode);
        // @ 路径的参考图顺序由提及顺序决定，与持久化顺序冲突时以提及为准（honorOrder=false），角色清单仍按最终顺序生成。
        if (composerContext) return appendDirectorSuffix(applyReferenceAnnotation(composerContext, sourceNode, nodes, false), sourceNode, nodes, connections);
    }

    const resourceInputs = flattenGenerationInputs(inputs);
    let textIndex = 0;
    const videoTarget = isVideoGenerationTarget(sourceNode);
    const textInputs = resourceInputs.filter((input) => input.text);
    const upstreamText = textInputs.map((input) => (videoTarget ? structuredTextBlock(generationLabel("text", textIndex++), input) : textBlock(generationLabel("text", textIndex++), input.text!))).join("\n\n");
    const textInjections = videoTarget && textInputs.length ? textInputs.map((input) => ({ nodeId: input.nodeId, title: input.title, structured: isStructuredScriptText(input.text!), chars: input.text!.length })) : undefined;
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
                textInjections,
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
// 来源三档（style-resolution 统一解析）：配置自有 < 组内风格节点（同组/连到分组，
// 组内生成节点自动继承）< 直连风格节点；同维度后者覆盖（buildDirectorPrompt 既有口径），
// 自建配色/调色分级同理取最后一个有定义的。非配置的生成节点（图片/视频/音频/文本）
// 自身 metadata 里的勾选字段不生效（与旧口径一致，防结果节点留痕字段误触发）。
// 正文已以该后缀结尾时不重复拼（防二次定稿叠加）；无任何风格输入时原样返回，定稿逐字节不变。
// 语言口径与旧节点面板一致：英文界面用英文后缀，其余用中文。
function appendDirectorSuffix(context: NodeGenerationContext, sourceNode: CanvasNodeData | undefined, nodes: CanvasNodeData[], connections: CanvasConnection[]): NodeGenerationContext {
    if (!sourceNode) return context;
    const resolution = resolveStyleSources(sourceNode, nodes, connections);
    const { selections, palette, gradingId } = resolution;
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
    return { ...context, prompt, directorLabel: label || undefined, styleSources: resolution.sources };
}

// 只有提示词里真正写了 @ 引用、且至少一个引用能对上已连接资源时，才按引用挑选资源；
// 一个引用都对不上（纯文本提示词、引用已失效）时返回 null，由调用方回退到「全部已连接资源」的
// 标准口径——否则连着的参考图会被静默丢掉、生成退化成纯文生图，而配置节点面板上还显示着参考图数量。
function buildComposerGenerationContext(inputs: NodeGenerationInput[], prompt: string, sourceNode?: CanvasNodeData): NodeGenerationContext | null {
    const inputByNodeId = new Map(inputs.map((input) => [input.nodeId, input]));
    const selectedInputs: NodeGenerationResourceInput[] = [];
    const labelByNodeId = new Map<string, string>();
    const textBlocks: string[] = [];
    const textInjections: NonNullable<NodeGenerationContext["textInjections"]> = [];
    const videoTarget = isVideoGenerationTarget(sourceNode);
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
                    if (resource.type === "text") {
                        textBlocks.push(videoTarget ? structuredTextBlock(label, resource) : textBlock(label, resource.text || ""));
                        if (videoTarget) textInjections.push({ nodeId: resource.nodeId, title: resource.title, structured: isStructuredScriptText(resource.text || ""), chars: (resource.text || "").length });
                    }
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
        textInjections: textInjections.length ? textInjections : undefined,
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

/**
 * 连入的文本输入清单（面板可见性与生成可用态共用，与组装同序同去重）：
 * 顺序 = 连线顺序（组内按组内顺序），重复连入只算一次，空文本不算。
 * 合并口径：面板提示词在前，接入文本按此顺序以【文本N】块拼在其后；
 * 面板为空时接入文本即完整提示词（单靠文本可文生图/文生视频）。
 */
export function connectedTextInputs(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]): Array<{ nodeId: string; title: string; text: string }> {
    return flattenGenerationInputs(buildNodeGenerationInputs(nodeId, nodes, connections))
        .filter((input) => input.type === "text" && input.text?.trim())
        .map((input) => ({ nodeId: input.nodeId, title: input.title, text: input.text! }));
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

/** 定稿目标是否为视频生成（配置节点 generationMode=video，或视频节点自身重生成）。 */
function isVideoGenerationTarget(sourceNode: CanvasNodeData | undefined): boolean {
    return Boolean(sourceNode && (sourceNode.type === CanvasNodeType.Video || sourceNode.metadata?.generationMode === "video"));
}

const SCRIPT_SECTION_PATTERN = /^\s*(?:#{1,6}\s*)?(第\s*[0-9一二三四五六七八九十百]+\s*[镜幕场集]|镜号\s*\d+|场景|地点|时间|人物|角色|台词|对白|旁白|画外音|动作|镜头|运镜|景别|画面|音效|音乐|时长)\s*[:：]?\s*(.*)$/;

/** 文本是否带剧本结构标记（镜号/台词/旁白等分段行 ≥2 处才算结构化，防误判普通段落）。 */
export function isStructuredScriptText(text: string): boolean {
    let hits = 0;
    for (const line of text.split("\n")) {
        if (SCRIPT_SECTION_PATTERN.test(line)) hits += 1;
        if (hits >= 2) return true;
    }
    return false;
}

/**
 * 文本/剧本连入视频的结构化注入（泳道 B，附件降级改进）：
 * 视频模型没有文本附件通道，文本只能进提示词——此前是整块原文拼接，
 * 剧本的镜号/台词/旁白结构在长提示词里容易被模型忽略。现在：
 * - 块头明示来源与「结构化文本注入、不是媒体附件、模型看不到原文件排版与内嵌图片」；
 * - 带剧本标记的行规范成「【镜号/台词/…】内容」分段（全文保留，不删字、不改写）；
 * - 无结构标记的文本原样保留，只加块头说明。
 * 非视频目标不走这里（定稿逐字节不变）。
 */
export function structuredTextBlock(label: string, input: { title: string; text?: string }): string {
    const text = input.text || "";
    const structured = isStructuredScriptText(text);
    const body = structured
        ? text
              .split("\n")
              .map((line) => {
                  const match = SCRIPT_SECTION_PATTERN.exec(line);
                  if (!match) return line;
                  const rest = match[2]?.trim();
                  return rest ? `【${match[1].replace(/\s+/g, "")}】${rest}` : `【${match[1].replace(/\s+/g, "")}】`;
              })
              .join("\n")
        : text;
    const en = i18n.language?.startsWith("en") ?? false;
    const note = en
        ? `(from text/script node "${input.title}", injected as structured text into the prompt — not a media attachment; the model cannot see the original file layout or embedded images)`
        : `（来自文本/剧本节点「${input.title}」，以结构化文本注入提示词，不是媒体附件；模型看不到原文件排版与内嵌图片）`;
    return `【${label}】${note}\n${body}`;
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
