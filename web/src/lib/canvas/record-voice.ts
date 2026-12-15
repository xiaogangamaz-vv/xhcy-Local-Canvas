/**
 * 录音注册音色纯逻辑（第五批泳道E）：朗读提示句、录音状态机、时长上限与保存校验。
 * 平台暂无声音克隆模型：录音只存为「我的音色」参考样本（接 voice-library 样本库），
 * 仅供试听对照，不发上游、不冒充克隆。降噪需上游音频处理 API，暂无，UI 明示门控。
 * 状态机不依赖 DOM/MediaRecorder，组件层负责 getUserMedia 与录制，单测覆盖转移表。
 */

/** 录音时长上限（秒）：到限自动停止并披露；样本试听用途，60 秒足够覆盖提示句。 */
export const RECORD_MAX_SEC = 60;
/** 最短有效录音（秒）：短于此视为误触，保存前拦截显形。 */
export const RECORD_MIN_SEC = 1;

/** 朗读提示句（多句可选，覆盖常用音素与语气；用户也可自由朗读）。 */
export const RECORD_PROMPT_SENTENCES = [
    "春风拂过湖面，远处的山影在晨光里慢慢清晰起来。",
    "请注意，会议改到下午三点半，请提前准备好材料。",
    "这件商品采用轻盈透气的面料，日常穿着舒适又百搭。",
    "他推开窗，听见雨声落在屋檐上，心里忽然安静下来。",
    "欢迎来到直播间，今天为大家带来三款高性价比好物。",
] as const;

export type RecordPhase = "idle" | "requesting" | "recording" | "recorded" | "saving" | "error";

export type RecordState = {
    phase: RecordPhase;
    /** 已录时长（秒，录制中由 tick 推进，停止时定格）。 */
    elapsedSec: number;
    /** 失败原文（权限拒绝/不支持/保存失败），error 态必有。 */
    error?: string;
    /** 是否因到达时长上限自动停止（UI 披露）。 */
    autoStopped?: boolean;
};

export const initialRecordState: RecordState = { phase: "idle", elapsedSec: 0 };

export type RecordEvent =
    | { type: "start" }
    | { type: "granted" }
    | { type: "denied"; error: string }
    | { type: "tick"; elapsedSec: number }
    | { type: "stop" }
    | { type: "rerecord" }
    | { type: "save" }
    | { type: "saved" }
    | { type: "saveFailed"; error: string }
    | { type: "reset" };

/**
 * 录音状态机：idle→requesting→recording→recorded→saving→idle（保存成功回 idle）。
 * tick 到达上限自动转 recorded 并标记 autoStopped；非法转移原样返回（同引用）。
 */
export function recordTransition(state: RecordState, event: RecordEvent): RecordState {
    switch (event.type) {
        case "start":
            return state.phase === "idle" || state.phase === "error" || state.phase === "recorded" ? { phase: "requesting", elapsedSec: 0 } : state;
        case "granted":
            return state.phase === "requesting" ? { phase: "recording", elapsedSec: 0 } : state;
        case "denied":
            return state.phase === "requesting" || state.phase === "recording" ? { phase: "error", elapsedSec: 0, error: event.error } : state;
        case "tick": {
            if (state.phase !== "recording") return state;
            const elapsedSec = Math.max(0, event.elapsedSec);
            if (elapsedSec >= RECORD_MAX_SEC) return { phase: "recorded", elapsedSec: RECORD_MAX_SEC, autoStopped: true };
            return { ...state, elapsedSec };
        }
        case "stop":
            return state.phase === "recording" ? { ...state, phase: "recorded" } : state;
        case "rerecord":
            return state.phase === "recorded" || state.phase === "error" ? { phase: "idle", elapsedSec: 0 } : state;
        case "save":
            return state.phase === "recorded" ? { ...state, phase: "saving" } : state;
        case "saved":
            return state.phase === "saving" ? { phase: "idle", elapsedSec: 0 } : state;
        case "saveFailed":
            return state.phase === "saving" ? { phase: "recorded", elapsedSec: state.elapsedSec, error: event.error } : state;
        case "reset":
            return state.phase === "idle" && state.elapsedSec === 0 ? state : { phase: "idle", elapsedSec: 0 };
    }
}

/** 保存前校验：名称非空、时长达最短；失败给机器可读原因，UI 显形。 */
export function validateRecordSave(input: { name: string; durationSec: number }): { ok: true; name: string } | { ok: false; reason: "nameEmpty" | "tooShort" } {
    const name = input.name.trim();
    if (!name) return { ok: false, reason: "nameEmpty" };
    if (!Number.isFinite(input.durationSec) || input.durationSec < RECORD_MIN_SEC) return { ok: false, reason: "tooShort" };
    return { ok: true, name };
}

/** MediaRecorder mime 候选（按序探测 isTypeSupported，组件层注入探测函数便于单测）。 */
export const RECORD_MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"] as const;

export function pickRecordMimeType(isSupported: (mime: string) => boolean): string | undefined {
    return RECORD_MIME_CANDIDATES.find((mime) => {
        try {
            return isSupported(mime);
        } catch {
            return false;
        }
    });
}
