import type { DirectorRenderPass } from "./render-passes";

/**
 * 导演台截图句柄注册表（收尾批泳道 F）：director_capture / director_render_pass
 * 的真实执行面。ops 分发是纯快照变换、没有视口；但 ops 的执行宿主（Agent 面板）
 * 与导演台节点同在浏览器页面里，节点面预览视口（director3d-node-content）挂载时
 * 在此按 nodeId 注册截图句柄，面板摘出 director_capture op 后经本表真渲染落节点。
 *
 * 安全边界：句柄只暴露「以当前场景数据渲染一张图并落图片节点」这一件事，
 * 不暴露 renderer/scene 对象本身；注册随节点卸载注销，节点不在当前画布/预览
 * 未挂载时明示不可用并给出手动替代路径，不冒充已截图。
 */

export type DirectorCaptureResult = {
    available: boolean;
    nodeId: string;
    /** 实际出图的机位名；不可用时为当前机位名或 null。 */
    cameraName: string | null;
    /** 成功时落成的图片节点 id。 */
    imageNodeId?: string;
    /** 通道截图（director_render_pass）时的通道名；普通截图缺省。 */
    pass?: DirectorRenderPass;
    /** 成功说明或不可用/失败的原文原因（失败显形，不静默）。 */
    reason: string;
};

export type DirectorCaptureHandler = {
    /** 以指定机位（缺省当前机位）渲染截图并落图片节点，返回落点信息；失败抛错带原文。 */
    capture: (cameraId?: string) => Promise<{ imageNodeId: string; cameraName: string | null }>;
    /** 渲染深度/法线/近似线稿通道并落图片节点；失败抛错带原文。 */
    capturePass: (pass: DirectorRenderPass) => Promise<{ imageNodeId: string; cameraName: string | null }>;
};

const handlers = new Map<string, DirectorCaptureHandler>();

/** 节点面预览挂载时注册截图句柄；返回注销函数（卸载时调用，只注销自己那份）。 */
export function registerDirectorCaptureHandler(nodeId: string, handler: DirectorCaptureHandler): () => void {
    handlers.set(nodeId, handler);
    return () => {
        if (handlers.get(nodeId) === handler) handlers.delete(nodeId);
    };
}

/** 该导演台节点当前是否有可用的截图句柄（干跑校验/可用性预告用，不真渲染）。 */
export function hasDirectorCaptureHandler(nodeId: string): boolean {
    return handlers.has(nodeId);
}

export const DIRECTOR_CAPTURE_NO_HANDLE_REASON =
    "导演台截图当前不可用：该导演台节点不在当前打开的画布上，或其预览视口尚未挂载完成，Agent 拿不到渲染句柄。替代路径：请用户打开该画布（导演台节点可见）后重试，或在节点面上点「截图到画布」/打开导演台编辑器截图。";

/**
 * 经注册表真执行一次截图/通道渲染。无句柄返回 available:false + 替代路径；
 * 句柄抛错（视口未就绪、上传失败等）原样进 reason，不吞错、不冒充成功。
 */
export async function executeDirectorCapture(
    nodeId: string,
    options: { cameraId?: string; pass?: DirectorRenderPass; activeCameraName?: string | null } = {},
): Promise<DirectorCaptureResult> {
    const handler = handlers.get(nodeId);
    if (!handler) {
        return { available: false, nodeId, cameraName: options.activeCameraName ?? null, pass: options.pass, reason: DIRECTOR_CAPTURE_NO_HANDLE_REASON };
    }
    try {
        const landed = options.pass ? await handler.capturePass(options.pass) : await handler.capture(options.cameraId);
        return {
            available: true,
            nodeId,
            cameraName: landed.cameraName,
            imageNodeId: landed.imageNodeId,
            pass: options.pass,
            reason: options.pass ? `已渲染${options.pass}通道并落图片节点 ${landed.imageNodeId}` : `已截图并落图片节点 ${landed.imageNodeId}`,
        };
    } catch (error) {
        return {
            available: false,
            nodeId,
            cameraName: options.activeCameraName ?? null,
            pass: options.pass,
            reason: `导演台${options.pass ? "通道渲染" : "截图"}失败：${error instanceof Error ? error.message : String(error)}。替代路径：请用户在节点面上点「截图到画布」确认视口可用后重试。`,
        };
    }
}
