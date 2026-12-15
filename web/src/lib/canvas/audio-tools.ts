/**
 * 音频工具纯函数层（ComfyReel 第二批泳道D）：波形峰值、截取/变速/切分的 PCM 运算、
 * WAV 编码、音频工具栏自定义配置。全部不依赖 DOM/Web Audio，输入是已解码的声道
 * Float32Array，组件层负责 decodeAudioData 与落节点，单测用合成 PCM 覆盖。
 *
 * 边界值（汇报已注明）：解码上限 64MB 源文件 / 30 分钟时长，超限组件层明示并回退
 * 原生播放器，不硬解码卡死；截取最短 0.1s；变速 0.5×–2× 为重采样（音调随速度变化，
 * 不是保调变速，UI 必须明示）；停顿切分默认阈值 -40dB、最短静音 400ms、最短片段 300ms。
 */

export const AUDIO_DECODE_MAX_BYTES = 64 * 1024 * 1024;
export const AUDIO_DECODE_MAX_DURATION_SEC = 30 * 60;
export const AUDIO_TRIM_MIN_SEC = 0.1;
export const AUDIO_SPEED_MIN = 0.5;
export const AUDIO_SPEED_MAX = 2;
export const AUDIO_SPLIT_DEFAULTS = { thresholdDb: -40, minSilenceMs: 400, minSegmentMs: 300, windowMs: 20 } as const;
export const AUDIO_SPLIT_MAX_SEGMENTS = 200;

export type AudioRange = { start: number; end: number };

/** 波形峰值：每桶取所有声道绝对值最大值，归一到 0–1（全静音时全 0，不除零）。 */
export function computePeaks(channels: Float32Array[], buckets: number): number[] {
    const length = channels[0]?.length ?? 0;
    if (!length || buckets <= 0) return [];
    const peaks = new Array<number>(buckets).fill(0);
    let max = 0;
    for (let bucket = 0; bucket < buckets; bucket++) {
        const from = Math.floor((bucket * length) / buckets);
        const to = Math.max(from + 1, Math.floor(((bucket + 1) * length) / buckets));
        let peak = 0;
        for (const channel of channels) {
            for (let i = from; i < to && i < channel.length; i++) {
                const value = Math.abs(channel[i]);
                if (value > peak) peak = value;
            }
        }
        peaks[bucket] = peak;
        if (peak > max) max = peak;
    }
    if (max > 0) for (let i = 0; i < peaks.length; i++) peaks[i] /= max;
    return peaks;
}

export type RangeValidation = { ok: true; range: AudioRange } | { ok: false; reason: "empty" | "order" | "tooShort" | "outOfBounds" };

/** 截取区间校验：起<止、在时长内、最短 AUDIO_TRIM_MIN_SEC；失败给机器可读原因，UI 显形。 */
export function validateTrimRange(start: number, end: number, duration: number, minSec = AUDIO_TRIM_MIN_SEC): RangeValidation {
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(duration) || duration <= 0) return { ok: false, reason: "empty" };
    if (start < 0 || end > duration + 1e-6) return { ok: false, reason: "outOfBounds" };
    if (end <= start) return { ok: false, reason: "order" };
    if (end - start < minSec) return { ok: false, reason: "tooShort" };
    return { ok: true, range: { start, end: Math.min(end, duration) } };
}

/** 按秒区间切 PCM（返回新数组，不改原声道）。 */
export function sliceChannels(channels: Float32Array[], sampleRate: number, range: AudioRange): Float32Array[] {
    const from = Math.max(0, Math.floor(range.start * sampleRate));
    const to = Math.min(channels[0]?.length ?? 0, Math.ceil(range.end * sampleRate));
    return channels.map((channel) => channel.slice(from, Math.max(from, to)));
}

/**
 * 变速 = 线性插值重采样：rate>1 变快变短、音调升高；rate<1 变慢变长、音调降低。
 * 不是保调（time-stretch）算法，调用方 UI 必须明示音调变化。rate 钳到 [0.5, 2]。
 */
export function resampleSpeed(channels: Float32Array[], rate: number): Float32Array[] {
    const clamped = Math.max(AUDIO_SPEED_MIN, Math.min(AUDIO_SPEED_MAX, Number.isFinite(rate) ? rate : 1));
    return channels.map((channel) => {
        if (!channel.length || clamped === 1) return channel.slice();
        const outLength = Math.max(1, Math.round(channel.length / clamped));
        const out = new Float32Array(outLength);
        for (let i = 0; i < outLength; i++) {
            const pos = i * clamped;
            const index = Math.floor(pos);
            const frac = pos - index;
            const a = channel[Math.min(index, channel.length - 1)];
            const b = channel[Math.min(index + 1, channel.length - 1)];
            out[i] = a + (b - a) * frac;
        }
        return out;
    });
}

export type SilenceSplitOptions = { thresholdDb?: number; minSilenceMs?: number; minSegmentMs?: number; windowMs?: number };

