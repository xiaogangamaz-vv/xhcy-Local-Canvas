// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { computeKeyboardMoveIds } from "./keyboard-move-preview";

const GROUP = "group";
const node = (id: string, patch?: { type?: string; groupId?: string; locked?: boolean }) => ({
    id,
    type: patch?.type || "image",
    metadata: { ...(patch?.groupId ? { groupId: patch.groupId } : {}), ...(patch?.locked ? { locked: true } : {}) },
});

describe("computeKeyboardMoveIds", () => {
    const nodes = [node("a"), node("b"), node("g", { type: GROUP }), node("c1", { groupId: "g" }), node("c2", { groupId: "g" }), node("other", { groupId: "elsewhere" })];

    test("只有选区本身", () => {
        expect(computeKeyboardMoveIds(nodes, new Set(["a", "b"]), GROUP).sort()).toEqual(["a", "b"]);
    });

    test("选中分组时展开其子节点（与鼠标拖动 dragIds 同口径）", () => {
        expect(computeKeyboardMoveIds(nodes, new Set(["g"]), GROUP).sort()).toEqual(["c1", "c2", "g"]);
    });

    test("未选中分组的子节点不被带走", () => {
        expect(computeKeyboardMoveIds(nodes, new Set(["c1"]), GROUP)).toEqual(["c1"]);
    });

    test("锁定节点排除在移动集外（提交走 ops，锁定必被拒，预览不能带着它）", () => {
        const withLocked = [...nodes, node("lock", { locked: true })];
        expect(computeKeyboardMoveIds(withLocked, new Set(["a", "lock"]), GROUP)).toEqual(["a"]);
        const lockedChild = [node("g", { type: GROUP }), node("c1", { groupId: "g", locked: true }), node("c2", { groupId: "g" })];
        expect(computeKeyboardMoveIds(lockedChild, new Set(["g"]), GROUP).sort()).toEqual(["c2", "g"]);
    });
});
