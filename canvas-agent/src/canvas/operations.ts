import crypto from "node:crypto";

import type { ToolName } from "./schemas.js";
import { nextCanvasX } from "./tools.js";
import type { CanvasNode, CanvasNodeType, CanvasSnapshot } from "./types.js";

export type CanvasToolRequest = { name: "canvas_apply_ops"; input: Record<string, unknown> };

/** 稳定序列化：对象键递归排序后 JSON 化，同一份入参不论键序都得到同一字符串（创建幂等 id 派生用；画布状态版本哈希共用同一实现）。 */
export function stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}

/**
 * 创建类 op 的确定性 id：由「调用种子（工具名+规范化入参）+ 节点角色 + 批内序号」哈希派生。
 * 语义：完全相同的创建调用视为同一次——同一次调用被重放（网络重试、回合恢复重发）时派生出同一个 id，
 * web 侧按「id 已存在则返回既有节点」处理，不会重复建节点；入参有任何不同则 id 不同，照常新建。
 */
function deriveCreateId(seed: string, role: string, index: number) {
    const hash = crypto.createHash("sha256").update(`${seed}\n${role}\n${index}`).digest("hex").slice(0, 16);
    return `${role}-${hash}`;
}

/** 将上层画布工具调用转换为前端可执行的批量操作。 */
export function buildCanvasToolRequest(name: ToolName, input: Record<string, unknown>, state: CanvasSnapshot | null): CanvasToolRequest {
    /** 本次调用的幂等种子：同一工具、同份入参的重复调用得到同一种子，派生出的节点 id 也相同。 */
    const callSeed = `${name}\n${stableStringify(input)}`;
    if (name === "canvas_apply_ops") {
        const ops = Array.isArray(input.ops) ? input.ops : [];
        return {
            name,
            input: {
                ...input,
                ops: ops.map((raw, index) => {
                    const op = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
                    if (!op || op.type !== "add_node" || op.id) return raw;
                    return { ...op, id: deriveCreateId(`${name}\n${stableStringify(op)}`, typeof op.nodeType === "string" ? op.nodeType : "node", index) };
                }),
            },
        };
    }
    if (name === "canvas_create_node") {
        const data = input as { nodeType: CanvasNodeType; title?: string; x?: number; y?: number; width?: number; height?: number; metadata?: Record<string, unknown> };
        return applyOps([{ type: "add_node", id: deriveCreateId(callSeed, data.nodeType, 0), nodeType: data.nodeType, title: data.title, position: { x: data.x ?? nextCanvasX(state), y: data.y ?? 0 }, width: data.width, height: data.height, metadata: data.metadata }]);
    }
    if (name === "canvas_create_text_node") {
        const data = input as { text?: string; x?: number; y?: number; title?: string; width?: number; height?: number };
        return applyOps([textNodeOp({ ...data, id: deriveCreateId(callSeed, "text", 0) }, data.x ?? nextCanvasX(state), data.y ?? 0)]);
    }
    if (name === "canvas_create_text_nodes") {
        const data = input as { items: Array<{ text: string; title?: string; x?: number; y?: number; width?: number; height?: number }>; x?: number; y?: number; gap?: number; direction?: "row" | "column" };
        const x = Number(data.x ?? nextCanvasX(state));
        const y = Number(data.y ?? 0);
        const gap = Number(data.gap ?? 40);
        return applyOps(data.items.map((item, index) => textNodeOp({ ...item, id: deriveCreateId(callSeed, "text", index) }, item.x ?? (data.direction === "row" ? x + index * (340 + gap) : x), item.y ?? (data.direction === "row" ? y : y + index * (240 + gap)))));
    }
    if (name === "canvas_create_image_prompt_flow") return applyOps(generationFlowOps({ ...input, mode: "image" }, state, callSeed));
    if (name === "canvas_create_config_node") {
        const x = Number(input.x ?? nextCanvasX(state));
        const y = Number(input.y ?? 0);
        const configId = deriveCreateId(callSeed, "config", 0);
        const mode = generationMode(input.mode);
        const prompt = String(input.prompt || "");
        return applyOps([configNodeOp(configId, input, x, y), ...(input.autoRun ? [runGenerationOp(configId, mode, prompt)] : [])]);
    }
    if (name === "canvas_create_generation_flow") return applyOps(generationFlowOps(input, state, callSeed));
    if (name === "canvas_generate_text" || name === "canvas_generate_image" || name === "canvas_generate_video" || name === "canvas_generate_audio") {
        return applyOps(generationFlowOps({ ...input, mode: name.replace("canvas_generate_", ""), autoRun: true }, state, callSeed));
    }
    if (name === "canvas_update_node") {
        const data = input as { id: string; patch?: Record<string, unknown>; metadata?: Record<string, unknown> };
        return applyOps([{ type: "update_node", id: data.id, patch: data.patch, metadata: data.metadata }]);
    }
    if (name === "canvas_update_node_text") {
        const data = input as { id: string; text: string; title?: string };
        return applyOps([{ type: "update_node", id: data.id, patch: { ...(data.title ? { title: data.title } : {}) }, metadata: { content: data.text, status: "success" } }]);
    }
    if (name === "canvas_move_nodes") {
        const data = input as { items: Array<{ id: string; x?: number; y?: number; dx?: number; dy?: number }> };
        return applyOps(data.items.map((item) => {
            const current = findNode(state, item.id);
            return { type: "update_node", id: item.id, patch: { position: { x: item.x ?? ((current?.position.x || 0) + (item.dx || 0)), y: item.y ?? ((current?.position.y || 0) + (item.dy || 0)) } } };
        }));
    }
    if (name === "canvas_resize_node") {
        const data = input as { id: string; width: number; height: number; freeResize?: boolean };
        return applyOps([{ type: "update_node", id: data.id, patch: { width: data.width, height: data.height }, metadata: data.freeResize === undefined ? undefined : { freeResize: data.freeResize } }]);
    }
    if (name === "canvas_delete_nodes") return applyOps([{ type: "delete_node", ids: (input as { ids: string[] }).ids }]);
    if (name === "canvas_connect_nodes") {
        const data = input as { connections: Array<{ fromNodeId: string; toNodeId: string }> };
        return applyOps(data.connections.map((connection) => ({ type: "connect_nodes", ...connection })));
    }
    if (name === "canvas_select_nodes") return applyOps([{ type: "select_nodes", ids: (input as { ids: string[] }).ids }]);
    if (name === "canvas_set_viewport") return applyOps([{ type: "set_viewport", viewport: (input as { viewport: unknown }).viewport }]);
    if (name === "canvas_run_generation") {
        const data = input as { nodeId: string; mode?: string; prompt?: string };
        return applyOps([runGenerationOp(data.nodeId, generationMode(data.mode), data.prompt)]);
    }
    if (name === "canvas_subjects_save") {
        // 主体存档翻译成单个 subjects_save op 随 canvas_apply_ops 转发网页：网页侧不走节点分发，
        // 由面板摘出后直调主体库执行（查建/查改、损坏拒写都在那一层），回执再并回这一批。
        const data = input as { name: string; kind?: string; themeId?: string; folder?: string; profile?: Record<string, unknown>; lockImages?: unknown[]; tags?: string[] };
        return applyOps([{ type: "subjects_save", name: data.name, kind: data.kind, themeId: data.themeId, folder: data.folder, profile: data.profile, lockImages: data.lockImages, tags: data.tags }]);
    }
    if (name === "canvas_docs_write") {
        // 文档写入与主体存档同路：翻译成单个 docs_write op 随 canvas_apply_ops 转发网页，
        // 网页侧不走节点分发，由面板摘出后直调文档执行层（只读开关/损坏拒写/revision 冲突都在那一层）。
        const data = input as { docId?: string; parentId?: string | null; title?: string; kind?: string; content?: string; baseRevision?: number };
        return applyOps([{ type: "docs_write", docId: data.docId, parentId: data.parentId, title: data.title, kind: data.kind, content: data.content, baseRevision: data.baseRevision }]);
    }
    if (name === "canvas_docs_delete") {
        const data = input as { docId: string };
        return applyOps([{ type: "docs_delete", docId: data.docId }]);
    }
    if (name === "canvas_edit_timeline") {
        // 时间线编辑翻译成单个 edit_timeline op 随 canvas_apply_ops 转发网页：
        // 网页侧在 ops 分发层直接校验+应用（整单成败），回执带 timeline 摘要。
        const data = input as { order?: string[]; durationsSec?: Record<string, number | null>; disabledShotKeys?: string[]; enabledShotKeys?: string[]; transitions?: Record<string, string>; tracks?: Record<string, number> };
        return applyOps([{ type: "edit_timeline", order: data.order, durationsSec: data.durationsSec, disabledShotKeys: data.disabledShotKeys, enabledShotKeys: data.enabledShotKeys, transitions: data.transitions, tracks: data.tracks }]);
    }
    if (name === "canvas_create_script") {
        // 剧本创建翻译成单个 create_script op：节点 id 按调用种子确定性派生（重放不重复建），
        // 镜像组装/归一/确认位口径在 web 侧 script-tools，回执带 script 摘要。
        const data = input as { title?: string; scriptText?: string; episodeNo?: number; shots?: unknown[]; step?: number; x?: number; y?: number };
        return applyOps([{ type: "create_script", id: deriveCreateId(callSeed, "script", 0), title: data.title, scriptText: data.scriptText, episodeNo: data.episodeNo, shots: data.shots, step: data.step, position: { x: data.x ?? nextCanvasX(state), y: data.y ?? 0 } }]);
    }
    if (name === "canvas_script_action") {
        const data = input as { nodeId: string; action: string; shots?: unknown[]; shotId?: string; shotNo?: number; patch?: Record<string, unknown>; step?: number };
        return applyOps([{ type: "script_action", nodeId: data.nodeId, action: data.action, shots: data.shots, shotId: data.shotId, shotNo: data.shotNo, patch: data.patch, step: data.step }]);
    }
    if (name === "canvas_episode_check") {
        const data = input as { nodeId?: string };
        return applyOps([{ type: "episode_check", nodeId: data.nodeId }]);
    }
    if (name === "canvas_get_director_scene") {
        const data = input as { nodeId?: string };
        return applyOps([{ type: "director_scene", nodeId: data.nodeId }]);
    }
    if (name === "canvas_director_scene_action") {
        // 导演台操作翻译成单个 director_scene_action op：校验/锁定拒绝/摘要在 web 侧 scene-agent，回执带 director 摘要。
        const { nodeId, action, object, objectId, patch, camera, cameraId, cameraPatch, group, groupId, panorama, keyframe, trackId, keyframeId, keyframeTime } = input as Record<string, unknown>;
        return applyOps([{ type: "director_scene_action", nodeId, action, object, objectId, patch, camera, cameraId, cameraPatch, group, groupId, panorama, keyframe, trackId, keyframeId, keyframeTime }]);
    }
    if (name === "canvas_director_capture") {
        const data = input as { nodeId: string; cameraId?: string };
        return applyOps([{ type: "director_capture", nodeId: data.nodeId, cameraId: data.cameraId }]);
    }
    if (name === "canvas_director_render_pass") {
        const data = input as { nodeId: string; pass: string };
        return applyOps([{ type: "director_render_pass", nodeId: data.nodeId, pass: data.pass }]);
    }
    if (name === "canvas_duplicate_nodes") {
        const data = input as { ids: string[]; offset?: { x: number; y: number } };
        return applyOps([{ type: "duplicate_nodes", ids: data.ids, offset: data.offset }]);
    }
    if (name === "canvas_group_nodes") {
        const data = input as { action: string; ids: string[]; title?: string };
        return applyOps([{ type: "group_nodes", action: data.action, ids: data.ids, title: data.title }]);
    }
    throw new Error(`未知工具：${name}`);
}

