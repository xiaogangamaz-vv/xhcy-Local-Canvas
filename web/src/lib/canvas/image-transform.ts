// 旋转与镜像纯逻辑（ComfyReel 第一批泳道1）：角度归一化、旋转后包围盒、绘制变换参数。
// 语义固定为「先镜像、再旋转」（canvas: rotate 后 scale，CSS: rotate() scale()，两处同序），
// 预览与导出共用 transformDrawParams 的口径，避免预览与成图方向不一致。
export type ImageTransformParams = {
    /** 旋转角度（度，顺时针为正），归一化到 (-180, 180]。 */
    angle: number;
    flipX: boolean;
    flipY: boolean;
};

export const IDENTITY_TRANSFORM: ImageTransformParams = { angle: 0, flipX: false, flipY: false };

export function normalizeAngle(angle: number): number {
    if (!Number.isFinite(angle)) return 0;
    const wrapped = ((angle % 360) + 360) % 360;
    return wrapped > 180 ? wrapped - 360 : wrapped;
}

export function normalizeTransform(params: Partial<ImageTransformParams>): ImageTransformParams {
    return { angle: normalizeAngle(params.angle ?? 0), flipX: Boolean(params.flipX), flipY: Boolean(params.flipY) };
}

export function rotateTransformBy(params: ImageTransformParams, delta: number): ImageTransformParams {
    return { ...params, angle: normalizeAngle(params.angle + delta) };
}

export function isIdentityTransform(params: ImageTransformParams): boolean {
    return normalizeAngle(params.angle) === 0 && !params.flipX && !params.flipY;
}

/** 90° 整数倍（含 0/180）时包围盒精确换边，不走浮点三角。 */
export function isQuarterTurn(angle: number): boolean {
    return normalizeAngle(angle) % 90 === 0;
}

export function rotatedBounds(width: number, height: number, angle: number): { width: number; height: number } {
    const normalized = normalizeAngle(angle);
    if (normalized === 0 || Math.abs(normalized) === 180) return { width, height };
    if (Math.abs(normalized) === 90) return { width: height, height: width };
    const radians = (normalized * Math.PI) / 180;
    const cos = Math.abs(Math.cos(radians));
    const sin = Math.abs(Math.sin(radians));
    return {
        width: Math.max(1, Math.ceil(width * cos + height * sin)),
        height: Math.max(1, Math.ceil(width * sin + height * cos)),
    };
}

export type TransformDrawParams = {
    outputWidth: number;
    outputHeight: number;
    translateX: number;
    translateY: number;
    rotationRad: number;
    scaleX: 1 | -1;
    scaleY: 1 | -1;
    drawX: number;
    drawY: number;
};

/** 导出绘制参数：输出画布扩到旋转包围盒（透明底），原图居中按 rotate→scale 绘制。 */
export function transformDrawParams(width: number, height: number, params: ImageTransformParams): TransformDrawParams {
    const normalized = normalizeTransform(params);
    const bounds = rotatedBounds(width, height, normalized.angle);
    return {
        outputWidth: bounds.width,
        outputHeight: bounds.height,
        translateX: bounds.width / 2,
        translateY: bounds.height / 2,
        rotationRad: (normalized.angle * Math.PI) / 180,
        scaleX: normalized.flipX ? -1 : 1,
        scaleY: normalized.flipY ? -1 : 1,
        drawX: -width / 2,
        drawY: -height / 2,
    };
}

/** 实时预览的 CSS transform，与导出 canvas 同序（rotate 后 scale）。 */
export function transformPreviewCss(params: ImageTransformParams): string {
    const normalized = normalizeTransform(params);
    return `rotate(${normalized.angle}deg) scale(${normalized.flipX ? -1 : 1}, ${normalized.flipY ? -1 : 1})`;
}
