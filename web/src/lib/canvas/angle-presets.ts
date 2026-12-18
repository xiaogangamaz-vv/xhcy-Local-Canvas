/**
 * 多角度一键预设（对标 ComfyReel 多角度的 6 预设 + 环绕/俯仰/景别滑杆）：
 * 纯数据 + 纯函数，弹窗点选即把整组参数设上，之后仍可拖滑杆微调。
 * 参数最终经 buildAngleLabel/buildAnglePrompt 变成提示词走现有图片编辑渠道，
 * 本模块不发请求、不新建节点。
 */

import type { CameraControlParams } from "./lane-a-image-tools";

export type CanvasImageAngleParams = {
    horizontalAngle: number;
    pitchAngle: number;
    cameraDistance: number;
    wideAngle: boolean;
    /** 摄像机控制（泳道 A）：型号/镜头/焦距/光圈，组装进生成提示词；缺省=不指定。 */
    camera?: CameraControlParams;
};

/**
 * 参数边界（出处与失败处理）：
 * - horizontalAngle [-180, 180]：环绕角，0=正面、±90=侧面、180=背面；超出 ±180 与
 *   对侧角度等价、无新语义，故封顶。原滑杆 ±60 到不了侧面/背面，本次按 ComfyReel
 *   环绕口径放宽。
 * - pitchAngle [-90, 90]：俯仰角，正=俯拍、负=仰拍（与 buildAngleLabel 口径一致），
 *   ±90 为正俯/正仰的几何极限。原滑杆 ±45 到不了俯拍/仰拍预设，本次放宽。
 * - cameraDistance [1, 10]：镜头距离，沿用原滑杆范围不变。
 * 失败处理：滑杆与数字输入本身按此范围钳制；程序化设值（预设/外部传入）经
 * clampAngleParams 钳到范围内，不把越界值送进提示词。注意 canvas-image-data.ts 的
 * transformAngleDataUrl 仍按旧 ±60/±45 归一做本地预览变换，大角度下预览形变偏强，
 * 仅影响预览、不影响生成提示词（该文件不在本泳道边界，集成时可同步归一分母）。
 */
export const ANGLE_PARAM_LIMITS = {
    horizontalAngle: { min: -180, max: 180 },
    pitchAngle: { min: -90, max: 90 },
    cameraDistance: { min: 1, max: 10 },
} as const;

export const DEFAULT_ANGLE_PARAMS: CanvasImageAngleParams = {
    horizontalAngle: 0,
    pitchAngle: 9,
    cameraDistance: 4.8,
    wideAngle: false,
};

export type AnglePresetId = "frontCloseup" | "threeQuarter" | "sideProfile" | "backView" | "topDown" | "lowAngle" | "fisheye" | "dutchTilt";

export type AnglePreset = {
    id: AnglePresetId;
    params: CanvasImageAngleParams;
};

/**
 * 预设参数组合。能力边界如实标注：
 * - fisheye（鱼眼）：参数面只有 standard/wide 两档镜头，没有真鱼眼畸变参数，
 *   以「广角 + 近距离」近似，提示词里也只会写广角镜头。
 * - dutchTilt（倾斜）：参数面没有滚转角（roll），以斜向环绕+俯仰的对角构图近似
 *   动态倾斜感，不是真荷兰角；要真倾斜需给参数面加 roll 并同步提示词组装。
 */
export const ANGLE_PRESETS: readonly AnglePreset[] = [
    { id: "frontCloseup", params: { horizontalAngle: 0, pitchAngle: 0, cameraDistance: 2, wideAngle: false } },
    { id: "threeQuarter", params: { horizontalAngle: 45, pitchAngle: 9, cameraDistance: 4.8, wideAngle: false } },
    { id: "sideProfile", params: { horizontalAngle: 90, pitchAngle: 0, cameraDistance: 4.8, wideAngle: false } },
    { id: "backView", params: { horizontalAngle: 180, pitchAngle: 9, cameraDistance: 4.8, wideAngle: false } },
    { id: "topDown", params: { horizontalAngle: 0, pitchAngle: 75, cameraDistance: 5.5, wideAngle: false } },
    { id: "lowAngle", params: { horizontalAngle: 0, pitchAngle: -60, cameraDistance: 4, wideAngle: false } },
    { id: "fisheye", params: { horizontalAngle: 0, pitchAngle: 0, cameraDistance: 1.2, wideAngle: true } },
    { id: "dutchTilt", params: { horizontalAngle: 40, pitchAngle: 25, cameraDistance: 3.5, wideAngle: true } },
];

function clamp(value: number, min: number, max: number, fallback: number) {
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

export function clampAngleParams(params: CanvasImageAngleParams): CanvasImageAngleParams {
    return {
        horizontalAngle: clamp(params.horizontalAngle, ANGLE_PARAM_LIMITS.horizontalAngle.min, ANGLE_PARAM_LIMITS.horizontalAngle.max, DEFAULT_ANGLE_PARAMS.horizontalAngle),
        pitchAngle: clamp(params.pitchAngle, ANGLE_PARAM_LIMITS.pitchAngle.min, ANGLE_PARAM_LIMITS.pitchAngle.max, DEFAULT_ANGLE_PARAMS.pitchAngle),
        cameraDistance: clamp(params.cameraDistance, ANGLE_PARAM_LIMITS.cameraDistance.min, ANGLE_PARAM_LIMITS.cameraDistance.max, DEFAULT_ANGLE_PARAMS.cameraDistance),
        wideAngle: Boolean(params.wideAngle),
        ...(params.camera ? { camera: params.camera } : {}),
    };
}

export function isAnglePresetActive(params: CanvasImageAngleParams, preset: AnglePreset): boolean {
    return params.horizontalAngle === preset.params.horizontalAngle && params.pitchAngle === preset.params.pitchAngle && params.cameraDistance === preset.params.cameraDistance && params.wideAngle === preset.params.wideAngle;
}
