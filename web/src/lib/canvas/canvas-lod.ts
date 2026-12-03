// 缩放 LOD 分档（N4）：节点多且缩得远时，节点面按档降级渲染，避免全量 DOM 与媒体解码成本。
// 档位判定只吃节点数与缩放两个慢变量（拖动/平移都不改变这两者），天然不在拖动中抖动；
// 缩放方向带滞回：出档阈值比进档高 LOD_HYSTERESIS_ZOOM，防在临界缩放处反复横跳。
// 阈值口径借 ComfyReel：远景档 = 节点 ≥30 且 zoom ≤0.35；占位档 = 节点 ≥60 且 zoom ≤0.2。

export type CanvasLodTier = "full" | "far" | "placeholder";

export const LOD_FAR_MIN_NODES = 30;
export const LOD_FAR_MAX_ZOOM = 0.35;
export const LOD_PLACEHOLDER_MIN_NODES = 60;
export const LOD_PLACEHOLDER_MAX_ZOOM = 0.2;
export const LOD_HYSTERESIS_ZOOM = 0.05;

// 图片信息条自动显示的缩放下限（N5）：缩放不低于该值时图片节点自动在面上显示分辨率信息条；
// 工具栏「图片信息」开关是用户的显式偏好，打开时任何缩放都显示（优先于自动口径）。
export const IMAGE_INFO_AUTO_SHOW_MIN_ZOOM = 0.5;

// 出档上限 = 进档上限 + 滞回；做微米级舍入，避免 0.35+0.05 这类浮点误差把边界值误判出档。
function exitZoomLimit(enterLimit: number): number {
    return Math.round((enterLimit + LOD_HYSTERESIS_ZOOM) * 1e6) / 1e6;
}

export function resolveCanvasLodTier(nodeCount: number, zoom: number, current: CanvasLodTier): CanvasLodTier {
    // 占位档优先判定：在档内时按出档上限（进档上限 + 滞回）保持，档外按进档上限进入。
    const placeholderZoomLimit = current === "placeholder" ? exitZoomLimit(LOD_PLACEHOLDER_MAX_ZOOM) : LOD_PLACEHOLDER_MAX_ZOOM;
    if (nodeCount >= LOD_PLACEHOLDER_MIN_NODES && zoom <= placeholderZoomLimit) return "placeholder";
    // 远景档同理：曾降过档（far/placeholder）时按出档上限保持，full 直入按进档上限。
    const farZoomLimit = current === "full" ? LOD_FAR_MAX_ZOOM : exitZoomLimit(LOD_FAR_MAX_ZOOM);
    if (nodeCount >= LOD_FAR_MIN_NODES && zoom <= farZoomLimit) return "far";
    return "full";
}