/** 按最大边限制计算附件图片节点尺寸，并保持原始比例。 */
export function fitAttachmentNodeSize(width: number, height: number) {
    const scale = Math.min(1, 640 / width, 640 / height);
    return { width: width * scale, height: height * scale };
}

/** 创建统一的批量画布操作请求。 */
function applyOps(ops: unknown[]): CanvasToolRequest {
    return { name: "canvas_apply_ops", input: { ops } };
}

/** 创建文本节点操作。 */
function textNodeOp(input: { id?: string; text?: string; title?: string; width?: number; height?: number }, x: number, y: number) {
    return { type: "add_node", id: input.id, nodeType: "text", title: input.title, position: { x, y }, width: input.width, height: input.height, metadata: { content: input.text || "", status: "success", fontSize: 14 } };
}

/** 创建生成配置节点操作。 */
function configNodeOp(id: string, input: Record<string, unknown>, x: number, y: number) {
    const mode = generationMode(input.mode);
    const prompt = String(input.prompt || "");
    return {
        type: "add_node",
        id,
        nodeType: "config",
        title: String(input.title || generationTitle(mode)),
        position: { x, y },
        width: typeof input.width === "number" ? input.width : undefined,
        height: typeof input.height === "number" ? input.height : undefined,
        metadata: cleanRecord({
            generationMode: mode,
            composerContent: prompt,
            prompt,
            status: "idle",
            model: input.model,
            size: input.size,
            quality: input.quality,
            count: input.count,
            seconds: input.seconds,
            vquality: input.vquality,
            generateAudio: input.generateAudio,
            watermark: input.watermark,
            videoMode: input.videoMode,
            audioVoice: input.audioVoice,
            audioFormat: input.audioFormat,
            audioSpeed: input.audioSpeed,
            audioInstructions: input.audioInstructions,
        }),
    };
}

