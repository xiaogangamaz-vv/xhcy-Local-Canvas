/**
 * 音频解锁纯逻辑（收尾批泳道 C）：平台音频模型契约核查结论、输入守卫、
 * ASR 时间戳字幕组装与语义切分（文本模型二次处理）的 prompt/严格解析。
 *
 * 契约核查（2026-12-18，来源限于画布现有代码、workspace 平台规格文档、
 * 已注册连接器只读模型列表、公开目录/规格接口只读查询）：
 * - speech-2.8-hd/turbo：原生 POST /v1/t2a_v2 已接线（services/api/audio.ts），
 *   同步文本 <10000 字符，按计费字符计费。
 * - minimax-voice-design：公开目录在售；规格文档登记字段 prompt+preview_text；
 *   路由 POST /v1/voice_design（平台原生语音路由组）。计费：音色费在首次
 *   合成时收取，试听按字符计费。响应形态（voice_id 位置/试听音频形态）
 *   未在允许来源中登记——服务层防御解析 + 失败显形，不冒充已实测。
 * - minimax-voice-clone：公开目录在售；字段 file_id+voice_id、参考音频
 *   ≤20MB；路由 POST /v1/voice_clone，文件先经 POST /v1/files/upload 拿
 *   file_id（数字型 int64，解析须认数字不能只认字符串）。试听字段是
 *   text（≤1000 字符）+ model（带 text 时必填，合成模型 id），不是
 *   preview_text——旧字段名会被平台静默忽略、假成功无试听。计费同设计：
 *   音色费首次合成收，试听按字符。
 * - Speech-to-Text：公开目录在售；response_format 四种、文件 ≤50MB、
 *   按音频时长计费；路由 POST /v1/speech_to_text，multipart 直传文件
 *   （file+model+response_format）。旧「先上传拿 file_id 再 JSON 提交」
 *   两步法平台必 400，已改直传。时间戳粒度/字段名未登记——服务层防御
 *   解析，拿不到时间戳时只给纯文本并明示，不编造时间轴。
 * - 非生成类音频模型（Speech-to-Text / minimax-voice-design /
 *   minimax-voice-clone / minimax-audio-file）不是「文本→音频」生成模型：
 *   选中走生成入口必 400，音频生成选择器与默认挑选必须排除（入口在
 *   克隆/设计/ASR 弹窗），存量已选在发送前拦截点名。
 * - minimax-audio-file：仅出现在令牌模型列表、公开目录无此模型；既有侦察
 *   确认它是文件/音色列表类路由的计费 id，不是可独立调用的公开模型。
 * - pixverse-sound-effect：公开视频规格接口有完整契约，但它是「给一个视频
 *   源生成带音频的视频」（仅 720P、1–30 秒、结果是视频不是独立音频文件），
 *   属视频侧入口（泳道 D），不能冒充音频节点音效生成。
 * - pixverse-vibemv-agent：音频→音乐视频（需输入音频，含 lyric_text 等
 *   歌词参数），不是音乐生成；看图配乐仍无明确音乐契约，音乐继续门控。
 * - 音乐生成：公开目录无名称与契约都明确的音乐模型；时长/歌词参数随音乐
 *   门控，不提供假控件。
 */

export type AudioUnlockModelId = "speech-2.8-hd" | "speech-2.8-turbo" | "minimax-voice-design" | "minimax-voice-clone" | "Speech-to-Text" | "minimax-audio-file" | "pixverse-sound-effect" | "pixverse-vibemv-agent";

export type AudioContractStatus = "wired" | "wired-unverified-response" | "billing-id-only" | "video-side" | "gated-no-contract";

export type AudioModelContract = {
    id: AudioUnlockModelId;
    status: AudioContractStatus;
    /** 平台路由（相对 baseUrl 的 /v1 之后部分）；无独立路由时为空。 */
    route: string;
    inputLimit: string;
    outputShape: string;
    billingGuard: string;
};

