import type { ProductBriefData } from "./types";

export type ComfyPromptGraph = Record<
    string,
    {
        class_type: string;
        inputs: Record<string, unknown>;
    }
>;

/**
 * Stage 1: Planning only (LoadImage -> PlanPrepare -> xhcy_chat -> PlanReview -> ShowText)
 * Does NOT call any paid image generation nodes.
 */
export function buildPlanningPromptGraph(
    brief: ProductBriefData,
    productImageFilename?: string,
    apiKey?: string,
): ComfyPromptGraph {
    const graph: ComfyPromptGraph = {};

    if (productImageFilename) {
        graph["1"] = {
            class_type: "LoadImage",
            inputs: {
                image: productImageFilename,
                upload: "image",
            },
        };
    }

    graph["2"] = {
        class_type: "EcommerceMainImagePlanPrepare",
        inputs: {
            商品名称: brief.productName,
            已确认卖点: brief.confirmedFacts,
            目标平台: brief.platform,
            用途: brief.placement,
            叠字规则: brief.overlayRule,
            图数: Math.min(8, Math.max(1, Number(brief.imageCount) || 8)),
            未确认信息: brief.unconfirmedNotes || "",
            风格: brief.styleText || "",
            站点: brief.marketplace || "",
            类目: brief.category || "",
            生成目标语言: brief.outputLanguage || "",
        },
    };

    const chatInputs: Record<string, unknown> = {
        prompt: ["2", 1], // user_prompt
        model: brief.chatModel || "gemini-3.8-flash",
        api_key: apiKey || "", // 留空则回退到 ComfyUI 本机保存的凭据
        system: ["2", 0], // system_prompt
        temperature: 0.2,
        max_tokens: 16384, // Keep 16384 to prevent 8-shot JSON truncation
        base_url: "https://ai.xhcyai.org",
    };
    if (productImageFilename) {
        chatInputs.image = ["1", 0];
    }

    graph["3"] = {
        class_type: "xhcy_chat",
        inputs: chatInputs,
    };

    graph["4"] = {
        class_type: "EcommerceMainImagePlanReview",
        inputs: {
            模型原文: ["3", 0],
            任务JSON: ["2", 2], // task_json
            手工修改后的JSON: "",
        },
    };

    // Output capture nodes for /history API
    graph["10"] = { class_type: "ShowText|pysssss", inputs: { text: ["4", 0] } }; // review_text
    graph["11"] = { class_type: "ShowText|pysssss", inputs: { text: ["4", 1] } }; // plan_json
    graph["12"] = { class_type: "ShowText|pysssss", inputs: { text: ["4", 3] } }; // problems
    graph["13"] = { class_type: "ShowText|pysssss", inputs: { text: ["4", 4] } }; // ok

    return graph;
}

/**
 * Validate/Review an already-edited plan JSON via ComfyUI without calling LLM.
 */
export function buildReviewOnlyPromptGraph(editedPlanJson: string): ComfyPromptGraph {
    return {
        "4": {
            class_type: "EcommerceMainImagePlanReview",
            inputs: {
                模型原文: "",
                任务JSON: "",
                手工修改后的JSON: editedPlanJson,
            },
        },
        "10": { class_type: "ShowText|pysssss", inputs: { text: ["4", 0] } },
        "11": { class_type: "ShowText|pysssss", inputs: { text: ["4", 1] } },
        "12": { class_type: "ShowText|pysssss", inputs: { text: ["4", 3] } },
        "13": { class_type: "ShowText|pysssss", inputs: { text: ["4", 4] } },
    };
}

/**
 * Single-shot generation/redo (matches Workflow 08 pattern):
 * Does NOT call LLM planning; reuses editedPlanJson and generates only slotIndex.
 */
