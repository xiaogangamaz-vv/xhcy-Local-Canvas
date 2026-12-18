/**
 * 音色库（E1）：配音参数预设的跨项目存储，与主体库同一套落盘纪律——
 * 独立存储键 + version 信封 + 严格解析，损坏或未知版本整份拒绝（返回 corrupt 标记），
 * 不静默裁剪、不覆盖原文（见 subject-library.ts 的同款实现）。
 *
 * 预设的音色标识只允许取 audio-generation.ts 的 audioVoiceOptions——那是现有音频管线
 * （/audio/speech 的 voice 参数 + 插件脚本的 voice 入参）实际在用的唯一音色集合，
 * 渠道/模型能力在本仓库里没有更细的声明面，不许凭空编造音色名。某个上游模型若不
 * 支持切换音色（固定嗓音），预设里的 voice 会被上游忽略，此时本库实际退化为参数
 * 预设库（语速/格式/声音指令/模型），UI 文案已如实说明这一点。
 */

import { nanoid } from "nanoid";

import { audioFormatOptions, audioVoiceOptions, normalizeAudioSpeedValue } from "@/lib/audio-generation";
import { localForageStorage } from "@/lib/localforage-storage";

export const VOICE_LIBRARY_STORAGE_KEY = "xhcy-canvas:voice_library";
export const VOICE_LIBRARY_VERSION = 1;

/**
 * 存为音色的参考样本（泳道D）：生成/上传音频命名存入时记下样本出处。
 * 样本本身只是参考/试听，应用预设时不会把样本发给上游；真克隆走克隆入口
 * 拿 clonedVoiceId 后应用预设才真发声（见 VoicePreset.clonedVoiceId）。
 * 实际生效的仍是 voice/format/speed/instructions 参数组（UI 必须如实说明）。
 * storageKey 优先（本地媒体存储），content 只存非 data: 的短 URL，避免大 base64 进音色库。
 */
export type VoicePresetSample = {
    storageKey?: string;
    content?: string;
    durationMs?: number;
    mimeType?: string;
};

export type VoicePreset = {
    id: string;
    name: string;
    /** 音频模型 id（渠道里的模型名）；空字符串 = 用当前为音频能力选定的模型。 */
    model: string;
    /** 音色标识：必须是 audioVoiceOptions 里的值（渠道真支持的集合，见文件头）。 */
    voice: string;
    /** 输出格式：必须是 audioFormatOptions 里的值。 */
    format: string;
    /** 语速字符串，与 AiConfig.audioSpeed 同口径（normalizeAudioSpeedValue 归一）。 */
    speed: string;
    /** 声音指令（语气/风格描述），可空。 */
    instructions: string;
    /** 参考样本（存为音色时写入；纯参数预设无此字段，旧存量解析不受影响）。 */
    sample?: VoicePresetSample;
    /**
     * 平台真克隆/设计音色的 voice_id（收尾批泳道 C）：有此字段时应用预设把
     * audioVoice 设为该 id，走 MiniMax 原生合成真发声；voice 字段仍保留
     * OpenAI 形预设音色作无原生渠道时的回退。首次合成收音色费（平台口径）。
     */
    clonedVoiceId?: string;
    /** clonedVoiceId 来源：clone 克隆 / design 设计。 */
    clonedVoiceSource?: "clone" | "design";
    createdAt: string;
    updatedAt: string;
};

export type NewVoicePreset = {
    name: string;
    model?: string;
    voice: string;
    format: string;
    speed: string;
    instructions?: string;
    sample?: VoicePresetSample;
    clonedVoiceId?: string;
    clonedVoiceSource?: "clone" | "design";
};

/** 预设落到 AiConfig 上的参数组（与 buildAudioGenerationMetadata 读取的字段同名）。 */
export type VoicePresetConfig = {
    model: string;
    audioVoice: string;
    audioFormat: string;
    audioSpeed: string;
    audioInstructions: string;
};

const isKnownVoice = (value: unknown): value is string => typeof value === "string" && audioVoiceOptions.some((item) => item.value === value);
const isKnownFormat = (value: unknown): value is string => typeof value === "string" && audioFormatOptions.some((item) => item.value === value);

