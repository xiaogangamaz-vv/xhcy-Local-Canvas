// 详情页（长图）编排：结构方案 → 逐屏配图 → 前端合成带字屏 → 拼成长图导出。
// 文字一律由 canvas 绘制，不指望模型出字（模型出的字不可靠、也无法编辑）。
import type { CanvasNodeContext } from "../../sdk/src/types";
import { generatePlanWithCanvas, generateShotImageWithCanvas } from "./engine";

export type DetailPlatform = "taobao" | "jd" | "douyin" | "amazon-aplus";

export type ScreenKind = "hero" | "pain" | "feature" | "detail" | "spec" | "compare" | "scene" | "package" | "service";

export type DetailScreen = {
    id: string;
    kind: ScreenKind | string;
    headline: string;
    subhead?: string;
    bullets?: string[];
    imagePrompt: string;
    rawImageUrl?: string; // 模型出的原始配图（不带字）
    imageDataUrl?: string; // 合成后的整屏图（带字）
    status?: "idle" | "generating" | "done" | "error";
    message?: string;
};

export type DetailPageMeta = {
    platform: DetailPlatform;
    productName: string;
    sellingPoints: string;
    styleText: string;
    screenCount: number;
    productImageDataUrl?: string;
    canvasImageModel?: string;
    canvasTextModel?: string;
    screens: DetailScreen[];
    longImageDataUrl?: string;
    status?: "idle" | "planning" | "generating" | "done" | "error";
    statusMessage?: string;
};

export type PlatformPreset = {
    key: DetailPlatform;
    label: string;
    width: number;
    screenHeight: number;
    defaultCount: number;
    stitch: boolean; // 是否拼长图（A+ 是模块图，不拼）
    kinds: Array<{ kind: ScreenKind; hint: string }>;
    note: string;
};

export const PLATFORM_PRESETS: Record<DetailPlatform, PlatformPreset> = {
    taobao: {
        key: "taobao",
        label: "淘宝 / 天猫",
        width: 750,
        screenHeight: 900,
        defaultCount: 6,
        stitch: true,
        kinds: [
            { kind: "hero", hint: "首屏钩子：一句核心利益点 + 产品大图" },
            { kind: "pain", hint: "痛点共鸣：说出用户现在的麻烦" },
            { kind: "feature", hint: "卖点拆解：2-4 条已确认卖点" },
            { kind: "detail", hint: "材质/工艺细节特写" },
            { kind: "spec", hint: "规格参数（只写已确认的）" },
            { kind: "scene", hint: "使用场景 / 人群" },
            { kind: "package", hint: "包装清单（仅在资料提供时）" },
            { kind: "service", hint: "售后与保障（不编造承诺）" },
        ],
        note: "详情页宽 750px，一屏一个论点，总长建议不超过 9000px。",
    },
    jd: {
        key: "jd",
        label: "京东 / 拼多多",
        width: 750,
        screenHeight: 900,
        defaultCount: 6,
        stitch: true,
        kinds: [
            { kind: "hero", hint: "首屏：核心卖点 + 价格感/活动感（不写具体价格）" },
            { kind: "feature", hint: "卖点拆解，直白短句" },
            { kind: "compare", hint: "与普通款的差异（不贬低具体品牌）" },
            { kind: "spec", hint: "参数表" },
            { kind: "scene", hint: "使用场景" },
            { kind: "service", hint: "发货与售后" },
        ],
        note: "风格更直白，短句、大字号、强对比。",
    },
    douyin: {
        key: "douyin",
        label: "抖音 / 快手小店",
        width: 1080,
        screenHeight: 1440,
        defaultCount: 5,
        stitch: true,
        kinds: [
            { kind: "hero", hint: "首屏钩子：一句话说清给谁解决什么" },
            { kind: "feature", hint: "核心卖点 3 条以内" },
            { kind: "scene", hint: "真人使用场景感" },
            { kind: "detail", hint: "细节放大" },
            { kind: "service", hint: "购买理由收尾" },
        ],
        note: "竖屏 1080×1440，字更大，一屏只讲一件事。",
    },
    "amazon-aplus": {
        key: "amazon-aplus",
        label: "Amazon A+ 模块",
        width: 1464,
        screenHeight: 600,
        defaultCount: 5,
        stitch: false,
        kinds: [
            { kind: "hero", hint: "品牌/产品横幅" },
            { kind: "feature", hint: "三大卖点模块" },
            { kind: "compare", hint: "对比表模块" },
            { kind: "detail", hint: "细节特写模块" },
            { kind: "service", hint: "保障模块" },
        ],
        note: "A+ 是固定尺寸模块（宽 1464），不是长图，导出的是逐张模块图。",
    },
};

const FONT_STACK = '"Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif';

