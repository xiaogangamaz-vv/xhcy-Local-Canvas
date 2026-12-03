import { useSyncExternalStore } from "react";

/**
 * 键盘方向键移动手势的共享预览偏移（N6 一期只有焦点节点自己预览，G2 对齐到整个选区后，
 * 偏移必须让移动集里的每个节点都读到，所以从节点组件本地 state 提升为模块级外部存储）。
 * 手势期间由焦点节点写入（moveIds + 累计偏移），提交/取消/失焦时清空；正式坐标仍走
 * ops 一次性提交，这里只管渲染预览，不写节点数据。
 */
export type KeyboardMovePreview = { moveIds: ReadonlySet<string>; dx: number; dy: number };

let preview: KeyboardMovePreview | null = null;
const listeners = new Set<() => void>();

export function setKeyboardMovePreview(next: KeyboardMovePreview | null) {
    preview = next;
    listeners.forEach((listener) => listener());
}

export function getKeyboardMovePreview(): KeyboardMovePreview | null {
    return preview;
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useKeyboardMovePreview(): KeyboardMovePreview | null {
    return useSyncExternalStore(subscribe, getKeyboardMovePreview, getKeyboardMovePreview);
}

/**
 * 按鼠标拖动的口径算键盘移动集：选区本身 + 选中的分组节点的全部子节点
 * （与 project.tsx handleNodeMouseDown 的 dragIds 展开一致）；锁定节点除外——
 * 键盘提交走 ops，ops 对锁定节点逐条拒绝，预览若带着它们会与落点不一致。
 * 纯函数，供 canvas-node 手势开始时调用与单测。
 */
export function computeKeyboardMoveIds(nodes: Array<{ id: string; type: string; metadata?: { groupId?: string; locked?: boolean } }>, selectedIds: ReadonlySet<string>, groupType: string): string[] {
    const expanded = new Set(selectedIds);
    const groupIds = new Set(nodes.filter((node) => expanded.has(node.id) && node.type === groupType).map((node) => node.id));
    if (groupIds.size) {
        nodes.forEach((node) => {
            if (node.metadata?.groupId && groupIds.has(node.metadata.groupId)) expanded.add(node.id);
        });
    }
    return nodes.filter((node) => expanded.has(node.id) && node.metadata?.locked !== true).map((node) => node.id);
}
