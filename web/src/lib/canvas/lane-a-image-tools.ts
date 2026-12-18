import { nanoid } from "nanoid";

import { localForageStorage } from "@/lib/localforage-storage";

import type { OutpaintPads } from "./image-tools";

/**
 * LibTV 对照补齐 · 泳道 A（图片工具）纯逻辑层：焦点编辑 / 镜头聚焦 / 扩图档位与
 * 单方向边距 / 多角度离散档 / 摄像机控制 / 自定义风格模板。
 * 本模块只做参数、几何、提示词组装与本地像素处理，不发模型请求、不新建节点；
 * AI 档由宿主沿 image-tools.ts 的 runImageToolEdit 编排发出。
 *
 * 焦点编辑与镜头聚焦是两个不同语义、不同实现：
 * - 焦点编辑（focus edit）：移动焦平面——用户点选焦点位置，焦点圆内保持清晰、
 *   圆外按强度做景深模糊（本地 canvas 径向羽化合成，零调用）；不改色、不加暗角。
 * - 镜头聚焦（lens focus）：强调主体——椭圆主体区保持清晰并做饱和/对比提升，
 *   背景更强虚化 + 四周暗角压暗，把视线收束到主体；参数是主体宽高/背景虚化/
 *   暗角/主体提升，与焦点编辑的「点+半径」不是同一套。
 * 两者本地档都是像素级近似（无深度估计、无主体分割），UI 必须如实标注；
 * 真景深/真主体识别走 AI 提示词档，效果以编辑模型为准。
 */

// ---------------------------------------------------------------------------
// 1. 焦点编辑（本地景深模糊 + AI 提示词档）
// ---------------------------------------------------------------------------

export type FocusEditParams = {
    /** 焦点位置，归一化坐标 0..1。 */
    x: number;
    y: number;
    /** 清晰区半径，占短边的比例 0.05..0.9。 */
    radius: number;
    /** 焦点外模糊强度（px，作用于原图分辨率）0..40。 */
    blur: number;
    /** 羽化宽度，占半径的比例 0..1。 */
    feather: number;
};

export const DEFAULT_FOCUS_EDIT_PARAMS: FocusEditParams = { x: 0.5, y: 0.5, radius: 0.35, blur: 12, feather: 0.5 };

