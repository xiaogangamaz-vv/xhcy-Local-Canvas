import { imageReferenceLabel } from "@/lib/image-reference-prompt";

import { IMAGE_TOOL_MASK_MARK_COLOR } from "./image-tools";

/**
 * 图片预设包（人像 / 情绪 / 打光 / 补齐画面 / 改文字 / 元素编辑）：对标 ComfyReel 的
 * 六个图片工具，概念映射到已有图片编辑 API——本模块只做预设定义与提示词组装（纯函数），
 * 不发请求、不新建节点；集成方拿到 buildImagePresetPrompt 的结果后，沿 image-tools.ts 的
 * requestEdit 编排模式（runImageToolEdit / ImageToolEditRequest）把原图作参考图发出即可。
 *
 * 能力边界（UI 必须如实标注，见 canvas-image-preset-dialog 的 boundary 文案）：
 * - 六项都是提示词预设，没有专用模型：人像不是真人像调节参数、打光不是真 relight、
 *   情绪是氛围重绘，效果以编辑模型为准；
 * - 改文字：文字准确率以模型为准，中文小字尤其可能出错，生成后需人工核对；
 * - 元素编辑：不是真分割。标记约定与现有蒙版标注口径一致——原图为第一张参考图、
 *   蓝色半透明标注图（IMAGE_TOOL_MASK_MARK_COLOR，与蒙版弹窗 maskOverlayColor 同色）
 *   为第二张参考图，模型靠颜色标注推断区域；未提供标注图时降级为按文字描述定位。
 * - 补齐画面是画框内补全（被裁切的主体/缺失部分），与扩图（扩画布补边距）不同。
 *
 * 提示词模板以中文常量写在本模块（与 image-tools.ts 同性质的模型侧文案），
 * UI 文案走 i18n（canvas.imagePresets.*）。
 */

export type ImagePresetId = "portrait" | "mood" | "relight" | "complete" | "replaceText" | "elementEdit";

export type ImagePresetField = {
    key: string;
    kind: "text" | "select";
    /** 必填字段：弹窗在未填时禁用确认；lib 组装时仍有降级文案兜底（见各 buildPrompt）。 */
    required?: boolean;
    /** select 的可选值（稳定 id，显示文案由 UI 按 canvas.imagePresets.option.<value> 翻译）。 */
    options?: readonly string[];
};

export type ImagePresetValues = Record<string, string | undefined>;

export type ImagePreset = {
    id: ImagePresetId;
    fields: readonly ImagePresetField[];
    /** select 字段的默认值（弹窗种子化用，与 buildPrompt 的空值降级口径一致）。 */
    defaultValues: ImagePresetValues;
    buildPrompt: (values: ImagePresetValues) => string;
};

const KEEP_REST = "除上述调整外，画面其余内容（构图、主体身份与外貌特征、背景、色调）与原图保持一致，不要添加无关元素，输出与原图相同尺寸的完整图片。";

function text(values: ImagePresetValues, key: string): string {
    return values[key]?.trim() || "";
}

function select(values: ImagePresetValues, key: string, fallback: string): string {
    return text(values, key) || fallback;
}

const PORTRAIT_FOCUS: Record<string, string> = {
    overall: "整体精修：肤质、五官立体感与发质一并提升",
    skin: "皮肤质感：均匀肤色、淡化瑕疵与油光，保留真实毛孔纹理，不要磨皮成塑料感",
    features: "五官立体感：强化眼神光与面部光影层次，不改变五官形状与身份特征",
    hair: "发型发质：整理发丝走向、增加光泽与蓬松感，不改变发型轮廓",
};

const MOOD_INTENSITY: Record<string, string> = {
    subtle: "轻微调整，保留原图氛围基调",
    moderate: "明显但自然地改变氛围",
    strong: "强烈重塑氛围与色调",
};

const RELIGHT_DIRECTION: Record<string, string> = {
    left: "左侧",
    right: "右侧",
    top: "正上方",
    front: "正面",
    back: "背后（逆光）",
};

const RELIGHT_INTENSITY: Record<string, string> = {
    soft: "柔和漫射光，阴影过渡平缓",
    moderate: "中等强度，主体明暗层次分明",
    dramatic: "强对比戏剧光，高光与阴影反差强烈",
};

const RELIGHT_COLOR_TEMPERATURE: Record<string, string> = {
    warm: "暖色温（偏金黄）",
    neutral: "中性色温",
    cool: "冷色温（偏青蓝）",
};

const ELEMENT_ACTION: Record<string, string> = {
    modify: "修改",
    move: "移动",
    remove: "移除并自然补全其原位置的背景",
};