/**
 * 停顿切分：按 windowMs 窗口算 RMS（dBFS），低于 thresholdDb 视为静音；
 * 长度 ≥ minSilenceMs 的静音段作切分点，产出非静音片段区间（秒，含首尾静音裁剪）；
 * 短于 minSegmentMs 的片段并入相邻片段（优先并入前一段），避免碎片。
 * 全静音/无有效片段返回 []，UI 明示原因而不是落空节点。
 */
export function detectSilenceSplits(channels: Float32Array[], sampleRate: number, options: SilenceSplitOptions = {}): AudioRange[] {
    const thresholdDb = options.thresholdDb ?? AUDIO_SPLIT_DEFAULTS.thresholdDb;
    const minSilenceMs = options.minSilenceMs ?? AUDIO_SPLIT_DEFAULTS.minSilenceMs;
    const minSegmentMs = options.minSegmentMs ?? AUDIO_SPLIT_DEFAULTS.minSegmentMs;
    const windowMs = options.windowMs ?? AUDIO_SPLIT_DEFAULTS.windowMs;
    const length = channels[0]?.length ?? 0;
    if (!length || sampleRate <= 0) return [];
    const windowSize = Math.max(1, Math.round((windowMs / 1000) * sampleRate));
    const windowCount = Math.ceil(length / windowSize);
    const threshold = Math.pow(10, thresholdDb / 20);
    const silent: boolean[] = [];
    for (let w = 0; w < windowCount; w++) {
        const from = w * windowSize;
        const to = Math.min(length, from + windowSize);
        let sum = 0;
        let count = 0;
        for (const channel of channels) {
            for (let i = from; i < to; i++) {
                sum += channel[i] * channel[i];
                count++;
            }
        }
        silent.push(count === 0 || Math.sqrt(sum / count) < threshold);
    }
    const minSilenceWindows = Math.max(1, Math.round(minSilenceMs / windowMs));
    // 找静音段（窗口下标区间），只保留够长的作分隔。
    const separators: { from: number; to: number }[] = [];
    let runStart = -1;
    for (let w = 0; w <= windowCount; w++) {
        const isSilent = w < windowCount && silent[w];
        if (isSilent && runStart < 0) runStart = w;
        if (!isSilent && runStart >= 0) {
            if (w - runStart >= minSilenceWindows) separators.push({ from: runStart, to: w });
            runStart = -1;
        }
    }
    const duration = length / sampleRate;
    const ranges: AudioRange[] = [];
    let cursor = 0;
    for (const sep of separators) {
        const segEnd = (sep.from * windowSize) / sampleRate;
        if (segEnd > cursor) ranges.push({ start: cursor, end: Math.min(segEnd, duration) });
        cursor = (sep.to * windowSize) / sampleRate;
    }
    if (cursor < duration) ranges.push({ start: cursor, end: duration });
    // 裁掉纯静音的首尾段（窗口级：段内全静音即丢弃），再合并过短片段。
    const voiced = ranges.filter((range) => {
        const from = Math.floor((range.start * sampleRate) / windowSize);
        const to = Math.ceil((range.end * sampleRate) / windowSize);
        for (let w = from; w < to && w < windowCount; w++) if (!silent[w]) return true;
        return false;
    });
    const minSegmentSec = minSegmentMs / 1000;
    const merged: AudioRange[] = [];
    for (const range of voiced) {
        const prev = merged[merged.length - 1];
        if (prev && range.end - range.start < minSegmentSec) prev.end = range.end;
        else if (prev && prev.end - prev.start < minSegmentSec) prev.end = range.end;
        else merged.push({ ...range });
    }
    return merged.slice(0, AUDIO_SPLIT_MAX_SEGMENTS);
}

export type ManualSplitValidation = { ok: true; ranges: AudioRange[] } | { ok: false; reason: "noPoints" | "tooShort" | "outOfBounds" };

/** 自定义切分：手动打点（秒）→ 片段区间；点须在 (0, duration) 内、每段 ≥ minSegmentSec。 */
export function manualSplitRanges(duration: number, points: number[], minSegmentSec = AUDIO_TRIM_MIN_SEC): ManualSplitValidation {
    const sorted = [...new Set(points.filter((point) => Number.isFinite(point)))].sort((a, b) => a - b);
    if (!sorted.length) return { ok: false, reason: "noPoints" };
    if (sorted.some((point) => point <= 0 || point >= duration)) return { ok: false, reason: "outOfBounds" };
    const bounds = [0, ...sorted, duration];
    const ranges: AudioRange[] = [];
    for (let i = 0; i < bounds.length - 1; i++) {
        if (bounds[i + 1] - bounds[i] < minSegmentSec) return { ok: false, reason: "tooShort" };
        ranges.push({ start: bounds[i], end: bounds[i + 1] });
    }
    return { ok: true, ranges };
}