/** 速度字段的严格解析：必须是有限数字字符串，归一后返回；非法返回 null（整份拒绝用）。 */
function parseSpeed(value: unknown): string | null {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const speed = Number(value);
    if (!Number.isFinite(speed)) return null;
    return normalizeAudioSpeedValue(String(value));
}

/** 样本消毒：只留字符串/有限数，content 拒绝 data: 与超长串（防 base64 撑爆音色库）；无有效出处返回 undefined。 */
export function sanitizeVoiceSample(value: unknown): VoicePresetSample | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    const sample: VoicePresetSample = {};
    if (typeof raw.storageKey === "string" && raw.storageKey) sample.storageKey = raw.storageKey;
    if (typeof raw.content === "string" && raw.content && !raw.content.startsWith("data:") && raw.content.length <= 2048) sample.content = raw.content;
    if (typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs) && raw.durationMs >= 0) sample.durationMs = raw.durationMs;
    if (typeof raw.mimeType === "string" && raw.mimeType) sample.mimeType = raw.mimeType;
    return sample.storageKey || sample.content ? sample : undefined;
}

export function createVoicePreset(input: NewVoicePreset, options?: { id?: string; now?: string }): VoicePreset {
    const now = options?.now ?? new Date().toISOString();
    return {
        id: options?.id ?? nanoid(),
        name: input.name,
        model: typeof input.model === "string" ? input.model : "",
        voice: isKnownVoice(input.voice) ? input.voice : "alloy",
        format: isKnownFormat(input.format) ? input.format : "mp3",
        speed: parseSpeed(input.speed) ?? "1",
        instructions: typeof input.instructions === "string" ? input.instructions : "",
        ...(sanitizeVoiceSample(input.sample) ? { sample: sanitizeVoiceSample(input.sample) } : {}),
        ...(typeof input.clonedVoiceId === "string" && input.clonedVoiceId.trim() ? { clonedVoiceId: input.clonedVoiceId.trim(), clonedVoiceSource: input.clonedVoiceSource === "design" ? ("design" as const) : ("clone" as const) } : {}),
        createdAt: now,
        updatedAt: now,
    };
}

/** 不可变更新：命中才换新数组并刷新 updatedAt；未命中原样返回入参（同引用，调用方据此跳过落盘）。 */
export function updateVoicePreset(presets: VoicePreset[], id: string, patch: Partial<Omit<VoicePreset, "id" | "createdAt">>, now?: string): VoicePreset[] {
    if (!presets.some((preset) => preset.id === id)) return presets;
    return presets.map((preset) =>
        preset.id === id
            ? {
                  ...preset,
                  ...patch,
                  voice: patch.voice !== undefined ? (isKnownVoice(patch.voice) ? patch.voice : preset.voice) : preset.voice,
                  format: patch.format !== undefined ? (isKnownFormat(patch.format) ? patch.format : preset.format) : preset.format,
                  speed: patch.speed !== undefined ? (parseSpeed(patch.speed) ?? preset.speed) : preset.speed,
                  sample: patch.sample !== undefined ? sanitizeVoiceSample(patch.sample) : preset.sample,
                  clonedVoiceId: patch.clonedVoiceId !== undefined ? (patch.clonedVoiceId.trim() ? patch.clonedVoiceId.trim() : undefined) : preset.clonedVoiceId,
                  clonedVoiceSource: patch.clonedVoiceSource !== undefined ? patch.clonedVoiceSource : preset.clonedVoiceSource,
                  id: preset.id,
                  createdAt: preset.createdAt,
                  updatedAt: now ?? new Date().toISOString(),
              }
            : preset,
    );
}

export function removeVoicePreset(presets: VoicePreset[], id: string): VoicePreset[] {
    return presets.some((preset) => preset.id === id) ? presets.filter((preset) => preset.id !== id) : presets;
}

export function findVoicePreset(presets: VoicePreset[], id: string): VoicePreset | undefined {
    return presets.find((preset) => preset.id === id);
}