function clampNumber(value: number, min: number, max: number, fallback: number): number {
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

export function clampFocusEditParams(params: Partial<FocusEditParams>): FocusEditParams {
    return {
        x: clampNumber(params.x ?? DEFAULT_FOCUS_EDIT_PARAMS.x, 0, 1, DEFAULT_FOCUS_EDIT_PARAMS.x),
        y: clampNumber(params.y ?? DEFAULT_FOCUS_EDIT_PARAMS.y, 0, 1, DEFAULT_FOCUS_EDIT_PARAMS.y),
        radius: clampNumber(params.radius ?? DEFAULT_FOCUS_EDIT_PARAMS.radius, 0.05, 0.9, DEFAULT_FOCUS_EDIT_PARAMS.radius),
        blur: clampNumber(params.blur ?? DEFAULT_FOCUS_EDIT_PARAMS.blur, 0, 40, DEFAULT_FOCUS_EDIT_PARAMS.blur),
        feather: clampNumber(params.feather ?? DEFAULT_FOCUS_EDIT_PARAMS.feather, 0, 1, DEFAULT_FOCUS_EDIT_PARAMS.feather),
    };
}

/**
 * 清晰层在归一化距离 d（以半径为 1）处的 alpha：d<=1-feather 全清晰，
 * d>=1 全模糊，中间 smoothstep 过渡。feather=0 时为硬边。
 */
export function focusSharpAlpha(distanceRatio: number, feather: number): number {
    const f = clampNumber(feather, 0, 1, 0.5);
    if (!Number.isFinite(distanceRatio) || distanceRatio >= 1) return 0;
    if (f <= 0) return distanceRatio < 1 ? 1 : 0;
    const inner = 1 - f;
    if (distanceRatio <= inner) return 1;
    const t = (distanceRatio - inner) / f;
    return 1 - t * t * (3 - 2 * t);
}

export function buildFocusEditPrompt(params: FocusEditParams): string {
    const p = clampFocusEditParams(params);
    const xPct = Math.round(p.x * 100);
    const yPct = Math.round(p.y * 100);
    const strength = p.blur >= 24 ? "强烈的浅景深虚化" : p.blur >= 10 ? "明显的景深虚化" : "轻微的景深虚化";
    return `请对这张图片做焦点编辑（重新对焦）：把焦平面移到画面横向约 ${xPct}%、纵向约 ${yPct}% 处，该位置附近半径约占画面短边 ${Math.round(p.radius * 100)}% 的区域保持锐利清晰，焦点以外的前景与背景按离焦程度自然虚化，呈现${strength}与真实的散景过渡。不要改变构图、主体位置与画面内容，不要增删任何元素，只改变清晰与虚化的分布，输出与原图相同尺寸的完整图片。`;
}

// ---------------------------------------------------------------------------
// 2. 镜头聚焦（主体强调：背景虚化 + 暗角 + 主体提升）
// ---------------------------------------------------------------------------

export type LensFocusParams = {
    /** 主体中心，归一化坐标 0..1。 */
    x: number;
    y: number;
    /** 主体椭圆宽/高，占画面宽/高的比例 0.1..1。 */
    subjectWidth: number;
    subjectHeight: number;
    /** 背景虚化强度 px 0..40。 */
    backgroundBlur: number;
    /** 暗角强度 0..1（四周压暗程度）。 */
    vignette: number;
    /** 主体提升 0..1（饱和度/对比度增益）。 */
    subjectPop: number;
};

export const DEFAULT_LENS_FOCUS_PARAMS: LensFocusParams = { x: 0.5, y: 0.5, subjectWidth: 0.55, subjectHeight: 0.7, backgroundBlur: 16, vignette: 0.45, subjectPop: 0.4 };

export function clampLensFocusParams(params: Partial<LensFocusParams>): LensFocusParams {
    const d = DEFAULT_LENS_FOCUS_PARAMS;
    return {
        x: clampNumber(params.x ?? d.x, 0, 1, d.x),
        y: clampNumber(params.y ?? d.y, 0, 1, d.y),
        subjectWidth: clampNumber(params.subjectWidth ?? d.subjectWidth, 0.1, 1, d.subjectWidth),
        subjectHeight: clampNumber(params.subjectHeight ?? d.subjectHeight, 0.1, 1, d.subjectHeight),
        backgroundBlur: clampNumber(params.backgroundBlur ?? d.backgroundBlur, 0, 40, d.backgroundBlur),
        vignette: clampNumber(params.vignette ?? d.vignette, 0, 1, d.vignette),
        subjectPop: clampNumber(params.subjectPop ?? d.subjectPop, 0, 1, d.subjectPop),
    };
}

/** 主体椭圆归一化距离：点 (nx,ny) 相对椭圆半轴的距离，<=1 在主体区内。 */
export function lensSubjectDistance(nx: number, ny: number, params: LensFocusParams): number {
    const p = clampLensFocusParams(params);
    const dx = (nx - p.x) / (p.subjectWidth / 2);
    const dy = (ny - p.y) / (p.subjectHeight / 2);
    return Math.sqrt(dx * dx + dy * dy);
}

export function buildLensFocusPrompt(params: LensFocusParams, subject?: string): string {
    const p = clampLensFocusParams(params);
    const target = subject?.trim() ? `主体「${subject.trim()}」` : "画面主体";
    const blurText = p.backgroundBlur >= 24 ? "大幅虚化成柔和散景" : p.backgroundBlur >= 10 ? "明显虚化" : "轻微虚化";
    return `请对这张图片做镜头聚焦：让${target}成为绝对视觉中心——主体保持锐利清晰、细节与质感突出，主体以外的背景${blurText}，画面四周带自然暗角把视线收束到主体上，如大光圈镜头对主体精准对焦的效果。不要改变主体本身的外观、位置与构图，不要增删元素，输出与原图相同尺寸的完整图片。`;
}

// 本地像素处理（浏览器 canvas；无深度估计/主体分割，几何羽化近似，UI 须明示）。

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("源图加载失败，无法做本地焦点处理"));
        image.src = dataUrl;
    });
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器不支持 Canvas 2D，无法做本地焦点处理");
    return [canvas, context];
}