export function buildSingleShotPromptGraph(params: {
    editedPlanJson: string;
    slotIndex: number;
    referenceImageFilename: string;
    imageModel?: string;
    aspectRatio?: string;
    resolution?: string;
    filenamePrefix?: string;
    apiKey?: string;
}): ComfyPromptGraph {
    const slot = Math.min(8, Math.max(1, params.slotIndex));
    const prefix = params.filenamePrefix || `ecom_shot_${String(slot).padStart(2, "0")}`;

    return {
        "1": {
            class_type: "LoadImage",
            inputs: {
                image: params.referenceImageFilename,
                upload: "image",
            },
        },
        "4": {
            class_type: "EcommerceMainImagePlanReview",
            inputs: {
                模型原文: "",
                任务JSON: "",
                手工修改后的JSON: params.editedPlanJson,
            },
        },
        "5": {
            class_type: "EcommerceMainImagePickShot",
            inputs: {
                方案JSON: ["4", 1],
                第几张: slot,
                解析是否通过: ["4", 4],
                问题列表: ["4", 3],
            },
        },
        "6": {
            class_type: "xhcy_gpt_image_25",
            inputs: {
                image1: ["1", 0],
                prompt: ["5", 0],
                model: params.imageModel || "gpt-image-2.5-flare",
                api_key: params.apiKey || "",
                aspect_ratio: params.aspectRatio || "1:1",
                resolution: params.resolution || "1k",
                quality: "auto",
                max_poll_attempts: 300,
                poll_interval: 5,
                base_url: "https://ai.xhcyai.org",
            },
        },
        "8": {
            class_type: "SaveImage",
            inputs: {
                images: ["6", 0],
                filename_prefix: prefix,
            },
        },
        "10": { class_type: "ShowText|pysssss", inputs: { text: ["4", 0] } },
        "12": { class_type: "ShowText|pysssss", inputs: { text: ["4", 3] } },
        "13": { class_type: "ShowText|pysssss", inputs: { text: ["4", 4] } },
    };
}

/**
 * Multi-shot generation from a confirmed plan (matches Workflow 07 Stage 2):
 * Supports per-shot reference image overrides while keeping the rest intact.
 */
export function buildBatchShotsPromptGraph(params: {
    editedPlanJson: string;
    slots: Array<{
        slotIndex: number;
        referenceImageFilename: string;
    }>;
    imageModel?: string;
    aspectRatio?: string;
    resolution?: string;
    apiKey?: string;
}): { graph: ComfyPromptGraph; saveNodeIdsBySlot: Record<number, string> } {
    const graph: ComfyPromptGraph = {
        "4": {
            class_type: "EcommerceMainImagePlanReview",
            inputs: {
                模型原文: "",
                任务JSON: "",
                手工修改后的JSON: params.editedPlanJson,
            },
        },
    };

    const refNodeByFilename = new Map<string, string>();
    let nextId = 100;
    const saveNodeIdsBySlot: Record<number, string> = {};

    for (const item of params.slots) {
        let loadNodeId = refNodeByFilename.get(item.referenceImageFilename);
        if (!loadNodeId) {
            loadNodeId = String(nextId++);
            refNodeByFilename.set(item.referenceImageFilename, loadNodeId);
            graph[loadNodeId] = {
                class_type: "LoadImage",
                inputs: {
                    image: item.referenceImageFilename,
                    upload: "image",
                },
            };
        }

        const pickId = String(200 + item.slotIndex);
        const genId = String(300 + item.slotIndex);
        const saveId = String(400 + item.slotIndex);

        graph[pickId] = {
            class_type: "EcommerceMainImagePickShot",
            inputs: {
                方案JSON: ["4", 1],
                第几张: item.slotIndex,
                解析是否通过: ["4", 4],
                问题列表: ["4", 3],
            },
        };

        graph[genId] = {
            class_type: "xhcy_gpt_image_25",
            inputs: {
                image1: [loadNodeId, 0],
                prompt: [pickId, 0],
                model: params.imageModel || "gpt-image-2.5-flare",
                api_key: params.apiKey || "",
                aspect_ratio: params.aspectRatio || "1:1",
                resolution: params.resolution || "1k",
                quality: "auto",
                max_poll_attempts: 300,
                poll_interval: 5,
                base_url: "https://ai.xhcyai.org",
            },
        };

        graph[saveId] = {
            class_type: "SaveImage",
            inputs: {
                images: [genId, 0],
                filename_prefix: `ecom_shot_${String(item.slotIndex).padStart(2, "0")}`,
            },
        };

        saveNodeIdsBySlot[item.slotIndex] = saveId;
    }

    return { graph, saveNodeIdsBySlot };
}

