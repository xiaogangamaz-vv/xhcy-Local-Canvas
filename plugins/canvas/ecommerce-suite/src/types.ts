export const PLATFORM_CHOICES = [
    "Amazon",
    "淘宝/天猫",
    "京东",
    "拼多多",
    "抖音小店",
    "小红书",
    "Shopify",
    "未指定/其他",
] as const;

export const PLACEMENT_CHOICES = [
    "搜索主图",
    "卖点附图",
    "活动图",
    "未指定",
] as const;

export const OVERLAY_CHOICES = [
    "未核验，默认不叠字",
    "已确认允许叠字",
    "已确认禁止叠字",
] as const;

export const CHAT_MODEL_CHOICES = [
    "gemini-3.8-flash",
    "gpt-6.1-sol",
    "kimi-k3.1-pro",
    "deepseek-v4.1-flash",
    "deepseek-v4-pro",
    "claude-fable-5",
] as const;

export const IMAGE_MODEL_CHOICES = [
    "gpt-image-2.5-flare",
    "gpt-image-2.5",
    "gpt-image-2.5-sunburst",
] as const;

export const ASPECT_RATIO_CHOICES = [
    "1:1",
    "3:4",
    "4:3",
    "4:5",
    "16:9",
    "9:16",
] as const;

export type ProductBriefData = {
    // 生成引擎：canvas = 用画布自己的渠道（独立运行）；comfy = 走本地 ComfyUI 技能包
    engine: "canvas" | "comfy";
    // 成交驱动力：auto = 让模型判断；其余为人工指定主驱动力
    driver?: string;
    comfyUrl: string;
    productName: string;
    confirmedFacts: string;
    unconfirmedNotes: string;
    platform: string;
    placement: string;
    overlayRule: string;
    imageCount: number; // 6-8
    styleText: string;
    marketplace: string;
    category: string;
    outputLanguage: string;
    chatModel: string;
    imageModel: string;
    // 画布渠道里的模型（留空则用画布当前默认模型）
    canvasImageModel?: string;
    canvasTextModel?: string;
    aspectRatio: string;
    resolution: string;
    productImageDataUrl?: string;
    productImageName?: string;
    styleRefDataUrl?: string;
    styleRefName?: string;
};

export type StyleLock = {
    identity?: string;
    composition?: string;
    color?: string;
    lighting?: string;
    background?: string;
    must_keep?: string[];
    must_not?: string[];
};

export type EvidenceItem = {
    claim: string;
    status: "confirmed" | "supported" | "needs_proof" | "forbidden" | string;
    source: string;
};

export type ShotCopy = {
    title: string;
    supports: string[];
    tag: string;
};

export type ShotSpec = {
    id: string;
    role: string;
    purpose?: string;
    task: string;
    composition: string;
    copy: ShotCopy;
    text_render: "no_added_text" | "overlay_later" | string;
    image_prompt: string;
    negative_prompt: string;
    // 本卡单独的风格补充：只在生成这一张时追加到提示词末尾，不影响其他单张图
    style_extra?: string;
    evidence?: Array<string | { claim?: string }>;
    reference_strategy?: string;
    save_tag?: string;
    // Canvas-side per-shot state (P1)
    customRefDataUrl?: string;
    customRefName?: string;
    generatedImageUrl?: string;
    generatedFilename?: string;
    lastUpdatedAt?: string;
    dirty?: boolean;
};

export type ReviewProblem = {
    code: string;
    message: string;
    severity: "format" | "hard" | "hint" | string;
};

export type EcommercePlan = {
    schema: string;
    product_name: string;
    platform: string;
    placement: string;
    overlay_policy: string;
    style_lock?: StyleLock;
    evidence_ledger?: EvidenceItem[];
    shots: ShotSpec[];
    warnings?: string[];
};

