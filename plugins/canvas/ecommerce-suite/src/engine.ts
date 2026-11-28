// 画布直连引擎：用宿主（星火画布）自己的渠道配置生图/生文本，不再依赖 ComfyUI。
// 只在插件里调用 ctx.ai.*，密钥与模型都来自画布的「配置 → 渠道」。
import type { CanvasNodeContext } from "../../sdk/src/types";
import type { ShotSpec } from "./types";

export type EngineKind = "canvas" | "comfy";

const SIZE_BY_RATIO: Record<string, string> = {
    "1:1": "1024x1024",
    "3:4": "1024x1365",
    "4:3": "1365x1024",
    "4:5": "1024x1280",
    "16:9": "1536x864",
    "9:16": "864x1536",
};

export function sizeForRatio(ratio?: string): string {
    return SIZE_BY_RATIO[(ratio || "1:1").trim()] || "1024x1024";
}

export function listCanvasModels(ctx: CanvasNodeContext, capability: "image" | "text" | "video") {
    try {
        return ctx.ai.listModels(capability).map((item) => ({ value: item.value, label: item.label }));
    } catch {
        return [];
    }
}

export function defaultCanvasModel(ctx: CanvasNodeContext, capability: "image" | "text" | "video"): string {
    try {
        return ctx.ai.defaultModel(capability) || "";
    } catch {
        return "";
    }
}

/** 用画布渠道生一张图，返回 dataURL。参考资料（商品图）作为图生图输入。 */
export async function generateShotImageWithCanvas(
    ctx: CanvasNodeContext,
    params: {
        prompt: string;
        negativePrompt?: string;
        referenceDataUrl?: string;
        size?: string;
        model?: string;
        onDelta?: (text: string) => void;
    },
): Promise<string> {
    const prompt = params.negativePrompt?.trim()
        ? `${params.prompt}\n\nAvoid: ${params.negativePrompt}`
        : params.prompt;
    const references = params.referenceDataUrl ? [params.referenceDataUrl] : undefined;
    const result = await ctx.ai.generateImage(prompt, {
        model: params.model || undefined,
        size: params.size || "auto",
        count: 1,
        references,
    });
    const image = result?.images?.[0];
    if (!image) throw new Error("画布没有返回图片（检查「配置 → 渠道」里的生图模型是否可用）");
    return image;
}

/** 用画布文本模型产出方案 JSON。 */
export async function generatePlanWithCanvas(
    ctx: CanvasNodeContext,
    params: { system: string; user: string; model?: string; onDelta?: (text: string) => void },
): Promise<string> {
    const result = await ctx.ai.generateText(params.user, {
        system: params.system,
        model: params.model || undefined,
        onDelta: params.onDelta,
    });
    const text = typeof result === "string" ? result : (result as { text?: string })?.text || "";
    if (!text.trim()) throw new Error("画布文本模型没有返回内容（检查「配置 → 渠道」里的文本模型）");
    return text;
}

export type ObjectiveQc = {
    status: "pass" | "warn" | "fail";
    summary: string;
    issues: string[];
};

/** 客观项成图检查：只算能算的（尺寸、画幅、白底占比），不猜内容。 */
export async function inspectImage(dataUrl: string, expectedRatio?: string): Promise<ObjectiveQc> {
    const issues: string[] = [];
    try {
        const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
        const { width, height } = bitmap;
        const ratio = width / height;

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const g = canvas.getContext("2d");
        if (!g) throw new Error("no 2d context");
        g.drawImage(bitmap, 0, 0);

        // 采样：四角 + 边缘一圈，估算背景是否接近纯白
        const points: Array<[number, number]> = [
            [2, 2],
            [width - 3, 2],
            [2, height - 3],
            [width - 3, height - 3],
            [Math.floor(width / 2), 2],
            [2, Math.floor(height / 2)],
        ];
        let white = 0;
        for (const [x, y] of points) {
            const d = g.getImageData(Math.max(0, x), Math.max(0, y), 1, 1).data;
            if (d[0] > 244 && d[1] > 244 && d[2] > 244) white += 1;
        }
        const whiteRatio = white / points.length;

        const expected = expectedRatio && expectedRatio.includes(":")
            ? Number(expectedRatio.split(":")[0]) / Number(expectedRatio.split(":")[1])
            : undefined;
        if (expected && Math.abs(ratio - expected) / expected > 0.06) {
            issues.push(`画幅偏离：实际 ${width}×${height}，目标 ${expectedRatio}`);
        }
        if (width < 1000) issues.push(`分辨率偏低：宽 ${width}px，建议 ≥1000px`);
        if (whiteRatio < 0.6) issues.push(`背景不够白：四角/边缘只有 ${Math.round(whiteRatio * 100)}% 接近纯白`);

        bitmap.close?.();
        const status: ObjectiveQc["status"] = issues.length === 0 ? "pass" : whiteRatio < 0.34 ? "warn" : "warn";
        return {
            status,
            summary:
                issues.length === 0
                    ? `客观项正常：${width}×${height}，背景 ${Math.round(whiteRatio * 100)}% 接近纯白。内容是否变形/有无乱码仍需人工看。`
                    : `客观项发现 ${issues.length} 个问题（内容质量仍需人工核看）。`,
            issues,
        };
    } catch (error) {
        return {
            status: "warn",
            summary: "客观项没跑起来（图片读取失败），建议人工核看。",
            issues: [error instanceof Error ? error.message : String(error)],
        };
    }
}

export function shotPromptOf(shot: ShotSpec): string {
    return [shot.image_prompt, shot.style_extra].filter(Boolean).join("\n").trim();
}
