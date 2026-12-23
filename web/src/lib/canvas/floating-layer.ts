/**
 * 浮层目标判定：参数弹层的外点关闭（window pointerdown capture）必须豁免
 * 嵌套浮层内的点击。Radix Select/DropdownMenu 与 antd 下拉的内容都 portal 到
 * body，不在弹层 panelRef 子树内；不豁免时 pointerdown 先关弹层卸载选择器，
 * Radix 的 pointerup 选中永远不触发，表现为「模型选不了其他的」
 * （2026-12-23 用户实测：图片/视频节点参数弹层内的模型下拉点选无效）。
 */
const FLOATING_LAYER_SELECTOR = [
    '[data-slot="select-content"]',
    '[data-slot="dropdown-menu-content"]',
    '[role="listbox"]',
    '[role="menu"]',
    ".ant-select-dropdown",
    ".ant-dropdown",
].join(", ");

export function isFloatingLayerTarget(target: EventTarget | null): boolean {
    return target instanceof Element && Boolean(target.closest(FLOATING_LAYER_SELECTOR));
}