export function extractShowTextOutput(outputs: Record<string, Record<string, unknown>>, nodeId: string): string {
    const nodeOut = outputs?.[nodeId];
    if (!nodeOut) return "";
    const textArr = nodeOut.text;
    if (Array.isArray(textArr) && textArr.length > 0) {
        return String(textArr[0] ?? "");
    }
    return "";
}

export function extractSaveImageOutput(
    outputs: Record<string, Record<string, unknown>>,
    nodeId: string,
): { filename: string; subfolder: string; type: string } | null {
    const nodeOut = outputs?.[nodeId];
    if (!nodeOut) return null;
    const images = nodeOut.images;
    if (Array.isArray(images) && images.length > 0) {
        const first = images[0] as { filename?: string; subfolder?: string; type?: string };
        if (first?.filename) {
            return {
                filename: first.filename,
                subfolder: first.subfolder || "",
                type: first.type || "output",
            };
        }
    }
    return null;
}

/**
 * 出图后自动成图检查：把生成图重新送进 ComfyUI（LoadImage），用对话模型看图对照每张图要求。
 * 只花 1 次对话，不重新生图。
 */
export function buildQcPromptGraph(params: {
    imageFilename: string;
    shotRole: string;
    shotTask: string;
    composition: string;
    copyTitle: string;
    platform: string;
    isHero: boolean;
    chatModel?: string;
    apiKey?: string;
}): ComfyPromptGraph {
    const system = [
        "你是电商主图成图检查员。只根据你实际看到的图片判断，不要脑补看不到的东西。",
        '只输出 JSON，不要代码块，不要多余解释：{"verdict":"pass|warn|fail","summary":"一句话结论","issues":["具体问题"]}。',
        "检查项：",
        "1) 产品外观：形状、颜色、材质、比例是否与参考商品一致；明显变形或变样判 fail。",
        "2) 文字：是否有乱码、错字、无意义字符、断字。",
        "3) 平台规则：主图应为纯白底、无营销叠字、无边框水印；违反判 fail。",
        "4) 构图：是否符合这一张被赋予的用途。",
        "5) 画质：有无明显糊、重影、多余物体、脏污。",
        "没有问题的项不要写进 issues；证据不足时 verdict 最多 warn，并在 issues 里说明未确认。",
    ].join("\n");

    const user = [
        `本张用途：${params.shotRole}`,
        params.shotTask ? `任务：${params.shotTask}` : "",
        params.composition ? `构图要求：${params.composition}` : "",
        params.copyTitle ? `图片上的文字：${params.copyTitle}` : "图片上的文字：无（不接受任何新增文字）",
        `平台：${params.platform}${params.isHero ? "（这是搜索主图，必须纯白底、无叠字）" : ""}`,
    ]
        .filter(Boolean)
        .join("\n");

    return {
        "1": {
            class_type: "LoadImage",
            inputs: { image: params.imageFilename, upload: "image" },
        },
        "2": {
            class_type: "xhcy_chat",
            inputs: {
                prompt: user,
                system,
                model: params.chatModel || "gemini-3.8-flash",
                api_key: params.apiKey || "",
                image: ["1", 0],
                temperature: 0.1,
                max_tokens: 800,
                base_url: "https://ai.xhcyai.org",
            },
        },
        "3": { class_type: "ShowText|pysssss", inputs: { text: ["2", 0] } },
    };
}
