/**
 * 模型能力解析：判断一个聊天模型是否支持图片输入（视觉）。
 * 判定优先级（行业共识）：渠道里的人工标注 > models.dev 开放注册表 > 名字启发式。
 * 启发式只能把模型标成「疑似支持（未确认）」，不能证明不支持；三层都没有「支持」信号时按不支持处理，
 * 因为聊天模型默认不能看图——这正是纯文本模型收到图片后上游沉默/报错的根源，早提示好过晚报错。
 */

export type VisionSupport = {
    /** 是否按支持图片输入处理。 */
    vision: boolean;
    /** 结论来源：channel 人工标注 / registry 注册表 / heuristic 名字启发式 / none 无任何支持信号。 */
    source: "channel" | "registry" | "heuristic" | "none";
    /** 注册表给出的上下文长度（token），供长对话压缩阈值使用；未知时缺省。 */
    contextLimit?: number;
};

type RegistryEntry = { vision: boolean; toolCall?: boolean; contextLimit?: number };

const CACHE_KEY = "xhcy-models-dev-registry-v1";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REGISTRY_URL = "https://models.dev/api.json";

let registryCache: Map<string, RegistryEntry> | null = null;
let registryPromise: Promise<Map<string, RegistryEntry> | null> | null = null;

/** 名字里带这些片段的聊天模型通常支持图片输入（只能作「疑似支持」，需标注未确认）。 */
const VISION_NAME_HINTS = ["vl", "vision", "gpt-4o", "gpt-4.1", "gpt-5", "gemini", "claude", "qwen-vl", "qvq", "llava", "internvl", "doubao-vision", "glm-4v", "pixtral", "minicpm-v", "step-1v", "yi-vision"];

export function heuristicVision(modelName: string): boolean {
    const name = modelName.toLowerCase();
    return VISION_NAME_HINTS.some((hint) => name.includes(hint));
}

function parseRegistry(raw: unknown): Map<string, RegistryEntry> {
    const map = new Map<string, RegistryEntry>();
    if (!raw || typeof raw !== "object") return map;
    for (const provider of Object.values(raw as Record<string, unknown>)) {
        const models = (provider as { models?: Record<string, unknown> } | null)?.models;
        if (!models || typeof models !== "object") continue;
        for (const [id, model] of Object.entries(models)) {
            const entry = model as { attachment?: boolean; tool_call?: boolean; modalities?: { input?: string[] }; limit?: { context?: number } };
            const vision = entry.attachment === true || (Array.isArray(entry.modalities?.input) && entry.modalities.input.includes("image"));
            const toolCall = typeof entry.tool_call === "boolean" ? entry.tool_call : undefined;
            const contextLimit = typeof entry.limit?.context === "number" && entry.limit.context > 0 ? entry.limit.context : undefined;
            if (!map.has(id)) map.set(id, { vision, ...(toolCall !== undefined ? { toolCall } : {}), ...(contextLimit ? { contextLimit } : {}) });
        }
    }
    return map;
}

/** 加载 models.dev 注册表：内存缓存 → localStorage（7 天）→ 网络拉取；失败返回 null 并降级到启发式。 */
export function loadModelsDevRegistry(): Promise<Map<string, RegistryEntry> | null> {
    if (registryCache) return Promise.resolve(registryCache);
    registryPromise ??= (async () => {
        try {
            const cached = localStorage.getItem(CACHE_KEY);
            if (cached) {
                const parsed = JSON.parse(cached) as { fetchedAt?: number; entries?: Array<[string, RegistryEntry]> };
                if (parsed && typeof parsed.fetchedAt === "number" && Date.now() - parsed.fetchedAt < CACHE_TTL_MS && Array.isArray(parsed.entries)) {
                    registryCache = new Map(parsed.entries);
                    return registryCache;
                }
            }
        } catch {
            // 本地缓存不可用时直接走网络。
        }
        try {
            const response = await fetch(REGISTRY_URL);
            if (!response.ok) return null;
            const map = parseRegistry(await response.json());
            if (!map.size) return null;
            registryCache = map;
            try {
                localStorage.setItem(CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), entries: [...map.entries()] }));
            } catch {
                // 缓存写失败不影响本次使用。
            }
            return map;
        } catch {
            return null;
        }
    })();
    return registryPromise;
}