/** 模糊层：ctx.filter blur；边缘用放大绘制避免透明边渗入。filter 不支持时抛错显形，不静默出原图冒充。 */
function drawBlurred(context: CanvasRenderingContext2D, image: HTMLImageElement, width: number, height: number, blurPx: number) {
    if (blurPx <= 0) {
        context.drawImage(image, 0, 0, width, height);
        return;
    }
    context.filter = `blur(${blurPx}px)`;
    if (!context.filter.includes("blur")) throw new Error("当前浏览器不支持 Canvas 滤镜模糊，本地档不可用，请改用 AI 档");
    const pad = blurPx * 2;
    context.drawImage(image, -pad, -pad, width + pad * 2, height + pad * 2);
    context.filter = "none";
}

/**
 * 焦点编辑本地档：全图模糊打底 + 清晰层按径向羽化蒙版合成。
 * 蒙版用径向渐变 destination-in，停靠点与 focusSharpAlpha 同口径（多点采样 smoothstep）。
 */
export async function applyLocalFocusEdit(dataUrl: string, params: FocusEditParams): Promise<string> {
    const p = clampFocusEditParams(params);
    const image = await loadImage(dataUrl);
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) throw new Error("源图尺寸无效，无法做本地焦点编辑");
    const [out, outCtx] = makeCanvas(width, height);
    drawBlurred(outCtx, image, width, height, p.blur);

    const [sharp, sharpCtx] = makeCanvas(width, height);
    sharpCtx.drawImage(image, 0, 0, width, height);
    const cx = p.x * width;
    const cy = p.y * height;
    const radiusPx = p.radius * Math.min(width, height);
    const gradient = sharpCtx.createRadialGradient(cx, cy, 0, cx, cy, radiusPx);
    for (let i = 0; i <= 10; i += 1) {
        const ratio = i / 10;
        gradient.addColorStop(ratio, `rgba(0,0,0,${focusSharpAlpha(ratio, p.feather).toFixed(3)})`);
    }
    sharpCtx.globalCompositeOperation = "destination-in";
    sharpCtx.fillStyle = gradient;
    sharpCtx.fillRect(0, 0, width, height);
    outCtx.drawImage(sharp, 0, 0);
    return out.toDataURL("image/png");
}

/**
 * 镜头聚焦本地档：背景模糊打底 + 主体椭圆区（饱和/对比提升版）羽化合成 + 暗角。
 * 椭圆蒙版经缩放坐标系画径向渐变实现，与 lensSubjectDistance 同几何。
 */
