export const audioVoiceOptions = [
    { value: "alloy", label: "Alloy" },
    { value: "ash", label: "Ash" },
    { value: "ballad", label: "Ballad" },
    { value: "coral", label: "Coral" },
    { value: "echo", label: "Echo" },
    { value: "fable", label: "Fable" },
    { value: "nova", label: "Nova" },
    { value: "onyx", label: "Onyx" },
    { value: "sage", label: "Sage" },
    { value: "shimmer", label: "Shimmer" },
    { value: "verse", label: "Verse" },
    { value: "marin", label: "Marin" },
    { value: "cedar", label: "Cedar" },
];

export const audioFormatOptions = [
    { value: "mp3", label: "MP3" },
    { value: "wav", label: "WAV" },
    { value: "opus", label: "Opus" },
    { value: "aac", label: "AAC" },
    { value: "flac", label: "FLAC" },
    { value: "pcm", label: "PCM" },
];

export function normalizeAudioVoiceValue(value: string) {
    return audioVoiceOptions.some((item) => item.value === value) ? value : "alloy";
}

export function normalizeAudioFormatValue(value: string) {
    return audioFormatOptions.some((item) => item.value === value) ? value : "mp3";
}

export function normalizeAudioSpeedValue(value: string) {
    const speed = Number(value);
    if (!Number.isFinite(speed)) return "1";
    return String(Math.max(0.25, Math.min(4, Number(speed.toFixed(2)))));
}

export function audioVoiceLabel(value: string) {
    const voice = normalizeAudioVoiceValue(value);
    return audioVoiceOptions.find((item) => item.value === voice)?.label || voice;
}

export function audioFormatLabel(value: string) {
    const format = normalizeAudioFormatValue(value);
    return audioFormatOptions.find((item) => item.value === format)?.label || format;
}

export function audioSpeedLabel(value: string) {
    return `${normalizeAudioSpeedValue(value)}x`;
}

/**
 * MiniMax 原生语音协议（平台 /v1/t2a_v2）专用口径，与 OpenAI 形 /audio/speech 完全不同：
 * - 音色是自由填写的 voice_id，不走 OpenAI 预设表，也没有「不在表内归一 alloy」这回事；
 * - 语速范围 [0.5, 2]（上游 voice_setting.speed 口径），比 OpenAI 形的 [0.25, 4] 窄；
 * - 格式只收 mp3 / wav / flac / pcm（HD 系文档口径）：opus 在 HD 系未证实、aac 原生无对应，都不提供；
 * - 没有 instructions 对应字段，原生分支不发送。
 */
export const minimaxAudioFormatOptions = audioFormatOptions.filter((item) => ["mp3", "wav", "flac", "pcm"].includes(item.value));

export function isMinimaxAudioFormat(format: string) {
    return minimaxAudioFormatOptions.some((item) => item.value === format);
}

export function normalizeMinimaxAudioSpeedValue(value: string) {
    const speed = Number(value);
    if (!Number.isFinite(speed)) return "1";
    return String(Math.max(0.5, Math.min(2, Number(speed.toFixed(2)))));
}

/** 平台按公开模型名硬拒这两个模型走通用 /audio/speech（400「only available on its speech route」），只能走原生协议。 */
export function isDedicatedMinimaxSpeechModel(model: string) {
    const name = model.trim();
    return name === "speech-2.8-hd" || name === "speech-2.8-turbo";
}

/**
 * 组装原生同步合成 body：绝不带 output_format（平台回写清洗会把 url 形态的音频置空），
 * 固定非流式（画布音频管线要一次性 Blob）；instructions 无对应字段，不发送。
 */
export function buildMinimaxSpeechBody(input: { model: string; text: string; voiceId: string; speed: number; format: string }) {
    return {
        model: input.model,
        text: input.text,
        stream: false,
        voice_setting: { voice_id: input.voiceId, speed: input.speed },
        audio_setting: { format: input.format },
    };
}

/** hex 字符串解码为字节：空串、奇数长度、含非 hex 字符都回 null（由调用方抛明确错误，不假成功）。 */
export function hexToBytes(hex: string): Uint8Array | null {
    const normalized = hex.trim();
    if (!normalized || normalized.length % 2 !== 0 || /[^0-9a-fA-F]/.test(normalized)) return null;
    const bytes = new Uint8Array(normalized.length / 2);
    for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Number.parseInt(normalized.slice(index * 2, index * 2 + 2), 16);
    }
    return bytes;
}

export function audioMimeType(format: string) {
    if (format === "wav") return "audio/wav";
    if (format === "opus") return "audio/opus";
    if (format === "aac") return "audio/aac";
    if (format === "flac") return "audio/flac";
    if (format === "pcm") return "audio/pcm";
    return "audio/mpeg";
}