/**
 * 解析一个模型的视觉支持：channelVision 为渠道人工标注（true/false/undefined）。
 * 注册表按模型名精确匹配（中转站模型名多为上游原名，可直接命中）。
 */
export async function resolveVisionSupport(modelName: string, channelVision?: boolean): Promise<VisionSupport> {
    if (channelVision !== undefined) return { vision: channelVision, source: "channel" };
    const registry = await loadModelsDevRegistry();
    const entry = registry?.get(modelName);
    if (entry) return { vision: entry.vision, source: "registry", ...(entry.contextLimit ? { contextLimit: entry.contextLimit } : {}) };
    if (heuristicVision(modelName)) return { vision: true, source: "heuristic" };
    return { vision: false, source: "none" };
}

/** 同步版（不触发网络）：只用人工标注与名字启发式，供下拉选项标注等轻量场景。 */
export function visionSupportSync(modelName: string, channelVision?: boolean): VisionSupport {
    if (channelVision !== undefined) return { vision: channelVision, source: "channel" };
    const entry = registryCache?.get(modelName);
    if (entry) return { vision: entry.vision, source: "registry", ...(entry.contextLimit ? { contextLimit: entry.contextLimit } : {}) };
    if (heuristicVision(modelName)) return { vision: true, source: "heuristic" };
    return { vision: false, source: "none" };
}

/** 工具调用支持结论：source=registry 为注册表明确结论，none=无信号（未确认，不冒充支持/不支持）。 */
export type ToolSupport = { tools: boolean; source: "registry" | "none" };

/** 同步版工具支持判定（不触发网络）：只认已加载的 models.dev 注册表 tool_call 字段。 */
export function toolSupportSync(modelName: string): ToolSupport {
    const entry = registryCache?.get(modelName);
    if (entry && entry.toolCall !== undefined) return { tools: entry.toolCall, source: "registry" };
    return { tools: false, source: "none" };
}

/**
 * 平台上游鉴权被拒的 Gemini 文本模型（实测 403、非画布问题）：选前标注避让，
 * 不从列表静默删除——上游恢复后仍可选。恢复确认前不要扩名单/不要当可用推荐。
 */
const GEMINI_UPSTREAM_AUTH_BLOCKED = new Set(["gemini-3.8-flash", "gemini-4-hydrogen"]);

export function isGeminiUpstreamAuthBlockedModel(modelName: string): boolean {
    return GEMINI_UPSTREAM_AUTH_BLOCKED.has(modelName.trim().toLowerCase());
}

/**
 * Agent 回合错误 → 换模型引导（中文点名+替代路径，原文保留在前由调用方拼接）：
 * 只对能明确归因的形态给引导——工具不支持、图片输入不支持、Gemini 上游
 * 鉴权 403；其余错误回空串，不乱猜、不掩盖原文。
 */
export function agentModelErrorGuidance(errorText: string): string {
    const text = errorText || "";
    if (/gemini-3\.8-flash|gemini-4-hydrogen/i.test(text) && /403|unauthorized|forbidden|auth/i.test(text)) {
        return "该 Gemini 模型当前上游鉴权被拒（403，非画布配置问题）：请在 Agent 模型下拉里换一个文本模型再发，不要反复重试同一模型。";
    }
    if (/tool[_ ]?(call|choice)?[^.]{0,60}(not supported|unsupported|invalid|unknown)|does not support (tool|function)|function calling is not supported|tools? (is|are) not supported/i.test(text)) {
        return "当前模型不支持工具调用，Agent 无法用它操作画布（400）：请在 Agent 模型下拉里换标有「支持工具」的模型再发。";
    }
    if (/(image|vision|multimodal)[^.]{0,60}(not supported|unsupported)|does not support (image|vision)/i.test(text)) {
        return "当前模型不支持图片输入（400）：请换标有「可看图」的模型，或去掉图片附件/引用后再发。";
    }
    if (/\b403\b/.test(text) && /gemini/i.test(text)) {
        return "Gemini 模型返回 403（多为上游鉴权被拒）：请换一个文本模型再发；反复 403 时避开 gemini-3.8-flash / gemini-4-hydrogen。";
    }
    return "";
}