export async function applyLocalLensFocus(dataUrl: string, params: LensFocusParams): Promise<string> {
    const p = clampLensFocusParams(params);
    const image = await loadImage(dataUrl);
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) throw new Error("源图尺寸无效，无法做本地镜头聚焦");
    const [out, outCtx] = makeCanvas(width, height);
    drawBlurred(outCtx, image, width, height, p.backgroundBlur);

    const [subject, subjectCtx] = makeCanvas(width, height);
    if (p.subjectPop > 0) {
        subjectCtx.filter = `saturate(${(1 + p.subjectPop * 0.5).toFixed(3)}) contrast(${(1 + p.subjectPop * 0.25).toFixed(3)})`;
        if (!subjectCtx.filter.includes("saturate")) throw new Error("当前浏览器不支持 Canvas 滤镜，本地档不可用，请改用 AI 档");
    }
    subjectCtx.drawImage(image, 0, 0, width, height);
    subjectCtx.filter = "none";
    const cx = p.x * width;
    const cy = p.y * height;
    const rx = (p.subjectWidth / 2) * width;
    const ry = (p.subjectHeight / 2) * height;
    subjectCtx.globalCompositeOperation = "destination-in";
    subjectCtx.save();
    subjectCtx.translate(cx, cy);
    subjectCtx.scale(rx, ry);
    const gradient = subjectCtx.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (let i = 0; i <= 10; i += 1) {
        const ratio = i / 10;
        gradient.addColorStop(ratio, `rgba(0,0,0,${focusSharpAlpha(ratio, 0.45).toFixed(3)})`);
    }
    subjectCtx.fillStyle = gradient;
    subjectCtx.fillRect(-width / rx, -height / ry, (width * 2) / rx, (height * 2) / ry);
    subjectCtx.restore();
    outCtx.drawImage(subject, 0, 0);

    if (p.vignette > 0) {
        const vignette = outCtx.createRadialGradient(cx, cy, Math.min(rx, ry) * 0.6, cx, cy, Math.hypot(width, height) / 2);
        vignette.addColorStop(0, "rgba(0,0,0,0)");
        vignette.addColorStop(1, `rgba(0,0,0,${(p.vignette * 0.75).toFixed(3)})`);
        outCtx.fillStyle = vignette;
        outCtx.fillRect(0, 0, width, height);
    }
    return out.toDataURL("image/png");
}

// ---------------------------------------------------------------------------
// 3. 扩图：第 6 种画幅比 + 单方向 / 自定义边距
// ---------------------------------------------------------------------------

/**
 * 6 种画幅比：第 6 种选 21:9（超宽电影横幅）——与现有 16:9 拉开档位差，
 * 覆盖电商横幅/视频封面条幅；3:2 与已有 4:3 太接近，未选。
 */
export const OUTPAINT_RATIOS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;

export type OutpaintDirection = "left" | "right" | "top" | "bottom";

/** 单方向扩图边距：percent 为相对对应边长的百分比（5..200），只扩该方向、其余为 0。 */
export function buildDirectionalOutpaintPads(sourceWidth: number, sourceHeight: number, direction: OutpaintDirection, percent: number): OutpaintPads {
    if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
        throw new Error(`扩图需要有效的原图尺寸，收到 ${sourceWidth}x${sourceHeight}`);
    }
    const ratio = clampNumber(percent, 5, 200, 50) / 100;
    const pads: OutpaintPads = { left: 0, top: 0, right: 0, bottom: 0 };
    if (direction === "left") pads.left = Math.round(sourceWidth * ratio);
    if (direction === "right") pads.right = Math.round(sourceWidth * ratio);
    if (direction === "top") pads.top = Math.round(sourceHeight * ratio);
    if (direction === "bottom") pads.bottom = Math.round(sourceHeight * ratio);
    return pads;
}

/** 自定义四边边距校验：全零（没扩）直接抛错显形，不发无意义请求；负数/非数按 0 处理由几何层归一。 */
export function validateCustomOutpaintPads(pads: OutpaintPads): OutpaintPads {
    const side = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);
    const normalized = { left: side(pads.left), top: side(pads.top), right: side(pads.right), bottom: side(pads.bottom) };
    if (normalized.left + normalized.top + normalized.right + normalized.bottom <= 0) {
        throw new Error("自定义边距全为 0：请至少给一边填大于 0 的像素");
    }
    return normalized;
}

// ---------------------------------------------------------------------------
// 4. 多角度离散档（8 环绕 / 4 俯仰 / 3 景别）
// ---------------------------------------------------------------------------