export function buildDetailStructurePrompts(params: {
    preset: PlatformPreset;
    productName: string;
    sellingPoints: string;
    styleText: string;
    screenCount: number;
}): { system: string; user: string } {
    const kindList = params.preset.kinds.map((item) => `- ${item.kind}：${item.hint}`).join("\n");
    const system = `你是电商详情页方案。只输出一个 JSON 对象，不要 markdown 代码围栏，不要解释。

任务：把商品资料编排成 ${params.screenCount} 屏详情页，每屏一个论点，顺序要能说服人。

可用的屏类型（kind 只能用这些值）：
${kindList}

硬性规则：
1. 只能用"已确认卖点"里的事实，不得编造认证、检测、销量、排名、专利、功效、价格、赠品。
2. 每屏文字要短：headline ≤ 14 个字，subhead ≤ 22 个字，bullets 2-4 条且每条 ≤ 14 个字。
3. imagePrompt 用英文写"这一屏要什么样的照片"，只描述画面（场景/光线/构图/质感），**不要在画面里要求出现文字**。
4. 首屏 kind=hero，最后一屏收尾（service 或 scene）。
5. 参数、包装清单这类没有资料就不要写，换成细节或场景。

输出 JSON 结构：
{"screens":[{"id":"01","kind":"hero","headline":"...","subhead":"...","bullets":["...","..."],"imagePrompt":"..."}]}`;

    const user = `平台：${params.preset.label}（每屏 ${params.preset.width}×${params.preset.screenHeight}）
商品名称：${params.productName}
已确认卖点（只能用这些）：
${params.sellingPoints || "（未提供，只做商品识别，不要编造卖点）"}
风格要求：${params.styleText || "干净、真实、有质感"}
需要 ${params.screenCount} 屏。只返回 JSON。`;

    return { system, user };
}

export function parseScreens(text: string): DetailScreen[] | null {
    const raw = (text || "").trim();
    if (!raw) return null;
    const candidates: string[] = [];
    const fenced = raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
    for (const match of fenced) if (match[1]?.trim()) candidates.push(match[1].trim());
    candidates.push(raw);
    const first = raw.indexOf("{");
    const last = raw.lastIndexOf("}");
    if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));

    for (const candidate of candidates) {
        try {
            const obj = JSON.parse(candidate) as { screens?: unknown };
            if (!Array.isArray(obj.screens)) continue;
            const screens = obj.screens
                .map((item, index) => {
                    const row = item as Record<string, unknown>;
                    const headline = String(row.headline ?? "").trim();
                    if (!headline) return null;
                    return {
                        id: String(row.id ?? String(index + 1).padStart(2, "0")),
                        kind: String(row.kind ?? "feature"),
                        headline,
                        subhead: row.subhead ? String(row.subhead).trim() : "",
                        bullets: Array.isArray(row.bullets) ? row.bullets.map((b) => String(b).trim()).filter(Boolean).slice(0, 4) : [],
                        imagePrompt: String(row.imagePrompt ?? "").trim() || `product photo, ${headline}`,
                        status: "idle" as const,
                    };
                })
                .filter(Boolean) as DetailScreen[];
            if (screens.length) return screens;
        } catch {
            // try next
        }
    }
    return null;
}

export async function planDetailScreens(
    ctx: CanvasNodeContext,
    params: {
        preset: PlatformPreset;
        productName: string;
        sellingPoints: string;
        styleText: string;
        screenCount: number;
        model?: string;
        onDelta?: (text: string) => void;
    },
): Promise<DetailScreen[]> {
    const prompts = buildDetailStructurePrompts(params);
    const text = await generatePlanWithCanvas(ctx, { system: prompts.system, user: prompts.user, model: params.model });
    const screens = parseScreens(text);
    if (!screens) throw new Error("结构解析失败：模型没返回可用的 JSON，重试一次或减少屏数。");
    return screens;
}

function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("图片加载失败"));
        img.src = src;
    });
}

function wrapText(g: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    const lines: string[] = [];
    let current = "";
    for (const ch of Array.from(text || "")) {
        const next = current + ch;
        if (g.measureText(next).width > maxWidth && current) {
            lines.push(current);
            current = ch;
        } else {
            current = next;
        }
    }
    if (current) lines.push(current);
    return lines;
}

