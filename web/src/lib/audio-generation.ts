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
 * MiniMax 原生语音的可选参数（第五批泳道E核实，公开 t2a_v2 口径，多源一致）：
 * - voice_setting.emotion：happy/sad/angry/fearful/disgusted/surprised/calm；
 *   fluent/whisper 仅 speech-2.6 系、speech-2.8 系不支持 whisper，平台在售为
 *   speech-2.8-hd/turbo，故不提供这两值（选了也会被上游拒/忽略，不做假控件）。
 * - voice_setting.pitch：整数 [-12, 12]，0 = 原音高；voice_setting.vol：(0, 10]，默认 1。
 * - voice_modify.pitch/intensity/timbre：整数 [-100, 100]；sound_effects 单选
 *   spacious_echo/auditorium_echo/lofi_telephone/robotic。voice_modify 仅支持
 *   mp3/wav/flac（非流式），pcm 下发送会被上游拒，请求层提前拦截显形。
 * - 稳定性（stability）、停顿标记：t2a_v2 公开口径无对应参数，不提供控件（UI 明示门控）。
 * 全部可选且「默认不发送」：未设置/等于上游默认值时不进请求体，老请求体逐字节不变。
 */
export const minimaxEmotionOptions = ["happy", "sad", "angry", "fearful", "disgusted", "surprised", "calm"] as const;
export type MinimaxEmotion = (typeof minimaxEmotionOptions)[number];
export const minimaxSoundEffectOptions = ["spacious_echo", "auditorium_echo", "lofi_telephone", "robotic"] as const;
export type MinimaxSoundEffect = (typeof minimaxSoundEffectOptions)[number];

/** 语音参数组（字符串口径与 AiConfig/节点 metadata 同形；空串/缺省 = 未设置不发送）。 */
export type MinimaxVoiceParams = {
    emotion?: string;
    pitch?: string;
    vol?: string;
    modifyPitch?: string;
    modifyIntensity?: string;
    modifyTimbre?: string;
    soundEffect?: string;
};

const clampInt = (value: string | undefined, min: number, max: number): number | undefined => {
    if (value === undefined || value.trim() === "") return undefined;
    const num = Number(value);
    if (!Number.isFinite(num)) return undefined;
    return Math.max(min, Math.min(max, Math.round(num)));
};

/** 归一后的可发送参数：非法枚举丢弃、数值钳位取整、等于上游默认值的字段省略。 */
export function normalizeMinimaxVoiceParams(params: MinimaxVoiceParams) {
    const emotion = minimaxEmotionOptions.includes(params.emotion as MinimaxEmotion) ? (params.emotion as MinimaxEmotion) : undefined;
    const pitchRaw = clampInt(params.pitch, -12, 12);
    const volNum = params.vol === undefined || params.vol.trim() === "" ? NaN : Number(params.vol);
    const vol = Number.isFinite(volNum) ? Math.max(0.1, Math.min(10, Number(volNum.toFixed(2)))) : undefined;
    const modifyPitch = clampInt(params.modifyPitch, -100, 100);
    const modifyIntensity = clampInt(params.modifyIntensity, -100, 100);
    const modifyTimbre = clampInt(params.modifyTimbre, -100, 100);
    const soundEffect = minimaxSoundEffectOptions.includes(params.soundEffect as MinimaxSoundEffect) ? (params.soundEffect as MinimaxSoundEffect) : undefined;
    return {
        ...(emotion ? { emotion } : {}),
        ...(pitchRaw ? { pitch: pitchRaw } : {}),
        ...(vol !== undefined && vol !== 1 ? { vol } : {}),
        modify: {
            ...(modifyPitch ? { pitch: modifyPitch } : {}),
            ...(modifyIntensity ? { intensity: modifyIntensity } : {}),
            ...(modifyTimbre ? { timbre: modifyTimbre } : {}),
            ...(soundEffect ? { sound_effects: soundEffect } : {}),
        },
    };
}

/** 是否带 voice_modify（pcm 格式拦截判定用）。 */
export function hasMinimaxVoiceModify(params: MinimaxVoiceParams): boolean {
    return Object.keys(normalizeMinimaxVoiceParams(params).modify).length > 0;
}

/**
 * 组装原生同步合成 body：绝不带 output_format（平台回写清洗会把 url 形态的音频置空），
 * 固定非流式（画布音频管线要一次性 Blob）；instructions 无对应字段，不发送。
 * params 缺省/全默认时与旧版请求体完全一致。
 */
export const MINIMAX_SPEECH_TEXT_LIMIT = 10000;

export function buildMinimaxSpeechBody(input: { model: string; text: string; voiceId: string; speed: number; format: string; params?: MinimaxVoiceParams }) {
    // speech-2.8 同步文本须 <10000 字符（登记口径）：组装层拦截，不发出去吃上游拒绝/计费。
    if (isDedicatedMinimaxSpeechModel(input.model) && input.text.length >= MINIMAX_SPEECH_TEXT_LIMIT) {
        throw new Error(`模型 ${input.model} 同步文本须少于 ${MINIMAX_SPEECH_TEXT_LIMIT} 字符，当前 ${input.text.length} 字符；请删减或分段后再生成（未提交、未计费）。`);
    }
    const { modify, ...voiceParams } = normalizeMinimaxVoiceParams(input.params ?? {});
    return {
        model: input.model,
        text: input.text,
        stream: false,
        voice_setting: { voice_id: input.voiceId, speed: input.speed, ...voiceParams },
        ...(Object.keys(modify).length ? { voice_modify: modify } : {}),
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