/** 16-bit PCM WAV 编码（交织声道）；截取/变速/切分产物统一落 WAV，UI 注明格式。 */
export function encodeWav(channels: Float32Array[], sampleRate: number): Uint8Array {
    const channelCount = Math.max(1, channels.length);
    const frames = channels[0]?.length ?? 0;
    const bytesPerSample = 2;
    const dataBytes = frames * channelCount * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buffer);
    const writeAscii = (offset: number, text: string) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    writeAscii(0, "RIFF");
    view.setUint32(4, 36 + dataBytes, true);
    writeAscii(8, "WAVE");
    writeAscii(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, channelCount, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channelCount * bytesPerSample, true);
    view.setUint16(32, channelCount * bytesPerSample, true);
    view.setUint16(34, 16, true);
    writeAscii(36, "data");
    view.setUint32(40, dataBytes, true);
    let offset = 44;
    for (let frame = 0; frame < frames; frame++) {
        for (let channel = 0; channel < channelCount; channel++) {
            const sample = Math.max(-1, Math.min(1, channels[channel]?.[frame] ?? 0));
            view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
            offset += 2;
        }
    }
    return new Uint8Array(buffer);
}

export const AUDIO_GAIN_MIN_DB = -24;
export const AUDIO_GAIN_MAX_DB = 24;

/**
 * 音量增益（后处理，落新节点）：按 dB 乘增益系数并硬钳 [-1, 1] 防爆音；
 * dB 钳到 [-24, +24]，0dB 原样复制。增益过大会削波，UI 必须明示。
 */
export function applyGainDb(channels: Float32Array[], gainDb: number): Float32Array[] {
    const clamped = Math.max(AUDIO_GAIN_MIN_DB, Math.min(AUDIO_GAIN_MAX_DB, Number.isFinite(gainDb) ? gainDb : 0));
    const factor = Math.pow(10, clamped / 20);
    return channels.map((channel) => {
        if (clamped === 0) return channel.slice();
        const out = new Float32Array(channel.length);
        for (let i = 0; i < channel.length; i++) out[i] = Math.max(-1, Math.min(1, channel[i] * factor));
        return out;
    });
}

export function formatAudioTime(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00.0";
    const minutes = Math.floor(seconds / 60);
    const rest = seconds - minutes * 60;
    return `${minutes}:${rest.toFixed(1).padStart(4, "0")}`;
}

/** 解码前置校验：源文件字节数超限直接拒绝解码（组件回退原生播放器并明示）。 */
export function audioDecodeGate(bytes: number | undefined): { ok: true } | { ok: false; reason: "tooLarge" } {
    return bytes !== undefined && bytes > AUDIO_DECODE_MAX_BYTES ? { ok: false, reason: "tooLarge" } : { ok: true };
}

/* ---------------- 音频工具栏自定义（仿第一批图片工具栏口径） ---------------- */

export type AudioToolId = "trim" | "speed" | "split" | "gain" | "saveVoice" | "download";
export const AUDIO_TOOL_IDS: AudioToolId[] = ["trim", "speed", "split", "gain", "saveVoice", "download"];
export const AUDIO_QUICK_TOOLS_STORAGE_KEY = "canvas-audio-quick-tools-v1";

export type AudioQuickToolsConfig = { ids: AudioToolId[]; showLabels: boolean };

export function resetAudioQuickToolsConfig(): AudioQuickToolsConfig {
    return { ids: [...AUDIO_TOOL_IDS], showLabels: true };
}

/** 顺序口径同图片工具栏：保留存量顺序、去重、过滤未知 id；缺失工具不自动补入。 */
export function normalizeAudioQuickToolIds(value: unknown[]): AudioToolId[] {
    const known = new Set<string>(AUDIO_TOOL_IDS);
    const seen = new Set<AudioToolId>();
    const result: AudioToolId[] = [];
    for (const item of value) {
        if (typeof item !== "string" || !known.has(item) || seen.has(item as AudioToolId)) continue;
        seen.add(item as AudioToolId);
        result.push(item as AudioToolId);
    }
    return result;
}

export function readAudioQuickToolsConfig(value: unknown): AudioQuickToolsConfig {
    if (Array.isArray(value)) return { ids: normalizeAudioQuickToolIds(value), showLabels: true };
    if (!value || typeof value !== "object") return resetAudioQuickToolsConfig();
    const data = value as Partial<AudioQuickToolsConfig>;
    return {
        ids: Array.isArray(data.ids) ? normalizeAudioQuickToolIds(data.ids) : [...AUDIO_TOOL_IDS],
        showLabels: data.showLabels !== false,
    };
}

export function moveAudioQuickToolId(ids: AudioToolId[], id: AudioToolId, direction: -1 | 1): AudioToolId[] {
    const index = ids.indexOf(id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return ids;
    const next = [...ids];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
}

export function setAudioQuickToolVisible(ids: AudioToolId[], id: AudioToolId, visible: boolean): AudioToolId[] {
    const present = ids.includes(id);
    if (visible === present) return ids;
    return visible ? [...ids, id] : ids.filter((item) => item !== id);
}