export const AUDIO_MODEL_CONTRACTS: readonly AudioModelContract[] = [
    { id: "speech-2.8-hd", status: "wired", route: "/t2a_v2", inputLimit: "同步文本 <10000 字符", outputShape: "JSON data.audio hex", billingGuard: "按计费字符；克隆/设计音色首次合成另收音色费" },
    { id: "speech-2.8-turbo", status: "wired", route: "/t2a_v2", inputLimit: "同步文本 <10000 字符", outputShape: "JSON data.audio hex", billingGuard: "按计费字符；克隆/设计音色首次合成另收音色费" },
    { id: "minimax-voice-design", status: "wired-unverified-response", route: "/voice_design", inputLimit: "prompt + preview_text 必填；preview_text ≤500 字符", outputShape: "voice_id + 试听音频（形态未登记，防御解析）", billingGuard: "音色费首次合成收取；试听按字符计费；提交前须显式确认" },
    { id: "minimax-voice-clone", status: "wired-unverified-response", route: "/voice_clone", inputLimit: "file_id（数字型）+ voice_id；参考音频 ≤20MB；试听 text ≤1000 字符且须带 model", outputShape: "voice_id + 试听音频（形态未登记，防御解析）", billingGuard: "音色费首次合成收取；试听按所选合成模型计费；提交前须显式确认" },
    { id: "Speech-to-Text", status: "wired-unverified-response", route: "/speech_to_text", inputLimit: "multipart 直传文件 ≤50MB；response_format 四种（枚举未登记）", outputShape: "转写文本；时间戳粒度未登记，防御解析", billingGuard: "按音频时长计费；提交前须显式确认" },
    { id: "minimax-audio-file", status: "billing-id-only", route: "", inputLimit: "非公开模型", outputShape: "文件/音色列表类路由的计费 id", billingGuard: "不单独调用" },
    { id: "pixverse-sound-effect", status: "video-side", route: "", inputLimit: "一个视频源；仅 720P、1–30 秒", outputShape: "带音频的视频（非独立音频文件）", billingGuard: "按视频秒计费；入口在视频侧" },
    { id: "pixverse-vibemv-agent", status: "video-side", route: "", inputLimit: "一段输入音频；720P/1080P、10–360 秒；含 lyric_text", outputShape: "音乐视频（非音乐音频）", billingGuard: "按视频秒计费；入口在视频侧" },
] as const;

export function audioModelContract(id: string): AudioModelContract | undefined {
    return AUDIO_MODEL_CONTRACTS.find((item) => item.id === id);
}

/**
 * 非生成类音频模型 id（全名匹配、大小写不敏感）：转写/克隆/设计/文件计费 id
 * 都不能当「文本→音频」生成模型用，选中生成必 400。音频生成选择器、默认
 * 模型挑选与生成入口守卫共用这一份判定；它们的正经入口是克隆/设计/ASR 弹窗。
 */
const NON_GENERATIVE_AUDIO_MODEL_IDS = new Set(["speech-to-text", "minimax-voice-design", "voice-design", "minimax-voice-clone", "voice-clone", "minimax-audio-file", "audio-file"]);

export function isNonGenerativeAudioModel(name: string): boolean {
    return NON_GENERATIVE_AUDIO_MODEL_IDS.has(name.trim().toLowerCase());
}

/** 非生成类模型的中文去向（选择器排除明示与生成拦截共用，点名+替代路径）。 */
export function nonGenerativeAudioModelHint(name: string): string {
    const id = name.trim().toLowerCase();
    if (id === "speech-to-text") return "Speech-to-Text 是语音转写模型，不是音频生成模型：转写请走「ASR 字幕」入口，生成配音请改选 speech-2.8-hd/turbo 等生成模型。";
    if (id.includes("voice-clone")) return `${name.trim()} 是声音克隆模型，不是音频生成模型：克隆请走「声音克隆」入口，生成配音请改选 speech-2.8-hd/turbo 等生成模型。`;
    if (id.includes("voice-design")) return `${name.trim()} 是声音设计模型，不是音频生成模型：设计音色请走「声音设计」入口，生成配音请改选 speech-2.8-hd/turbo 等生成模型。`;
    return `${name.trim()} 是文件/音色列表类计费 id，不是可独立调用的音频生成模型：生成配音请改选 speech-2.8-hd/turbo 等生成模型。`;
}

/** 参考音频上限（克隆）：规格文档登记 ≤20MB。 */
export const VOICE_CLONE_MAX_BYTES = 20 * 1024 * 1024;
/** ASR 文件上限：规格文档登记 ≤50MB。 */
export const ASR_MAX_BYTES = 50 * 1024 * 1024;

export type AudioInputCheck = { ok: true } | { ok: false; reason: "empty" | "tooLarge" | "notAudio" };

/** 文件守卫：空文件、超上限、明显非音频 mime（有 mime 时）提交前拦截显形。 */
export function checkAudioFileInput(file: { size: number; type?: string }, maxBytes: number): AudioInputCheck {
    if (!Number.isFinite(file.size) || file.size <= 0) return { ok: false, reason: "empty" };
    if (file.size > maxBytes) return { ok: false, reason: "tooLarge" };
    if (file.type && !file.type.startsWith("audio/") && file.type !== "application/octet-stream") return { ok: false, reason: "notAudio" };
    return { ok: true };
}

