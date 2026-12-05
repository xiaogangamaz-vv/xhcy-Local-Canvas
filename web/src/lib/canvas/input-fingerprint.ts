import { buildGenerationConfig, findRetrySourceNode } from "@/lib/canvas/canvas-generation-helpers";
import { sanitizeReferenceRoles } from "@/lib/canvas/reference-roles";
import type { AiConfig } from "@/stores/use-config-store";
import type { NodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

/**
 * 输入指纹（N5）：生成结果对「产出它的那份输入」的记忆。
 *
 * 构成 = 最终提示词 + 参考资源（kind:id:storageKey，按最终消费顺序）+ 参考角色（M3a，仅配置节点）
 * + 关键生成参数（按模式取 model/size/quality 等）。storageKey 入指纹：参考图被覆盖换图（id 不变、
 * 存储键变）同样判过期；顺序入指纹：参考重排同样判过期。
 *
 * 写入：派发（use-generation-dispatch）在结果节点 metadata 写 inputFingerprint + inputOwnerId。
 * 比较：页面侧按 owner 的当前状态重算候选指纹（见 currentInputFingerprints），都不相等即过期。
 * 老节点没有 inputFingerprint → 永不判过期（不误报）。
 */

export type InputFingerprintParts = {
    prompt: string;
    /** 参考资源标记，按生成上下文的最终消费顺序排列；图片源节点自身的自引用（图生图）排在最前。 */
    references: string[];
    /** 参考角色标注，"来源节点id=角色"，已按 id 排序，保证与标注写入顺序无关。 */
    roles: string[];
    /** 关键生成参数，"键=值"，已按键排序。 */
    params: string[];
};

export type BuildGenerationContextFn = (nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], prompt: string) => NodeGenerationContext;

function generationParamTokens(config: AiConfig, mode: CanvasNodeGenerationMode): string[] {
    const raw: Record<string, unknown> =
        mode === "image"
            ? { model: config.model, size: config.size, quality: config.quality, background: config.background, count: config.count, seed: config.seed, negativePrompt: config.negativePrompt }
            : mode === "video"
              ? { model: config.model, size: config.size, seconds: config.videoSeconds, vquality: config.vquality, generateAudio: config.videoGenerateAudio, watermark: config.videoWatermark, videoMode: config.videoMode, seed: config.seed }
              : mode === "audio"
                ? { model: config.model, voice: config.audioVoice, format: config.audioFormat, speed: config.audioSpeed }
                : { model: config.model, reasoningEffort: config.reasoningEffort, temperature: config.temperature, topP: config.topP, maxTokens: config.maxTokens, seed: config.seed };
    return Object.entries(raw)
        .filter(([, value]) => value !== undefined && value !== null && value !== "")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => `${key}=${String(value)}`);
}

export function buildInputFingerprintParts(context: NodeGenerationContext, owner: CanvasNodeData | undefined, config: AiConfig, mode: CanvasNodeGenerationMode, includeSelfReference: boolean): InputFingerprintParts {
    const references: string[] = [
        ...context.referenceImages.map((image) => `image:${image.id}:${image.storageKey || ""}`),
        ...context.referenceVideos.map((video) => `video:${video.id}:${video.storageKey || ""}`),
        ...context.referenceAudios.map((audio) => `audio:${audio.id}:${audio.storageKey || ""}`),
    ];
    // 图生图时源图片节点自身就是首要参考（派发分支把 sourceReference 合并在上下文参考之前），口径对齐。
    if (includeSelfReference && owner?.type === CanvasNodeType.Image && owner.metadata?.content) {
        references.unshift(`image:${owner.id}:${owner.metadata.storageKey || ""}`);
    }
    const roles =
        owner?.type === CanvasNodeType.Config
            ? Object.entries(sanitizeReferenceRoles(owner.metadata?.referenceRoles))
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([id, role]) => `${id}=${role}`)
            : [];
    return { prompt: context.prompt.trim(), references, roles, params: generationParamTokens(config, mode) };
}

/** 稳定哈希（djb2，与 storyboard-postprocess 的内容指纹同算法）：只认构成内容，不认对象身份。 */
export function computeInputFingerprint(parts: InputFingerprintParts): string {
    const canonical = JSON.stringify([parts.prompt, parts.references, parts.roles, parts.params]);
    let hash = 5381;
    for (let index = 0; index < canonical.length; index += 1) {
        hash = ((hash << 5) + hash + canonical.charCodeAt(index)) | 0;
    }
    return `v1:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * 产出该结果的源节点（owner）：优先派发时记下的 inputOwnerId；没有（或 owner 已删）时回退到
 * 重试路径的口径——向上找生成配置节点；再没有就以结果节点自身为 owner。
 */
export function resolveInputOwner(node: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[]): CanvasNodeData {
    if (node.metadata?.inputOwnerId) {
        const owner = nodes.find((item) => item.id === node.metadata?.inputOwnerId);
        if (owner) return owner;
    }
    return findRetrySourceNode(node.id, nodes, connections) || node;
}

export function generationModeForResultNode(node: CanvasNodeData): CanvasNodeGenerationMode {
    if (node.type === CanvasNodeType.Video) return "video";
    if (node.type === CanvasNodeType.Audio) return "audio";
    if (node.type === CanvasNodeType.Text) return "text";
    return "image";
}

/**
 * 按 owner 当前状态重算的候选指纹。提示词参数给两个候选：面板/桥接口径的
 * composerContent ?? prompt，以及单独的 prompt——自产结果生成后 metadata.prompt 会被写成
 * 定稿提示词，两个候选让「未变更」在两种落盘形态下都能命中，同时任一真实输入变化仍会让
 * 全部候选落空（参考、角色、参数部分的构成与提示词参数无关）。
 */
export function currentInputFingerprints(node: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[], config: AiConfig, buildContext: BuildGenerationContextFn): string[] {
    const owner = resolveInputOwner(node, nodes, connections);
    const mode = generationModeForResultNode(node);
    const generationConfig = buildGenerationConfig(config, owner, mode);
    const includeSelfReference = mode === "image" && owner.id !== node.id;
    const promptArgs = new Set<string>([(owner.metadata?.composerContent ?? owner.metadata?.prompt ?? "").trim()]);
    if (owner.metadata?.prompt) promptArgs.add(owner.metadata.prompt.trim());
    return [...promptArgs].map((promptArg) => computeInputFingerprint(buildInputFingerprintParts(buildContext(owner.id, nodes, connections, promptArg), owner, generationConfig, mode, includeSelfReference)));
}

export function isInputStale(node: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[], config: AiConfig, buildContext: BuildGenerationContextFn): boolean {
    const stored = node.metadata?.inputFingerprint;
    if (!stored || node.metadata?.status === "loading") return false;
    return !currentInputFingerprints(node, nodes, connections, config, buildContext).includes(stored);
}