export type AngleOrbitStep = { id: string; horizontalAngle: number };
/** 8 水平环绕档：每 45° 一档整圈；|角度|>60 的档位提示词照组装，效果受模型限制（UI 明示）。 */
export const ANGLE_ORBIT_STEPS: readonly AngleOrbitStep[] = [
    { id: "front", horizontalAngle: 0 },
    { id: "frontRight", horizontalAngle: 45 },
    { id: "right", horizontalAngle: 90 },
    { id: "backRight", horizontalAngle: 135 },
    { id: "back", horizontalAngle: 180 },
    { id: "backLeft", horizontalAngle: -135 },
    { id: "left", horizontalAngle: -90 },
    { id: "frontLeft", horizontalAngle: -45 },
];

export type AnglePitchStep = { id: string; pitchAngle: number };
/** 4 俯仰档（正=俯拍，与 buildAngleLabel 口径一致）。 */
export const ANGLE_PITCH_STEPS: readonly AnglePitchStep[] = [
    { id: "low", pitchAngle: -45 },
    { id: "eye", pitchAngle: 0 },
    { id: "high", pitchAngle: 45 },
    { id: "top", pitchAngle: 80 },
];

export type AngleShotStep = { id: string; cameraDistance: number };
/** 3 景别档：特写 / 中景 / 全景，映射现有 cameraDistance 滑杆量程。 */
export const ANGLE_SHOT_STEPS: readonly AngleShotStep[] = [
    { id: "closeup", cameraDistance: 2 },
    { id: "medium", cameraDistance: 4.8 },
    { id: "wide", cameraDistance: 8.5 },
];

/** 水平环绕超出 ±60° 后模型还原背面/侧面的一致性明显下降，UI 须明示（不拦截）。 */
export function isOrbitBeyondModelComfort(horizontalAngle: number): boolean {
    return Math.abs(horizontalAngle) > 60;
}

// ---------------------------------------------------------------------------
// 5. 摄像机控制（型号 / 镜头 / 焦距 / 光圈 → 提示词）
// ---------------------------------------------------------------------------

export type CameraControlParams = {
    /** 相机型号 id（CAMERA_BODIES）或 ""（不指定）。 */
    body: string;
    /** 镜头类型 id（CAMERA_LENSES）或 ""。 */
    lens: string;
    /** 焦距 mm，0=不指定。 */
    focalLength: number;
    /** 光圈 f 值，0=不指定。 */
    aperture: number;
};

export const DEFAULT_CAMERA_PARAMS: CameraControlParams = { body: "", lens: "", focalLength: 0, aperture: 0 };

/** 型号预设：只取成像风格语义（色彩/质感），不承诺真机模拟。 */
export const CAMERA_BODIES = [
    { id: "canonR5", promptZh: "佳能 EOS R5 全画幅相机拍摄，肤色还原柔和自然", promptEn: "shot on Canon EOS R5 full-frame, soft natural skin tones" },
    { id: "sonyA7", promptZh: "索尼 A7 系列全画幅相机拍摄，锐利通透、动态范围高", promptEn: "shot on Sony A7 full-frame, sharp and clean with high dynamic range" },
    { id: "fujiX", promptZh: "富士 X 系列相机拍摄，胶片模拟色彩，复古氛围", promptEn: "shot on Fujifilm X series with film-simulation colours, nostalgic mood" },
    { id: "leicaM", promptZh: "徕卡 M 系列旁轴相机拍摄，德味影调、微反差细腻", promptEn: "shot on Leica M rangefinder, classic German rendering and fine micro-contrast" },
    { id: "hasselblad", promptZh: "哈苏中画幅相机拍摄，极致细节与平滑影调过渡", promptEn: "shot on Hasselblad medium format, extreme detail and smooth tonal transitions" },
    { id: "film35", promptZh: "35mm 胶片相机拍摄，真实颗粒与胶片宽容度", promptEn: "shot on 35mm film, authentic grain and film latitude" },
] as const;