/**
 * voice_id 建议值：克隆契约要求调用方给 voice_id，命名规则未登记，
 * 只做保守清洗（字母/数字/连字符/下划线，截断 64），不宣称平台必收；
 * 平台拒绝时错误原文显形，用户可改名重试（重试可能重复计费，UI 须提示）。
 */
export function suggestVoiceId(name: string, suffix: string): string {
    const base = name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48);
    const tail = suffix.replace(/[^a-z0-9]/gi, "").slice(0, 8) || "voice";
    return `${base || "my-voice"}-${tail}`.slice(0, 64);
}

/** 声音设计试听文本上限（MiniMax 公开口径 preview_text ≤500 字符；prompt 无公开上限，不编造拦截）。 */
export const VOICE_DESIGN_PREVIEW_MAX_CHARS = 500;
/** 声音克隆试听文本上限（MiniMax 公开口径 text ≤1000 字符，带 text 时 model 必填）。 */
export const VOICE_CLONE_PREVIEW_MAX_CHARS = 1000;

export function checkVoiceDesignInput(
    input: { prompt: string; previewText: string },
): { ok: true; prompt: string; previewText: string } | { ok: false; reason: "promptEmpty" | "previewEmpty" | "previewTooLong"; count?: number } {
    const prompt = input.prompt.trim();
    const previewText = input.previewText.trim();
    if (!prompt) return { ok: false, reason: "promptEmpty" };
    if (!previewText) return { ok: false, reason: "previewEmpty" };
    if (previewText.length > VOICE_DESIGN_PREVIEW_MAX_CHARS) return { ok: false, reason: "previewTooLong", count: previewText.length };
    return { ok: true, prompt, previewText };
}

/** 音效/音乐入口判定：独立音频音效与音乐生成均无契约，明示去向不冒充。 */
export function assessSfxMusicEntry(kind: "sfx" | "music"): { gated: true; reason: string; alternative: string } {
    if (kind === "sfx") {
        return {
            gated: true,
            reason: "平台的 pixverse-sound-effect 是给现有视频生成带音频的视频（结果是视频、不是独立音效文件），音频节点无法用它生成独立音效。",
            alternative: "给视频配音效请走视频节点的音效模式；独立音效文件仍等平台音频契约。",
        };
    }
    return {
        gated: true,
        reason: "平台公开目录暂无名称与契约都明确的音乐生成模型；pixverse-vibemv-agent 是把已有音频做成音乐视频，不是生成音乐。时长/歌词参数随音乐门控。",
        alternative: "看图配乐可先生成配乐提示词，复制去外部音乐工具生成后上传回音频节点。",
    };
}

/** ASR 词级时间戳（秒）：平台响应带 words 时才有，缺失即无词级粒度，不编造。 */
export type AsrWord = { startSec: number; endSec: number; text: string };

/** ASR 时间戳片段（秒）。words 为该段内的词级时间戳（响应带了才有）。 */
export type AsrSegment = { startSec: number; endSec: number; text: string; words?: AsrWord[] };

/** ASR 时间戳粒度：word=有词级时间戳，segment=只有段级，none=无时间戳。粗剪据此明示降级。 */
export function asrTimestampGranularity(segments: readonly AsrSegment[]): "word" | "segment" | "none" {
    if (!segments.length) return "none";
    return segments.some((segment) => segment.words?.length) ? "word" : "segment";
}

const asRecord = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function readNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
    for (const key of keys) {
        const value = record[key];
        if (typeof value === "number" && Number.isFinite(value)) return value;
        if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
    }
    return undefined;
}

/**
 * 防御解析 ASR 响应：文本取 text/result/transcript（顶层或 data/result/payload
 * 对象包裹内）；片段数组取 segments/sentences/utterances/words，时间字段认
 * start/end、start_time/end_time、begin_time/end_time、start_ms/end_ms。
 * 单位判定：字段名带 _ms 或 _time（begin_time/end_time/start_time）按毫秒；
 * start/end 裸数值 > 36000（10 小时秒数不可能）按毫秒、其余按秒。
 * 解析不到片段返回空数组——调用方明示无时间戳，不编造。
 */