/** 创建包含提示词、配置节点和引用连线的生成流程。节点 id 按调用种子确定性派生：同一次调用重放不重复建节点。 */
function generationFlowOps(input: Record<string, unknown>, state: CanvasSnapshot | null, callSeed: string) {
    const mode = generationMode(input.mode);
    const prompt = String(input.prompt || "");
    const x = Number(input.x ?? nextCanvasX(state));
    const y = Number(input.y ?? 0);
    const textId = deriveCreateId(callSeed, "text", 0);
    const configId = deriveCreateId(callSeed, "config", 1);
    const referenceNodeIds = Array.isArray(input.referenceNodeIds) ? input.referenceNodeIds.filter((id): id is string => typeof id === "string") : [];
    // When the prompt only @-mentions nodes already passed as references, reuse them instead of minting a duplicate text node.
    const mentionedIds = [...prompt.matchAll(/@\[node:([\w-]+)\]/g)].map((match) => match[1]);
    const reuseReferences = referenceNodeIds.length > 0 && mentionedIds.length > 0
        && mentionedIds.every((id) => referenceNodeIds.includes(id))
        && prompt.replace(/@\[node:[\w-]+\]/g, "").trim() === "";
    const tokens = reuseReferences ? referenceNodeIds.map((id) => `@[node:${id}]`) : [`@[node:${textId}]`, ...referenceNodeIds.map((id) => `@[node:${id}]`)];
    return [
        ...(reuseReferences ? [] : [textNodeOp({ id: textId, text: prompt, title: String(input.title || "提示词") }, x, y)]),
        configNodeOp(configId, { ...input, prompt: tokens.join("\n") }, x + 420, y),
        ...(reuseReferences ? [] : [{ type: "connect_nodes", fromNodeId: textId, toNodeId: configId }]),
        ...referenceNodeIds.map((fromNodeId) => ({ type: "connect_nodes", fromNodeId, toNodeId: configId })),
        { type: "select_nodes", ids: [configId] },
        ...(input.autoRun ? [runGenerationOp(configId, mode, tokens.join("\n"))] : []),
    ];
}