/** 把预设展开成可直接合并进 AiConfig 的参数组（model 为空时保留调用方当前模型，由调用方决定是否覆盖）。 */
export function voicePresetConfig(preset: VoicePreset): VoicePresetConfig {
    return {
        model: preset.model,
        audioVoice: preset.clonedVoiceId?.trim() ? preset.clonedVoiceId.trim() : preset.voice,
        audioFormat: preset.format,
        audioSpeed: preset.speed,
        audioInstructions: preset.instructions,
    };
}

export function serializeVoiceLibrary(presets: VoicePreset[]): string {
    return JSON.stringify({ version: VOICE_LIBRARY_VERSION, presets });
}

function parseVoicePreset(value: unknown): VoicePreset | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    if (typeof raw.id !== "string" || !raw.id) return null;
    if (typeof raw.name !== "string") return null;
    if (raw.model !== undefined && typeof raw.model !== "string") return null;
    // 音色/格式必须是渠道真支持集合里的值：出现未知值说明数据来自别的口径，整份拒绝而不是猜。
    if (!isKnownVoice(raw.voice)) return null;
    if (!isKnownFormat(raw.format)) return null;
    const speed = parseSpeed(raw.speed);
    if (speed === null) return null;
    if (raw.instructions !== undefined && typeof raw.instructions !== "string") return null;
    if (raw.sample !== undefined && (typeof raw.sample !== "object" || raw.sample === null || Array.isArray(raw.sample))) return null;
    const sample = raw.sample === undefined ? undefined : sanitizeVoiceSample(raw.sample);
    if (raw.sample !== undefined && !sample) return null;
    if (raw.clonedVoiceId !== undefined && (typeof raw.clonedVoiceId !== "string" || !raw.clonedVoiceId.trim() || raw.clonedVoiceId.length > 256)) return null;
    if (raw.clonedVoiceSource !== undefined && raw.clonedVoiceSource !== "clone" && raw.clonedVoiceSource !== "design") return null;
    if (typeof raw.createdAt !== "string" || typeof raw.updatedAt !== "string") return null;
    return {
        id: raw.id,
        name: raw.name,
        model: typeof raw.model === "string" ? raw.model : "",
        voice: raw.voice,
        format: raw.format,
        speed,
        instructions: typeof raw.instructions === "string" ? raw.instructions : "",
        ...(sample ? { sample } : {}),
        ...(typeof raw.clonedVoiceId === "string" && raw.clonedVoiceId.trim() ? { clonedVoiceId: raw.clonedVoiceId.trim(), clonedVoiceSource: raw.clonedVoiceSource === "design" ? ("design" as const) : ("clone" as const) } : {}),
        createdAt: raw.createdAt,
        updatedAt: raw.updatedAt,
    };
}

/** 解析落盘内容：版本不对、任一预设字段损坏 → 整份返回 null（拒绝，不部分接受）。 */
export function parseVoiceLibrary(raw: unknown): VoicePreset[] | null {
    let value: unknown = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const file = value as Record<string, unknown>;
    if (file.version !== VOICE_LIBRARY_VERSION) return null;
    if (!Array.isArray(file.presets)) return null;
    const presets: VoicePreset[] = [];
    for (const item of file.presets) {
        const preset = parseVoicePreset(item);
        if (!preset) return null;
        presets.push(preset);
    }
    return presets;
}

export type VoiceLibraryLoad = {
    presets: VoicePreset[];
    /** true = 存储里有内容但解析不过（损坏/未知版本/未知音色）；此时调用方应只读展示、禁止落盘覆盖原文。 */
    corrupt: boolean;
};

export async function loadVoiceLibrary(): Promise<VoiceLibraryLoad> {
    const raw = await localForageStorage.getItem(VOICE_LIBRARY_STORAGE_KEY);
    if (!raw) return { presets: [], corrupt: false };
    const presets = parseVoiceLibrary(raw);
    return presets ? { presets, corrupt: false } : { presets: [], corrupt: true };
}

export async function saveVoiceLibrary(presets: VoicePreset[]): Promise<void> {
    await localForageStorage.setItem(VOICE_LIBRARY_STORAGE_KEY, serializeVoiceLibrary(presets));
}