export const IMAGE_PRESETS: readonly ImagePreset[] = [
    {
        id: "portrait",
        defaultValues: { focus: "overall" },
        fields: [
            { key: "focus", kind: "select", options: ["overall", "skin", "features", "hair"] },
            { key: "extra", kind: "text" },
        ],
        buildPrompt: (values) => {
            const focus = PORTRAIT_FOCUS[select(values, "focus", "overall")] || PORTRAIT_FOCUS.overall;
            const extra = text(values, "extra");
            return `请对这张图片中的人物做人像精修：${focus}。人物身份、年龄感、表情、姿态与服装保持不变，不要换脸、不要改变人物长相。${extra ? `补充要求：${extra}。` : ""}${KEEP_REST}`;
        },
    },
    {
        id: "mood",
        defaultValues: { intensity: "moderate" },
        fields: [
            { key: "emotion", kind: "text" },
            { key: "intensity", kind: "select", options: ["subtle", "moderate", "strong"] },
        ],
        buildPrompt: (values) => {
            const emotion = text(values, "emotion") || "温暖治愈";
            const intensity = MOOD_INTENSITY[select(values, "intensity", "moderate")] || MOOD_INTENSITY.moderate;
            return `请把这张图片的整体情绪氛围调整为「${emotion}」：通过光线、色调、明暗与环境氛围来传达这种情绪，${intensity}。主体本身的形状、位置与身份保持不变，不要增删主体。${KEEP_REST}`;
        },
    },
    {
        id: "relight",
        defaultValues: { direction: "left", intensity: "moderate", colorTemperature: "neutral" },
        fields: [
            { key: "direction", kind: "select", options: ["left", "right", "top", "front", "back"] },
            { key: "intensity", kind: "select", options: ["soft", "moderate", "dramatic"] },
            { key: "colorTemperature", kind: "select", options: ["warm", "neutral", "cool"] },
            { key: "extra", kind: "text" },
        ],
        buildPrompt: (values) => {
            const direction = RELIGHT_DIRECTION[select(values, "direction", "left")] || RELIGHT_DIRECTION.left;
            const intensity = RELIGHT_INTENSITY[select(values, "intensity", "moderate")] || RELIGHT_INTENSITY.moderate;
            const colorTemperature = RELIGHT_COLOR_TEMPERATURE[select(values, "colorTemperature", "neutral")] || RELIGHT_COLOR_TEMPERATURE.neutral;
            const extra = text(values, "extra");
            return `请为这张图片重新打光：主光源改为从${direction}照射，${intensity}，光线为${colorTemperature}；主体的受光面、阴影方向与环境反光随之自然改变，阴影落点符合新光源位置。主体形状、材质与构图保持不变。${extra ? `补充要求：${extra}。` : ""}${KEEP_REST}`;
        },
    },
    {
        id: "complete",
        defaultValues: {},
        fields: [
            { key: "missingArea", kind: "text" },
            { key: "style", kind: "text" },
        ],
        buildPrompt: (values) => {
            const missingArea = text(values, "missingArea");
            const style = text(values, "style");
            const target = missingArea ? `补齐${missingArea}` : "补齐画面中被裁切、缺失或不完整的部分（如被画框截断的主体、缺失的肢体或物件）";
            return `请在不改变画框尺寸的前提下${target}：补全内容与原图的场景、透视、光线、色调与风格无缝衔接，衔接处不要出现接缝或重复纹理。${style ? `补全风格要求：${style}。` : ""}原图已有内容保持不变，不要移动或重绘已有主体。输出与原图相同尺寸的完整图片。`;
        },
    },
    {
        id: "replaceText",
        defaultValues: {},
        fields: [
            { key: "originalText", kind: "text" },
            { key: "newText", kind: "text", required: true },
        ],
        buildPrompt: (values) => {
            const original = text(values, "originalText");
            const next = text(values, "newText");
            if (!next) {
                // 降级：没给新文字时只做文字修复，不臆造文案（弹窗会禁用确认，此为 lib 兜底）。
                return `请修复这张图片中模糊、残缺或变形的文字，使其清晰可读，文字内容保持原样不要改写；字体风格、字号、颜色与排版位置与原图一致。${KEEP_REST}`;
            }
            const target = original ? `把图中文字「${original}」替换为「${next}」` : `把图中主要文字替换为「${next}」`;
            return `请${target}：新文字的字体风格、字号、颜色、粗细与排版位置与被替换文字保持一致，逐字准确呈现「${next}」，不要多字、少字或写成形近错字。图中其他文字与画面内容保持不变。${KEEP_REST}`;
        },
    },
    {
        id: "elementEdit",
        defaultValues: { action: "modify" },
        fields: [
            { key: "action", kind: "select", options: ["modify", "move", "remove"] },
            { key: "target", kind: "text", required: true },
            { key: "instruction", kind: "text" },
        ],
        buildPrompt: (values) => {
            const action = ELEMENT_ACTION[select(values, "action", "modify")] || ELEMENT_ACTION.modify;
            const target = text(values, "target");
            const instruction = text(values, "instruction");
            // 标记约定与 buildErasePrompt / 蒙版弹窗一致：参考图1=原图，参考图2=蓝色半透明标注图。
            const marked = `参考${imageReferenceLabel(0)}为原图，${imageReferenceLabel(1)}是在原图上用蓝色半透明（${IMAGE_TOOL_MASK_MARK_COLOR}）标注出的待处理元素区域；如未提供标注图，则按下面的文字描述定位该元素。`;
            const targetText = target ? `待处理元素：${target}。` : "待处理元素即蓝色标注覆盖的区域。";
            const instructionText = instruction ? `具体要求：${instruction}。` : "";
            return `${marked}${targetText}请${action}该元素${instructionText ? `，${instructionText}` : "。"}标注区域以外的内容与原图保持完全一致，输出与原图相同尺寸的完整图片，结果中不要保留任何蓝色标注。`;
        },
    },
];

export function getImagePreset(id: ImagePresetId): ImagePreset {
    const preset = IMAGE_PRESETS.find((item) => item.id === id);
    if (!preset) throw new Error(`未知图片预设：${id}`);
    return preset;
}

export function buildImagePresetPrompt(id: ImagePresetId, values: ImagePresetValues): string {
    return getImagePreset(id).buildPrompt(values);
}

/** 未填的必填字段 key 列表（弹窗据此禁用确认并提示，不静默放行空提交）。 */
export function missingImagePresetFields(id: ImagePresetId, values: ImagePresetValues): string[] {
    return getImagePreset(id)
        .fields.filter((field) => field.required && !text(values, field.key))
        .map((field) => field.key);
}

/** 预设的默认字段值（select 档位），弹窗打开/切换预设时种子化，显示与组装口径一致。 */
export function imagePresetDefaultValues(id: ImagePresetId): ImagePresetValues {
    return { ...getImagePreset(id).defaultValues };
}