export type PlanMasterMetadata = {
    brief: ProductBriefData;
    plan: EcommercePlan | null;
    rawPlanJson: string;
    problems: ReviewProblem[];
    ok: boolean;
    reviewText: string;
    // 成交驱动力（Step 2）与出图前检查（Step 6）
    driver?: {
        primary: string;
        secondary?: string;
        top3: Array<{ feature: string; advantage?: string; benefit?: string; evidence?: string }>;
        reason?: string;
    } | null;
    quality?: {
        dimensions: Array<{ key: string; label: string; score: number; notes: string[] }>;
        blockers: ReviewProblem[];
        pass: boolean;
        lowest: number;
        selfReview: string;
    } | null;
    status: "idle" | "planning" | "ready" | "generating" | "error";
    statusMessage?: string;
    progress?: number;
};

// agent / 用户提交的「待确认提案」：只有点「采纳并生成」才落盘并花钱。
export type ShotProposal = {
    id: string;
    createdAt: string;
    summary: string; // 人话：这张打算怎么改
    imagePrompt?: string;
    styleExtra?: string;
    copyTitle?: string;
    imageModel?: string;
    aspectRatio?: string;
    resolution?: string;
    source?: "agent" | "user" | string;
};

// 出图后的自动成图检查结果（1 次对话调用，看图对照本张的每张图要求）
export type ShotQc = {
    status: "checking" | "pass" | "warn" | "fail" | "error";
    verdict?: string;
    summary?: string;
    issues?: string[];
    checkedAt?: string;
    message?: string;
};

export type ShotCardMetadata = {
    slotIndex: number; // 1-based
    engine?: "canvas" | "comfy";
    comfyUrl: string;
    imageModel: string;
    canvasImageModel?: string;
    aspectRatio: string;
    resolution: string;
    chatModel?: string;
    productImageName?: string;
    productImageDataUrl?: string;
    styleLock?: StyleLock;
    shot: ShotSpec;
    planJson: string;
    status: "idle" | "generating" | "done" | "error";
    statusMessage?: string;
    progress?: number;
    proposal?: ShotProposal;
    qc?: ShotQc;
    history?: Array<{ timestamp: string; prompt: string; imageUrl?: string }>;
};

export const DEFAULT_BRIEF: ProductBriefData = {
    engine: "canvas",
    comfyUrl: "http://127.0.0.1:8198",
    productName: "",
    confirmedFacts: "",
    unconfirmedNotes: "",
    platform: "Amazon",
    placement: "搜索主图",
    overlayRule: "未核验，默认不叠字",
    imageCount: 8,
    styleText: "",
    marketplace: "Amazon.com",
    category: "",
    outputLanguage: "英文（美国站示例，可改）",
    chatModel: "gemini-3.8-flash",
    imageModel: "gpt-image-2.5-flare",
    aspectRatio: "1:1",
    resolution: "1k",
};

/** Lightweight client-side copy check (P2 preview: placeholders & length) */
export function scanShotCopyIssues(shot: ShotSpec, platform: string, index: number): string[] {
    const issues: string[] = [];
    const title = (shot.copy?.title || "").trim();
    const supports = shot.copy?.supports || [];
    const tag = (shot.copy?.tag || "").trim();
    const allText = [title, ...supports, tag].join(" ");

    if (/\[.*?\]|<.*?>|TODO|TBD|XXX/i.test(allText)) {
        issues.push("文案中存在未替换占位符 ([xxx] / <xxx> / TBD)");
    }
    const isAmazon = platform.toLowerCase().includes("amazon");
    const isHero = index === 1 || ["hero", "kv1", "main", "主图", "搜索主图"].includes((shot.role || "").toLowerCase());
    if (isAmazon && isHero && (allText.trim().length > 0 || shot.text_render === "overlay_later")) {
        issues.push("Amazon 搜索主图(01)不允许新增营销叠字");
    }
    if (title.length > 40) {
        issues.push(`标题较长 (${title.length} 字符)，可能影响主图视觉清晰度`);
    }
    if (supports.length > 2) {
        issues.push(`副文案建议至多 2 条，当前 ${supports.length} 条`);
    }
    return issues;
}