export function parseAsrResponse(data: unknown): { text: string; segments: AsrSegment[] } {
    const root = asRecord(data) ?? {};
    // 响应包裹形态未登记：data / result / payload 任一为对象时都当内层容器找
    // 文本与片段（result 为字符串时是纯文本口径，textOf 处理）。
    const containers = [root, asRecord(root.data), asRecord(root.result), asRecord(root.payload)].filter((item): item is Record<string, unknown> => Boolean(item));
    const textOf = (record: Record<string, unknown>) => {
        for (const key of ["text", "result", "transcript", "content"]) {
            if (typeof record[key] === "string" && (record[key] as string).trim()) return (record[key] as string).trim();
        }
        return "";
    };
    const text = containers.map(textOf).find(Boolean) || "";
    const parseTimed = (item: unknown): AsrWord | null => {
        const record = asRecord(item);
        if (!record) return null;
        const segText = textOf(record) || (typeof record.word === "string" ? record.word.trim() : "");
        if (!segText) return null;
        const startMs = readNumber(record, ["start_ms", "begin_ms", "start_time", "begin_time"]);
        const endMs = readNumber(record, ["end_ms", "end_time"]);
        let start = startMs !== undefined ? startMs / 1000 : readNumber(record, ["start", "begin", "startSec"]);
        let end = endMs !== undefined ? endMs / 1000 : readNumber(record, ["end", "endSec"]);
        if (start === undefined || end === undefined) return null;
        if (start > 36000 || end > 36000) {
            start /= 1000;
            end /= 1000;
        }
        if (end <= start) return null;
        return { startSec: start, endSec: end, text: segText };
    };
    const parseWords = (value: unknown): AsrWord[] =>
        (Array.isArray(value) ? value : []).map(parseTimed).filter((word): word is AsrWord => Boolean(word)).sort((a, b) => a.startSec - b.startSec);
    const segmentArrays = containers.flatMap((container) => [container.segments, container.sentences, container.utterances]);
    const segments: AsrSegment[] = [];
    for (const candidate of segmentArrays) {
        if (!Array.isArray(candidate)) continue;
        for (const item of candidate) {
            const timed = parseTimed(item);
            if (!timed) continue;
            const record = asRecord(item);
            const words = record ? parseWords(record.words) : [];
            segments.push({ ...timed, ...(words.length ? { words } : {}) });
        }
        if (segments.length) break;
    }
    // 顶层 words：有段时按时间重叠挂回各段（词级粒度）；无段时词本身即片段（段级粒度，
    // 每词一段，粗剪仍可按词切，但粒度口径如实记为 segment——见 asrTimestampGranularity
    // 只认段内 words，避免把「词数组冒充段」说成完整词级转写）。
    const topWords = containers.map((container) => parseWords(container.words)).find((words) => words.length) || [];
    if (segments.length && topWords.length) {
        for (const segment of segments) {
            if (segment.words?.length) continue;
            const inside = topWords.filter((word) => word.startSec >= segment.startSec - 0.001 && word.endSec <= segment.endSec + 0.001);
            if (inside.length) segment.words = inside;
        }
    } else if (!segments.length && topWords.length) {
        segments.push(...topWords.map((word) => ({ ...word })));
    }
    segments.sort((a, b) => a.startSec - b.startSec);
    return { text: text || segments.map((segment) => segment.text).join(""), segments };
}

export type SubtitleCueLike = { startSec: number; endSec: number; text: string };

/**
 * ASR 片段 → 字幕 cue：相邻短片段合并（间隔 ≤0.4s 且合并后 ≤42 字、≤6s），
 * 超长片段按标点/字数拆分并按字数比例分配时间（近似，UI 须明示）。
 */
export function segmentsToCues(segments: readonly AsrSegment[], options?: { maxChars?: number; maxDurationSec?: number; mergeGapSec?: number }): SubtitleCueLike[] {
    const maxChars = options?.maxChars ?? 42;
    const maxDurationSec = options?.maxDurationSec ?? 6;
    const mergeGapSec = options?.mergeGapSec ?? 0.4;
    const cues: SubtitleCueLike[] = [];
    for (const segment of segments) {
        const text = segment.text.trim();
        if (!text || segment.endSec <= segment.startSec) continue;
        const last = cues[cues.length - 1];
        if (last && segment.startSec - last.endSec <= mergeGapSec && last.text.length + text.length <= maxChars && segment.endSec - last.startSec <= maxDurationSec) {
            last.endSec = segment.endSec;
            last.text = `${last.text}${needsSpace(last.text, text) ? " " : ""}${text}`;
            continue;
        }
        if (text.length <= maxChars && segment.endSec - segment.startSec <= maxDurationSec) {
            cues.push({ startSec: segment.startSec, endSec: segment.endSec, text });
            continue;
        }
        // 超长（字数或时长）：按句读标点切块，再按字数比例分时；
        // 仅时长超限时按所需段数收紧每块字数，保证真的拆开。
        const neededChunks = Math.max(1, Math.ceil((segment.endSec - segment.startSec) / maxDurationSec));
        const chunkChars = Math.min(maxChars, Math.max(1, Math.ceil(text.length / neededChunks)));
        const chunks = splitLongText(text, chunkChars);
        const totalChars = chunks.reduce((sum, chunk) => sum + chunk.length, 0) || 1;
        let cursor = segment.startSec;
        chunks.forEach((chunk, index) => {
            const end = index === chunks.length - 1 ? segment.endSec : cursor + ((segment.endSec - segment.startSec) * chunk.length) / totalChars;
            cues.push({ startSec: cursor, endSec: Math.max(end, cursor + 0.1), text: chunk });
            cursor = end;
        });
    }
    return cues;
}

