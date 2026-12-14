// 图片标注纯逻辑（ComfyReel 第一批泳道1）：标注元素模型、几何与 canvas 合成。
// 坐标一律用源图像素坐标，弹窗预览与导出共用同一份绘制，避免两处漂移。
export type AnnotateTool = "brush" | "arrow" | "rect" | "text";
export type AnnotatePoint = { x: number; y: number };

export type AnnotateElement =
    | { kind: "brush"; color: string; width: number; points: AnnotatePoint[] }
    | { kind: "arrow"; color: string; width: number; from: AnnotatePoint; to: AnnotatePoint }
    | { kind: "rect"; color: string; width: number; x: number; y: number; rectWidth: number; rectHeight: number }
    | { kind: "text"; color: string; fontSize: number; x: number; y: number; text: string };

/** 绘制所需的最小 canvas 上下文面（结构类型，测试可用假上下文记录调用）。 */
export type AnnotateContext = {
    strokeStyle: string | CanvasGradient | CanvasPattern;
    fillStyle: string | CanvasGradient | CanvasPattern;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    font: string;
    textBaseline: CanvasTextBaseline;
    beginPath: () => void;
    moveTo: (x: number, y: number) => void;
    lineTo: (x: number, y: number) => void;
    closePath: () => void;
    stroke: () => void;
    fill: () => void;
    arc: (x: number, y: number, radius: number, startAngle: number, endAngle: number) => void;
    strokeRect: (x: number, y: number, width: number, height: number) => void;
    fillText: (text: string, x: number, y: number) => void;
};

export const ANNOTATE_MIN_SIZE = 4;

export function clampAnnotatePoint(point: AnnotatePoint, bounds: { width: number; height: number }): AnnotatePoint {
    return {
        x: Math.min(Math.max(point.x, 0), Math.max(0, bounds.width)),
        y: Math.min(Math.max(point.y, 0), Math.max(0, bounds.height)),
    };
}

/** 任意方向拖拽的框选归一化为左上角 + 正宽高。 */
export function normalizeAnnotateRect(from: AnnotatePoint, to: AnnotatePoint) {
    return {
        x: Math.min(from.x, to.x),
        y: Math.min(from.y, to.y),
        rectWidth: Math.abs(to.x - from.x),
        rectHeight: Math.abs(to.y - from.y),
    };
}

export function annotateDistance(from: AnnotatePoint, to: AnnotatePoint) {
    return Math.hypot(to.x - from.x, to.y - from.y);
}

/** 箭头头部两翼端点：翼长随线宽放大、但不超过箭身长度的一半。 */
export function arrowHeadPoints(from: AnnotatePoint, to: AnnotatePoint, width: number): [AnnotatePoint, AnnotatePoint] {
    const length = annotateDistance(from, to);
    const headLength = Math.min(Math.max(width * 3.5, 12), length / 2 || 0);
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const spread = Math.PI / 7;
    return [
        { x: to.x - headLength * Math.cos(angle - spread), y: to.y - headLength * Math.sin(angle - spread) },
        { x: to.x - headLength * Math.cos(angle + spread), y: to.y - headLength * Math.sin(angle + spread) },
    ];
}

/** 退化元素（误点/太小/空文字）不入栈，避免撤销一笔撤掉看不见的东西。 */
export function isDegenerateAnnotateElement(element: AnnotateElement): boolean {
    switch (element.kind) {
        case "brush":
            return element.points.length === 0;
        case "arrow":
            return annotateDistance(element.from, element.to) < ANNOTATE_MIN_SIZE;
        case "rect":
            return element.rectWidth < ANNOTATE_MIN_SIZE || element.rectHeight < ANNOTATE_MIN_SIZE;
        case "text":
            return !element.text.trim();
    }
}

export function appendAnnotateElement(elements: AnnotateElement[], element: AnnotateElement): AnnotateElement[] {
    return isDegenerateAnnotateElement(element) ? elements : [...elements, element];
}

export function undoAnnotateElement(elements: AnnotateElement[]): AnnotateElement[] {
    return elements.slice(0, -1);
}

/** 文字字号由粗细派生（弹窗只暴露颜色/粗细两项），钳在可读区间。 */
export function annotateFontSize(width: number) {
    return Math.min(160, Math.max(16, Math.round(width * 5)));
}

export function drawAnnotateElement(context: AnnotateContext, element: AnnotateElement) {
    context.strokeStyle = element.color;
    context.fillStyle = element.color;
    context.lineCap = "round";
    context.lineJoin = "round";
    if (element.kind === "text") {
        context.font = `600 ${element.fontSize}px sans-serif`;
        context.textBaseline = "top";
        element.text.split("\n").forEach((line, index) => {
            if (line) context.fillText(line, element.x, element.y + index * element.fontSize * 1.25);
        });
        return;
    }
    context.lineWidth = element.width;
    if (element.kind === "brush") {
        const [first, ...rest] = element.points;
        if (!first) return;
        if (!rest.length) {
            context.beginPath();
            context.arc(first.x, first.y, element.width / 2, 0, Math.PI * 2);
            context.fill();
            return;
        }
        context.beginPath();
        context.moveTo(first.x, first.y);
        rest.forEach((point) => context.lineTo(point.x, point.y));
        context.stroke();
        return;
    }
    if (element.kind === "rect") {
        context.strokeRect(element.x, element.y, element.rectWidth, element.rectHeight);
        return;
    }
    const [wingA, wingB] = arrowHeadPoints(element.from, element.to, element.width);
    context.beginPath();
    context.moveTo(element.from.x, element.from.y);
    context.lineTo(element.to.x, element.to.y);
    context.stroke();
    context.beginPath();
    context.moveTo(element.to.x, element.to.y);
    context.lineTo(wingA.x, wingA.y);
    context.lineTo(wingB.x, wingB.y);
    context.closePath();
    context.fill();
}

export function drawAnnotateElements(context: AnnotateContext, elements: AnnotateElement[]) {
    elements.forEach((element) => drawAnnotateElement(context, element));
}