/** 把一屏合成成图：背景照片 + 渐变遮罩 + 文字排版。 */
export async function composeScreen(params: {
    preset: PlatformPreset;
    screen: DetailScreen;
    index: number;
    total: number;
}): Promise<string> {
    const { preset, screen, index, total } = params;
    const w = preset.width;
    const h = preset.screenHeight;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext("2d");
    if (!g) throw new Error("无法创建画布");

    // 背景
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, w, h);
    if (screen.imageDataUrl) {
        try {
            const img = await loadImage(screen.imageDataUrl);
            const scale = Math.max(w / img.width, h / img.height);
            const dw = img.width * scale;
            const dh = img.height * scale;
            g.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
        } catch {
            // 背景图加载失败就用纯色底
        }
    }

    // 底部渐变，保证文字可读
    const gradient = g.createLinearGradient(0, h * 0.35, 0, h);
    gradient.addColorStop(0, "rgba(0,0,0,0)");
    gradient.addColorStop(1, "rgba(0,0,0,0.72)");
    g.fillStyle = gradient;
    g.fillRect(0, h * 0.35, w, h * 0.65);

    const pad = Math.round(w * 0.07);
    let y = h - pad;

    // 序号条
    g.font = `600 ${Math.round(w * 0.026)}px ${FONT_STACK}`;
    g.fillStyle = "rgba(255,255,255,0.72)";
    g.textBaseline = "alphabetic";
    g.fillText(`${String(index + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}`, pad, pad + Math.round(w * 0.02));

    // 要点（从下往上排）
    const bullets = screen.bullets || [];
    if (bullets.length) {
        g.font = `500 ${Math.round(w * 0.036)}px ${FONT_STACK}`;
        const lineH = Math.round(w * 0.052);
        for (let i = bullets.length - 1; i >= 0; i--) {
            const text = `· ${bullets[i]}`;
            const lines = wrapText(g, text, w - pad * 2);
            for (let j = lines.length - 1; j >= 0; j--) {
                y -= lineH;
                g.fillStyle = "rgba(255,255,255,0.92)";
                g.fillText(lines[j], pad, y);
            }
            y -= Math.round(w * 0.012);
        }
    }

    // 副标题
    if (screen.subhead) {
        g.font = `400 ${Math.round(w * 0.042)}px ${FONT_STACK}`;
        y -= Math.round(w * 0.05);
        const lines = wrapText(g, screen.subhead, w - pad * 2);
        for (let i = lines.length - 1; i >= 0; i--) {
            y -= Math.round(w * 0.058);
            g.fillStyle = "rgba(255,255,255,0.94)";
            g.fillText(lines[i], pad, y);
        }
    }

    // 大标题
    g.font = `700 ${Math.round(w * 0.072)}px ${FONT_STACK}`;
    const titleLines = wrapText(g, screen.headline, w - pad * 2);
    y -= Math.round(w * 0.03);
    for (let i = titleLines.length - 1; i >= 0; i--) {
        y -= Math.round(w * 0.096);
        g.fillStyle = "#ffffff";
        g.fillText(titleLines[i], pad, y);
    }

    // 顶部强调线
    g.fillStyle = "rgba(255,255,255,0.9)";
    g.fillRect(pad, pad + Math.round(w * 0.035), Math.round(w * 0.09), Math.round(w * 0.006));

    return canvas.toDataURL("image/png");
}

/** 竖着拼成一张长图。 */
export async function stitchScreens(preset: PlatformPreset, screens: DetailScreen[]): Promise<string> {
    const ready = screens.filter((screen) => screen.imageDataUrl);
    if (!ready.length) throw new Error("还没有合成好的屏");
    const w = preset.width;
    const heights: number[] = [];
    const images: HTMLImageElement[] = [];
    for (const screen of ready) {
        const img = await loadImage(screen.imageDataUrl as string);
        images.push(img);
        heights.push(img.height || preset.screenHeight);
    }
    const totalH = heights.reduce((sum, value) => sum + value, 0);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = totalH;
    const g = canvas.getContext("2d");
    if (!g) throw new Error("无法创建画布");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, w, totalH);
    let y = 0;
    images.forEach((img, index) => {
        g.drawImage(img, 0, y, w, heights[index]);
        y += heights[index];
    });
    return canvas.toDataURL("image/png");
}

export function downloadDataUrl(dataUrl: string, filename: string) {
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = filename;
    a.click();
}

/** 逐屏生成配图（画布直连）。 */
export async function generateScreenImage(
    ctx: CanvasNodeContext,
    params: {
        screen: DetailScreen;
        preset: PlatformPreset;
        referenceDataUrl?: string;
        model?: string;
        styleText?: string;
    },
): Promise<string> {
    const { screen, preset, referenceDataUrl, model, styleText } = params;
    const prompt = [
        screen.imagePrompt,
        styleText ? `Style: ${styleText}` : "",
        "Full-bleed commercial product photography, no text, no watermark, no logo overlay.",
    ]
        .filter(Boolean)
        .join(". ");
    return generateShotImageWithCanvas(ctx, {
        prompt,
        referenceDataUrl,
        size: preset.key === "amazon-aplus" ? "1464x600" : preset.key === "douyin" ? "1080x1440" : "1024x1024",
        model,
    });
}
