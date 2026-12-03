/**
 * 模型脚本信任门（插件安全线第 1 批-B，对标 ComfyReel 导演台 Code 插件的信任门）：
 * 来源不明的模型脚本先「已存未运行」，用户在脚本编辑器里显式信任后才允许经
 * runModelPlugin 执行。脚本身份 = 源码（trim 后）的 SHA-256，改一个字符即回到
 * 未信任；信任按脚本归属维度（渠道 id + 模型名）分 scope 登记，互不连坐。
 *
 * 存储选型：与自定义动作/音色库/主体库同款——localForageStorage（localforage +
 * localStorage 回退）+ version 信封 + 严格解析。信任登记是一份记录列表而非极小
 * 标量配置，按 AGENTS.md 口径不走裸 localStorage。信封损坏/版本不符时整份按
 * 「无任何信任记录」处理：信任登记只是用户批准的缓存，丢弃方向是全部未信任
 * （fail-closed），不会放行任何脚本，因此不做只读保留。
 *
 * 归属维度：脚本挂在渠道的模型定义上（ModelChannel.models[].script），应用内
 * 模型的稳定标识是 encodeChannelModel(channelId, modelName)（`channelId::name`）。
 * runModelPlugin 拿到的是请求配置（model 已剥前缀、baseUrl 已换成渠道地址），
 * 编辑器拿到的是全局配置 + 模型名，两边共用 resolveModelScriptScope 同一解析，
 * 保证登记与校验落在同一个 scope 上。
 */

import i18n from "@/i18n";
import { localForageStorage } from "@/lib/localforage-storage";
import { decodeChannelModel, encodeChannelModel, type AiConfig } from "@/stores/use-config-store";

import { getPluginTemplates } from "./model-plugin";

export const MODEL_SCRIPT_TRUST_STORAGE_KEY = "xhcy-canvas:model_script_trust";
export const MODEL_SCRIPT_TRUST_VERSION = 1;
export const MODEL_SCRIPT_UNTRUSTED_CODE = "MODEL_SCRIPT_UNTRUSTED";

export type ModelScriptTrustRecord = { scopeId: string; scriptHash: string; trustedAt: string };
export type ModelScriptTrustState = "builtin" | "trusted" | "untrusted";

