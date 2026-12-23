/**
 * 角色音色样本校验（角色卡形态批，纯逻辑）：时长口径与角色卡音色区提示一致——
 * 2–15.2 秒可用、建议 ≤5 秒（超建议只警告不拦截）；格式认常见音频扩展名/MIME；
 * 大小上限与声音克隆上传口径一致（≤20MB，见 canvas-audio-unlock-dialog）。
 * 时长读不出（浏览器解不了该编码）时拦截并明示，不把未校验的样本落进角色卡。
 */

export const CHARACTER_VOICE_MIN_SEC = 2;
export const CHARACTER_VOICE_MAX_SEC = 15.2;
export const CHARACTER_VOICE_SUGGEST_SEC = 5;
export const CHARACTER_VOICE_MAX_BYTES = 20 * 1024 * 1024;

export const CHARACTER_VOICE_ACCEPT = ".mp3,.wav,.m4a,.aac,.ogg,.oga,.flac,.webm,audio/*";

const ACCEPTED_EXTENSIONS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "webm"]);

export type CharacterVoiceRejectReason = "format" | "size" | "tooShort" | "tooLong" | "unknownDuration";

export type CharacterVoiceValidation = {
    ok: boolean;
    reason?: CharacterVoiceRejectReason;
    /** 可用但超过建议时长（>5 秒）：落卡同时给警告，不拦截。 */
    overSuggested?: boolean;
};

export function isAcceptedCharacterVoiceFile(name: string, mimeType: string): boolean {
    if (mimeType.toLowerCase().startsWith("audio/")) return true;
    const ext = name.trim().toLowerCase().split(".").pop() ?? "";
    return ACCEPTED_EXTENSIONS.has(ext);
}

/**
 * 校验一份音色样本。durationSec 为浏览器读出的时长（读不出传 null/undefined/NaN）。
 * 边界含等号：恰 2 秒、恰 15.2 秒可用；15.2 以上（含浮点误差外）拦截。
 */
export function validateCharacterVoiceSample(input: { name: string; mimeType: string; bytes: number; durationSec?: number | null }): CharacterVoiceValidation {
    if (!isAcceptedCharacterVoiceFile(input.name, input.mimeType)) return { ok: false, reason: "format" };
    if (input.bytes > CHARACTER_VOICE_MAX_BYTES) return { ok: false, reason: "size" };
    const duration = input.durationSec;
    if (duration == null || !Number.isFinite(duration) || duration <= 0) return { ok: false, reason: "unknownDuration" };
    if (duration < CHARACTER_VOICE_MIN_SEC) return { ok: false, reason: "tooShort" };
    if (duration > CHARACTER_VOICE_MAX_SEC + 0.001) return { ok: false, reason: "tooLong" };
    return { ok: true, overSuggested: duration > CHARACTER_VOICE_SUGGEST_SEC };
}

/** 时长标签：3.2 秒 / 12 秒（一位小数，去尾零）。 */
export function characterVoiceDurationLabel(durationMs?: number): string {
    if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return "";
    const sec = Math.round(durationMs / 100) / 10;
    return `${Number.isInteger(sec) ? sec.toFixed(0) : sec.toFixed(1)}s`;
}