export const CAMERA_LENSES = [
    { id: "prime", promptZh: "大光圈定焦镜头", promptEn: "fast prime lens" },
    { id: "zoom", promptZh: "恒定光圈变焦镜头", promptEn: "constant-aperture zoom lens" },
    { id: "macro", promptZh: "微距镜头，近摄细节纤毫毕现", promptEn: "macro lens with extreme close-up detail" },
    { id: "tiltShift", promptZh: "移轴镜头，微缩模型感", promptEn: "tilt-shift lens, miniature model look" },
    { id: "anamorphic", promptZh: "变形宽银幕镜头，椭圆散景与水平拉丝光晕", promptEn: "anamorphic lens, oval bokeh and horizontal flare streaks" },
    { id: "fisheye", promptZh: "鱼眼镜头，强烈桶形畸变", promptEn: "fisheye lens with strong barrel distortion" },
] as const;

export const CAMERA_FOCAL_LENGTHS = [14, 24, 35, 50, 85, 135, 200] as const;
export const CAMERA_APERTURES = [1.2, 1.4, 1.8, 2.8, 4, 5.6, 8, 11, 16] as const;

function focalPromptZh(focal: number): string {
    if (focal <= 16) return `${focal}mm 超广角焦距，强烈透视纵深`;
    if (focal <= 28) return `${focal}mm 广角焦距，环境交代完整`;
    if (focal <= 40) return `${focal}mm 人文焦距，接近人眼视角`;
    if (focal <= 60) return `${focal}mm 标准焦距，透视自然无畸变`;
    if (focal <= 100) return `${focal}mm 人像焦距，背景压缩、主体突出`;
    return `${focal}mm 长焦焦距，空间强压缩、背景融化`;
}

function aperturePromptZh(aperture: number): string {
    if (aperture <= 1.8) return `f/${aperture} 大光圈，极浅景深、背景奶油般虚化`;
    if (aperture <= 4) return `f/${aperture} 光圈，浅景深、主体与背景适度分离`;
    if (aperture <= 8) return `f/${aperture} 光圈，中等景深、画面大部分清晰`;
    return `f/${aperture} 小光圈，深景深、前后景都清晰`;
}

/** 组装摄像机控制提示词片段；全未指定返回空串（调用方不拼接）。 */
export function buildCameraPrompt(params: CameraControlParams): string {
    const parts: string[] = [];
    const body = CAMERA_BODIES.find((item) => item.id === params.body);
    if (body) parts.push(body.promptZh);
    const lens = CAMERA_LENSES.find((item) => item.id === params.lens);
    if (lens) parts.push(lens.promptZh);
    if (params.focalLength > 0) parts.push(focalPromptZh(params.focalLength));
    if (params.aperture > 0) parts.push(aperturePromptZh(params.aperture));
    return parts.length ? `摄像机控制：${parts.join("；")}。` : "";
}

export function isCameraParamsEmpty(params: CameraControlParams): boolean {
    return !buildCameraPrompt(params);
}

/** 把摄像机片段拼到既有提示词尾（空片段原样返回）。 */
export function appendCameraPrompt(prompt: string, params: CameraControlParams): string {
    const fragment = buildCameraPrompt(params);
    if (!fragment) return prompt;
    const base = prompt.trim();
    return base ? `${base}\n${fragment}` : fragment;
}

// ---------------------------------------------------------------------------
// 6. 自定义风格模板（本地持久化，localforage）
// ---------------------------------------------------------------------------

export type StyleTemplate = {
    id: string;
    name: string;
    /** 风格提示词片段（复用时拼到当前提示词尾）。 */
    prompt: string;
    createdAt: string;
};

export const STYLE_TEMPLATES_STORAGE_KEY = "xhcy-canvas:lane-a-style-templates";
export const STYLE_TEMPLATES_VERSION = 1;
/** 防病态数据护栏：模板上限 100 个，单条提示词 2000 字；正常使用够不到。 */
export const MAX_STYLE_TEMPLATES = 100;