/** 脚本身份哈希：源码 trim 后的 SHA-256（编辑器保存时同样 trim，两边口径一致）。 */
export async function hashModelScript(source: string): Promise<string> {
    const bytes = new TextEncoder().encode(source.trim());
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

let builtinHashesPromise: Promise<Set<string>> | null = null;

function builtinTemplateHashes(): Promise<Set<string>> {
    if (!builtinHashesPromise) {
        const scripts = Object.values(getPluginTemplates()).flatMap((templates) => templates.map((template) => template.script));
        builtinHashesPromise = Promise.all(scripts.map((script) => hashModelScript(script))).then((hashes) => new Set(hashes));
    }
    return builtinHashesPromise;
}

/** 源码是否与某个内置模板逐字一致（trim 后比对）：内置模板默认信任，免登记。 */
export async function isBuiltinTemplateSource(source: string): Promise<boolean> {
    if (!source.trim()) return false;
    return (await builtinTemplateHashes()).has(await hashModelScript(source));
}

/**
 * 脚本归属 scope 解析（登记与校验共用）：优先用 `channelId::modelName` 编码值；
 * 只有模型名时在配置的渠道里定位——请求配置的 baseUrl 已是渠道地址，同 baseUrl
 * 的候选优先，其次第一个含该模型的渠道；都定位不到时退回模型名本身（仍可登记，
 * 只是粒度退化为按模型名）。
 */
export function resolveModelScriptScope(config: AiConfig, modelValue?: string): string {
    const value = (modelValue ?? config.model).trim();
    const decoded = decodeChannelModel(value);
    if (decoded) return encodeChannelModel(decoded.channelId, decoded.model);
    const candidates = config.channels.filter((channel) => channel.models.some((model) => model.name === value));
    const channel = candidates.find((candidate) => candidate.baseUrl === config.baseUrl) || candidates[0];
    return channel ? encodeChannelModel(channel.id, value) : value;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function parseModelScriptTrust(raw: string | null): ModelScriptTrustRecord[] {
    if (!raw) return [];
    try {
        const value: unknown = JSON.parse(raw);
        if (!isRecord(value) || value.version !== MODEL_SCRIPT_TRUST_VERSION || !Array.isArray(value.records)) return [];
        const records: ModelScriptTrustRecord[] = [];
        for (const item of value.records) {
            if (!isRecord(item)) continue;
            const { scopeId, scriptHash, trustedAt } = item;
            if (typeof scopeId === "string" && scopeId && typeof scriptHash === "string" && scriptHash && typeof trustedAt === "string") {
                records.push({ scopeId, scriptHash, trustedAt });
            }
        }
        return records;
    } catch {
        return [];
    }
}

export function serializeModelScriptTrust(records: ModelScriptTrustRecord[]): string {
    return JSON.stringify({ version: MODEL_SCRIPT_TRUST_VERSION, records });
}

let recordsCache: ModelScriptTrustRecord[] | null = null;

async function loadTrustRecords(): Promise<ModelScriptTrustRecord[]> {
    if (!recordsCache) {
        recordsCache = parseModelScriptTrust(await localForageStorage.getItem(MODEL_SCRIPT_TRUST_STORAGE_KEY));
    }
    return recordsCache;
}

async function persistTrustRecords(records: ModelScriptTrustRecord[]) {
    recordsCache = records;
    await localForageStorage.setItem(MODEL_SCRIPT_TRUST_STORAGE_KEY, serializeModelScriptTrust(records));
}

export async function isScriptTrusted(scopeId: string, source: string): Promise<boolean> {
    if (!source.trim()) return false;
    const hash = await hashModelScript(source);
    const records = await loadTrustRecords();
    return records.some((record) => record.scopeId === scopeId && record.scriptHash === hash);
}

/** 登记信任：同一 scope + 同一哈希重复登记只刷新时间。 */
export async function trustScript(scopeId: string, source: string): Promise<void> {
    const hash = await hashModelScript(source);
    const records = await loadTrustRecords();
    const existing = records.find((record) => record.scopeId === scopeId && record.scriptHash === hash);
    if (existing) existing.trustedAt = new Date().toISOString();
    else records.push({ scopeId, scriptHash: hash, trustedAt: new Date().toISOString() });
    await persistTrustRecords(records);
}

/** 撤销信任：带 source 只撤该脚本的登记；不带 source 撤该 scope 的全部登记。 */
export async function revokeScript(scopeId: string, source?: string): Promise<void> {
    const records = await loadTrustRecords();
    const hash = source === undefined ? null : await hashModelScript(source);
    await persistTrustRecords(records.filter((record) => record.scopeId !== scopeId || (hash !== null && record.scriptHash !== hash)));
}

export async function getModelScriptTrustState(scopeId: string, source: string): Promise<ModelScriptTrustState> {
    if (await isBuiltinTemplateSource(source)) return "builtin";
    return (await isScriptTrusted(scopeId, source)) ? "trusted" : "untrusted";
}

/**
 * runModelPlugin 的执行前校验：内置模板与已登记信任的脚本放行；其余一律拒绝，
 * 抛带 code 的错误让调用方与 UI 能识别。已信任路径只有一次哈希 + 一次内存缓存
 * 命中（存储只在首次校验时读一次），不拖慢正常生成。
 */
export async function assertModelScriptTrusted(scopeId: string, source: string): Promise<void> {
    if ((await getModelScriptTrustState(scopeId, source)) !== "untrusted") return;
    const error = new Error(i18n.t("modelPlugin.untrustedScript")) as Error & { code: string };
    error.code = MODEL_SCRIPT_UNTRUSTED_CODE;
    throw error;
}