/** 创建触发节点生成的画布操作。 */
function runGenerationOp(nodeId: string, mode: "text" | "image" | "video" | "audio", prompt?: string) {
    return { type: "run_generation", nodeId, mode, prompt };
}

/** 将未知生成模式归一为画布支持的模式。 */
function generationMode(value: unknown): "text" | "image" | "video" | "audio" {
    return value === "text" || value === "video" || value === "audio" ? value : "image";
}

/** 获取生成模式对应的默认节点标题。 */
function generationTitle(mode: "text" | "image" | "video" | "audio") {
    if (mode === "text") return "文本生成";
    if (mode === "video") return "视频生成";
    if (mode === "audio") return "音频生成";
    return "图片生成";
}

/** 按节点 ID 查找当前画布节点。 */
function findNode(state: CanvasSnapshot | null, id: string): CanvasNode | undefined {
    return (state?.nodes || []).find((node) => node.id === id);
}

/** 技能约定的项目状态节点标题：每个项目只保留一个状态节点，重复新建会让进度指针分裂。 */
export const PROJECT_STATUS_TITLE = "《项目状态》";

/**
 * 查找画布上已存在的《项目状态》文本节点（canvas_create_text_node 的去重规则）：
 * 仅当本次要建的标题恰为《项目状态》、或以《项目状态》开头时才查；
 * 命中条件是已有文本节点与本次同标题、或同样以《项目状态》开头。其他标题一律返回 undefined，不受影响。
 */
export function findProjectStatusNode(state: CanvasSnapshot | null, title: string | undefined): CanvasNode | undefined {
    if (!title || (title !== PROJECT_STATUS_TITLE && !title.startsWith(PROJECT_STATUS_TITLE))) return undefined;
    return (state?.nodes || []).find((node) => node.type === "text" && typeof node.title === "string" && (node.title === title || node.title.startsWith(PROJECT_STATUS_TITLE)));
}

/** 移除对象中未设置的生成参数。 */
function cleanRecord(value: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== ""));
}