const needsSpace = (a: string, b: string) => /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b);

export function splitLongText(text: string, maxChars: number): string[] {
    const parts = text.split(/(?<=[。！？!?；;，,、])/).map((part) => part.trim()).filter(Boolean);
    const chunks: string[] = [];
    for (const part of parts.length ? parts : [text]) {
        if (part.length <= maxChars) {
            const last = chunks[chunks.length - 1];
            if (last && last.length + part.length <= maxChars) chunks[chunks.length - 1] = last + part;
            else chunks.push(part);
        } else {
            for (let index = 0; index < part.length; index += maxChars) chunks.push(part.slice(index, index + maxChars));
        }
    }
    return chunks.length ? chunks : [text];
}

/**
 * 语义切分（文本模型二次处理）：把 ASR cue 按语义重新分组，时间轴只许
 * 引用原 cue 下标区间，解析端逐项校验（区间合法、按序覆盖、不重叠），
 * 畸形整单拒绝——文本模型不能编造时间戳。
 */
export function buildSemanticSplitPrompt(cues: readonly SubtitleCueLike[]): string {
    const lines = cues.map((cue, index) => `${index}: [${cue.startSec.toFixed(2)}-${cue.endSec.toFixed(2)}] ${cue.text}`).join("\n");
    return [
        "你是字幕编辑。下面是带时间戳的字幕条目（下标: [起-止秒] 文本）。请按语义把相邻条目重新分组：同一句话/同一语义单元放一组，每组总时长不超过 6 秒、文本不超过 42 字。",
        "只输出严格 JSON，不要解释：{\"groups\":[{\"from\":起始下标,\"to\":结束下标（含）}]}。groups 必须按下标顺序完整覆盖全部条目，不重叠、不遗漏。",
        lines,
    ].join("\n");
}

export function parseSemanticSplitResponse(answer: string, cues: readonly SubtitleCueLike[]): SubtitleCueLike[] {
    const cleaned = answer.replace(/```(?:json)?/gi, "").trim();
    let value: unknown;
    try {
        value = JSON.parse(cleaned);
    } catch {
        throw new Error(`语义切分响应不是合法 JSON，整单拒绝：${cleaned.slice(0, 120)}`);
    }
    const root = asRecord(value);
    if (!root || !Array.isArray(root.groups) || !root.groups.length) throw new Error("语义切分响应缺少 groups 数组，整单拒绝");
    const result: SubtitleCueLike[] = [];
    let expectedFrom = 0;
    for (const [index, item] of root.groups.entries()) {
        const record = asRecord(item);
        const from = record?.from;
        const to = record?.to;
        if (typeof from !== "number" || typeof to !== "number" || !Number.isInteger(from) || !Number.isInteger(to)) {
            throw new Error(`语义切分 groups[${index}] 的 from/to 须为整数下标，整单拒绝`);
        }
        if (from !== expectedFrom || to < from || to >= cues.length) {
            throw new Error(`语义切分 groups[${index}] 区间 ${from}-${to} 不按序覆盖（期望从 ${expectedFrom} 开始），整单拒绝`);
        }
        const slice = cues.slice(from, to + 1);
        result.push({
            startSec: slice[0].startSec,
            endSec: slice[slice.length - 1].endSec,
            text: slice.map((cue) => cue.text).join(needsSpace(slice[0].text, slice[1]?.text ?? "") ? " " : ""),
        });
        expectedFrom = to + 1;
    }
    if (expectedFrom !== cues.length) throw new Error(`语义切分未覆盖全部条目（覆盖到 ${expectedFrom - 1}，共 ${cues.length} 条），整单拒绝`);
    return result;
}
