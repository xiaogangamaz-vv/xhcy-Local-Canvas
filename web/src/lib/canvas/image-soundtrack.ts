/**
 * 看图配乐纯逻辑（第五批泳道E）：图片 → 文本通道生成结构化配乐提示词。
 * 平台暂无音乐生成模型：产物只是提示词（落文本节点，可复制去外部生成），
 * 音频节点明示门控，不冒充已生成音乐。LLM 调用不在这里发生，组件走既有文本
 * 通道（requestImageQuestion 带图）；本模块只管 prompt 构建与严格解析，
 * 畸形响应整单抛错显形，不落脏数据。
 */

export type SoundtrackPrompt = {
    /** 风格（如「治愈系钢琴氛围」）。 */
    style: string;
    /** 乐器清单（1–8 项）。 */
    instruments: string[];
    /** 节奏描述（如「舒缓流动」）。 */
    tempo: string;
    /** BPM 整数 [40, 240]。 */
    bpm: number;
    /** 可直接复制去外部音乐工具的完整提示词。 */
    prompt: string;
};

export const SOUNDTRACK_BPM_MIN = 40;
export const SOUNDTRACK_BPM_MAX = 240;
export const SOUNDTRACK_MAX_INSTRUMENTS = 8;

/** 配乐提示词生成指令：严格 JSON、字段口径写死，解析端逐项校验。 */
export function buildSoundtrackInstruction(): string {
    return [
        "你是影视配乐设计师。根据这张图片的画面氛围、色彩与情绪，设计一段背景音乐方案。",
        "只输出一个 JSON 对象，不要解释、不要 Markdown 代码围栏，格式严格如下：",
        '{"style":"音乐风格","instruments":["乐器1","乐器2"],"tempo":"节奏描述","bpm":90,"prompt":"可直接用于音乐生成工具的完整提示词"}',
        `要求：style 非空；instruments 为 1–${SOUNDTRACK_MAX_INSTRUMENTS} 个具体乐器名；tempo 非空；bpm 为 ${SOUNDTRACK_BPM_MIN}–${SOUNDTRACK_BPM_MAX} 的整数；prompt 非空且包含风格、乐器、节奏与情绪。`,
    ].join("\n");
}

/** 严格解析 LLM 响应：任一字段不合格整单抛错（带字段名），不部分接受。 */
export function parseSoundtrackPrompt(text: string): SoundtrackPrompt {
    const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    let value: unknown;
    try {
        value = JSON.parse(cleaned);
    } catch {
        throw new Error(`配乐提示词响应不是合法 JSON，整单拒绝：${cleaned.slice(0, 120)}`);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("配乐提示词响应不是 JSON 对象，整单拒绝");
    const raw = value as Record<string, unknown>;
    const style = typeof raw.style === "string" ? raw.style.trim() : "";
    if (!style) throw new Error("配乐提示词缺少 style，整单拒绝");
    if (!Array.isArray(raw.instruments) || !raw.instruments.length || raw.instruments.length > SOUNDTRACK_MAX_INSTRUMENTS) {
        throw new Error(`配乐提示词 instruments 须为 1–${SOUNDTRACK_MAX_INSTRUMENTS} 项数组，整单拒绝`);
    }
    const instruments = raw.instruments.map((item, index) => {
        const name = typeof item === "string" ? item.trim() : "";
        if (!name) throw new Error(`配乐提示词 instruments[${index}] 为空，整单拒绝`);
        return name;
    });
    const tempo = typeof raw.tempo === "string" ? raw.tempo.trim() : "";
    if (!tempo) throw new Error("配乐提示词缺少 tempo，整单拒绝");
    const bpm = typeof raw.bpm === "number" ? raw.bpm : Number(raw.bpm);
    if (!Number.isInteger(bpm) || bpm < SOUNDTRACK_BPM_MIN || bpm > SOUNDTRACK_BPM_MAX) {
        throw new Error(`配乐提示词 bpm 须为 ${SOUNDTRACK_BPM_MIN}–${SOUNDTRACK_BPM_MAX} 整数，整单拒绝`);
    }
    const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
    if (!prompt) throw new Error("配乐提示词缺少 prompt，整单拒绝");
    return { style, instruments, tempo, bpm, prompt };
}

/** 落文本节点的可读结构化文本（字段标签由调用方 i18n 注入，本函数只拼装）。 */
export function formatSoundtrackText(result: SoundtrackPrompt, labels: { style: string; instruments: string; tempo: string; bpm: string; prompt: string; gatedNote: string }): string {
    return [
        `${labels.style}：${result.style}`,
        `${labels.instruments}：${result.instruments.join("、")}`,
        `${labels.tempo}：${result.tempo}（${result.bpm} ${labels.bpm}）`,
        `${labels.prompt}：${result.prompt}`,
        labels.gatedNote,
    ].join("\n");
}