type StyleTemplateEnvelope = { version: number; templates: StyleTemplate[] };

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function sanitizeStyleTemplate(raw: unknown): StyleTemplate | null {
    if (!isRecord(raw)) return null;
    const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 64) : "";
    const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 60) : "";
    const prompt = typeof raw.prompt === "string" ? raw.prompt.trim().slice(0, 2000) : "";
    if (!id || !name || !prompt) return null;
    return { id, name, prompt, createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "" };
}

/**
 * 解析存储信封：信封级损坏（版本不对/结构异常）返回 corrupt=true，调用方只读
 * 展示并拒绝覆盖原文；单条损坏只丢弃该条。
 */
export function parseStyleTemplates(raw: unknown): { templates: StyleTemplate[]; corrupt: boolean } {
    if (raw === null || raw === undefined || raw === "") return { templates: [], corrupt: false };
    let value: unknown = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw) as unknown;
        } catch {
            return { templates: [], corrupt: true };
        }
    }
    if (!isRecord(value) || value.version !== STYLE_TEMPLATES_VERSION || !Array.isArray(value.templates)) {
        return { templates: [], corrupt: true };
    }
    const templates = value.templates.map(sanitizeStyleTemplate).filter((item): item is StyleTemplate => Boolean(item)).slice(0, MAX_STYLE_TEMPLATES);
    return { templates, corrupt: false };
}

export function serializeStyleTemplates(templates: readonly StyleTemplate[]): string {
    const envelope: StyleTemplateEnvelope = { version: STYLE_TEMPLATES_VERSION, templates: templates.slice(0, MAX_STYLE_TEMPLATES) };
    return JSON.stringify(envelope);
}

/** 新增模板：名称/提示词为空或超上限抛错显形；同名覆盖旧模板（保留原 id 与创建时间序）。 */
export function addStyleTemplate(templates: readonly StyleTemplate[], name: string, prompt: string, now = new Date().toISOString()): StyleTemplate[] {
    const cleanName = name.trim().slice(0, 60);
    const cleanPrompt = prompt.trim().slice(0, 2000);
    if (!cleanName) throw new Error("风格模板名称不能为空");
    if (!cleanPrompt) throw new Error("风格模板提示词不能为空：先在提示词框写好风格描述再保存");
    const existing = templates.find((item) => item.name === cleanName);
    if (existing) return templates.map((item) => (item.id === existing.id ? { ...item, prompt: cleanPrompt } : item));
    if (templates.length >= MAX_STYLE_TEMPLATES) throw new Error(`风格模板已达上限 ${MAX_STYLE_TEMPLATES} 个，请先删除不用的模板`);
    return [...templates, { id: nanoid(), name: cleanName, prompt: cleanPrompt, createdAt: now }];
}

export function removeStyleTemplate(templates: readonly StyleTemplate[], id: string): StyleTemplate[] {
    return templates.filter((item) => item.id !== id);
}

/** 复用模板：片段拼到当前提示词尾（已含则不重复拼）。 */
export function applyStyleTemplate(prompt: string, template: StyleTemplate): string {
    if (prompt.includes(template.prompt)) return prompt;
    const base = prompt.trim().replace(/[，,]+$/, "");
    return base ? `${base}，${template.prompt}` : template.prompt;
}

export type StyleTemplateStore = {
    getItem: (key: string) => string | null | Promise<string | null>;
    setItem: (key: string, value: string) => unknown;
};

export async function loadStyleTemplates(store: StyleTemplateStore = localForageStorage): Promise<{ templates: StyleTemplate[]; corrupt: boolean }> {
    return parseStyleTemplates(await store.getItem(STYLE_TEMPLATES_STORAGE_KEY));
}

export async function saveStyleTemplates(templates: readonly StyleTemplate[], store: StyleTemplateStore = localForageStorage): Promise<void> {
    await store.setItem(STYLE_TEMPLATES_STORAGE_KEY, serializeStyleTemplates(templates));
}
