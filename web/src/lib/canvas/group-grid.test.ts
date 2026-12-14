// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    buildSpliceNode,
    clearStoryboardGrid,
    composeGridGeometry,
    convertGroupToGrid,
    instantiateGroupPreset,
    layoutGroupMembers,
    moveGroupMember,
    orderedGroupMembers,
    parseGroupPresets,
    planGridBatchGenerate,
    planGroupRegenerate,
    sanitizeStoryboardGrid,
    serializeGroupPresets,
    setGridShowIndex,
    snapshotGroupPreset,
    suggestGridShape,
} from "./group-grid";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeType, metadata: CanvasNodeData["metadata"] = {}, x = 0, y = 0): CanvasNodeData {
    return { id, type, title: id, position: { x, y }, width: 340, height: 240, metadata };
}

function imageGroup(count: number): CanvasNodeData[] {
    return [node("g", CanvasNodeType.Group, {}, 0, 0), ...Array.from({ length: count }, (_, i) => node(`img${i}`, CanvasNodeType.Image, { groupId: "g", content: `${i}.png`, status: "success" }, i * 400, 0))];
}

describe("sanitizeStoryboardGrid / suggestGridShape", () => {
    test("行列钳制与 25 格上限", () => {
        expect(sanitizeStoryboardGrid({ version: 1, rows: 5, cols: 5, fillEmpty: true, showIndex: false })).toEqual({ version: 1, rows: 5, cols: 5, fillEmpty: true, showIndex: false });
        expect(sanitizeStoryboardGrid({ version: 1, rows: 6, cols: 5 })).toBeUndefined();
        expect(sanitizeStoryboardGrid({ version: 2, rows: 2, cols: 2 })).toBeUndefined();
        expect(sanitizeStoryboardGrid(null)).toBeUndefined();
        expect(suggestGridShape(12)).toEqual({ rows: 3, cols: 4 });
        expect(suggestGridShape(100)).toEqual({ rows: 5, cols: 5 });
    });
});

describe("convertGroupToGrid（转宫格）", () => {
    test("全图片组转宫格：排布/序号/空格填充", () => {
        let seq = 0;
        const result = convertGroupToGrid(imageGroup(3), "g", { rows: 2, cols: 2, fillEmpty: true, showIndex: true }, () => `empty-${seq++}`, "空格");
        expect(result.error).toBeUndefined();
        const members = orderedGroupMembers(result.nodes, "g")!.members;
        expect(members).toHaveLength(4);
        expect(members.map((member) => member.metadata?.gridBadge)).toEqual([1, 2, 3, 4]);
        expect(members[3].metadata?.content).toBe("");
        const group = result.nodes.find((item) => item.id === "g")!;
        expect(group.metadata?.storyboardGrid).toEqual({ version: 1, rows: 2, cols: 2, fillEmpty: true, showIndex: true });
        // 第二格在第一格右侧，第三格在下一行
        expect(members[1].position.x).toBeGreaterThan(members[0].position.x);
        expect(members[2].position.y).toBeGreaterThan(members[0].position.y);
    });

    test("非全图片/超格拒绝并显形", () => {
        const mixed = [...imageGroup(2), node("txt", CanvasNodeType.Text, { groupId: "g" })];
        expect(convertGroupToGrid(mixed, "g", { rows: 2, cols: 2, fillEmpty: false, showIndex: true }, () => "x", "空格").error).toBe("not_all_images");
        expect(convertGroupToGrid(imageGroup(5), "g", { rows: 2, cols: 2, fillEmpty: false, showIndex: true }, () => "x", "空格").error).toBe("too_many");
        expect(convertGroupToGrid(imageGroup(0), "g", { rows: 1, cols: 1, fillEmpty: false, showIndex: true }, () => "x", "空格").error).toBe("empty");
    });

    test("转回普通组与序号显隐", () => {
        const converted = convertGroupToGrid(imageGroup(2), "g", { rows: 1, cols: 2, fillEmpty: false, showIndex: true }, () => "x", "空格").nodes;
        const hidden = setGridShowIndex(converted, "g", false);
        expect(orderedGroupMembers(hidden, "g")!.members.every((member) => member.metadata?.gridBadge === undefined)).toBe(true);
        const cleared = clearStoryboardGrid(converted, "g");
        expect(cleared.find((item) => item.id === "g")?.metadata?.storyboardGrid).toBeUndefined();
        expect(orderedGroupMembers(cleared, "g")!.members).toHaveLength(2);
    });
});

describe("layoutGroupMembers / moveGroupMember（整理与调序）", () => {
    test("水平/垂直/宫格排布写实顺序", () => {
        const horizontal = layoutGroupMembers(imageGroup(3), "g", "horizontal");
        const members = orderedGroupMembers(horizontal, "g")!.members;
        expect(members.map((member) => member.metadata?.groupOrder)).toEqual([0, 1, 2]);
        expect(new Set(members.map((member) => member.position.y)).size).toBe(1);
        const vertical = layoutGroupMembers(imageGroup(3), "g", "vertical");
        const verticalMembers = orderedGroupMembers(vertical, "g")!.members;
        expect(new Set(verticalMembers.map((member) => member.position.x)).size).toBe(1);
    });

    test("调序钳制边界", () => {
        const moved = moveGroupMember(imageGroup(3), "g", "img0", 1);
        expect(orderedGroupMembers(moved, "g")!.members.map((member) => member.id)).toEqual(["img1", "img0", "img2"]);
        const clamped = moveGroupMember(imageGroup(3), "g", "img2", 5);
        expect(orderedGroupMembers(clamped, "g")!.members.map((member) => member.id)).toEqual(["img0", "img1", "img2"]);
    });
});

describe("planGroupRegenerate / planGridBatchGenerate（范围与计数）", () => {
    const nodes = [
        node("g", CanvasNodeType.Group),
        node("cfg-done", CanvasNodeType.Config, { groupId: "g", generationMode: "image", composerContent: "图", status: "success", content: "x.png" }),
        node("cfg-failed", CanvasNodeType.Config, { groupId: "g", generationMode: "video", composerContent: "动", status: "error" }),
        node("cfg-empty", CanvasNodeType.Config, { groupId: "g", generationMode: "image", composerContent: "" }),
        node("img", CanvasNodeType.Image, { groupId: "g", content: "y.png" }),
    ];

    test("pending 仅未完成，all 全部，无提示词跳过显形", () => {
        const pending = planGroupRegenerate(nodes, "g", "pending");
        expect(pending.items.map((item) => item.nodeId)).toEqual(["cfg-failed"]);
        expect(pending.skipped).toContainEqual({ nodeId: "cfg-done", title: "cfg-done", reason: "already_done" });
        expect(pending.skipped).toContainEqual({ nodeId: "cfg-empty", title: "cfg-empty", reason: "no_prompt" });
        expect(planGroupRegenerate(nodes, "g", "all").items.map((item) => item.nodeId)).toEqual(["cfg-done", "cfg-failed"]);
    });

    test("宫格批量生图计数与 pending 范围", () => {
        const gridNodes = [
            node("g", CanvasNodeType.Group, { storyboardGrid: { version: 1, rows: 2, cols: 2, fillEmpty: true, showIndex: true } }),
            node("a", CanvasNodeType.Image, { groupId: "g", content: "a.png", prompt: "图A", status: "success" }),
            node("b", CanvasNodeType.Image, { groupId: "g", prompt: "图B", status: "error" }),
            node("c", CanvasNodeType.Image, { groupId: "g", prompt: "图C", status: "idle" }),
            node("d", CanvasNodeType.Image, { groupId: "g", status: "idle" }),
        ];
        const pending = planGridBatchGenerate(gridNodes, "g", "pending");
        expect(pending.counts).toEqual({ total: 4, pending: 2, done: 1, failed: 1, noPrompt: 1 });
        expect(pending.items.map((item) => item.nodeId)).toEqual(["b", "c"]);
        expect(planGridBatchGenerate(gridNodes, "g", "all").items.map((item) => item.nodeId)).toEqual(["a", "b", "c"]);
    });
});

describe("composeGridGeometry（拼图几何与 2K 口径）", () => {
    test("间距计入总尺寸，格内 contain 居中", () => {
        const members = [node("a", CanvasNodeType.Image, { naturalWidth: 1000, naturalHeight: 500 }), node("b", CanvasNodeType.Image, { naturalWidth: 500, naturalHeight: 500 })];
        const geometry = composeGridGeometry(members, { rows: 1, cols: 2, gap: 20 });
        expect(geometry.naturalWidth).toBe(2020);
        expect(geometry.naturalHeight).toBe(500);
        expect(geometry.scale).toBe(1);
        expect(geometry.width).toBe(2020);
        // b 等比放大进 1000×500 格：500×500 居中，x = 1020 + 250
        expect(geometry.cells[1].x).toBe(1270);
        expect(geometry.cells[1].width).toBe(500);
    });

    test("长边超 2048 等比缩到 2K 并明示实际尺寸", () => {
        const members = Array.from({ length: 4 }, (_, i) => node(`m${i}`, CanvasNodeType.Image, { naturalWidth: 2000, naturalHeight: 2000 }));
        const geometry = composeGridGeometry(members, { rows: 2, cols: 2, gap: 0 });
        expect(geometry.naturalWidth).toBe(4000);
        expect(geometry.width).toBe(2048);
        expect(geometry.height).toBe(2048);
        expect(geometry.scale).toBeCloseTo(0.512);
    });
});

describe("buildSpliceNode（按序拼接成片）", () => {
    test("媒体成员按序成镜，非媒体/无媒体跳过显形", () => {
        const nodes = [
            node("g", CanvasNodeType.Group),
            node("v1", CanvasNodeType.Video, { groupId: "g", content: "1.mp4", durationMs: 8000 }),
            node("cfg", CanvasNodeType.Config, { groupId: "g" }),
            node("v2", CanvasNodeType.Video, { groupId: "g", content: "2.mp4" }),
            node("empty", CanvasNodeType.Image, { groupId: "g" }),
        ];
        const result = buildSpliceNode(nodes, "g", { title: "拼接成片", position: { x: 10, y: 20 }, createId: () => "splice-1" })!;
        expect(result.shotCount).toBe(2);
        expect(result.node.metadata?.storyboard?.shots.map((shot) => shot.videoNodeId)).toEqual(["v1", "v2"]);
        expect(result.node.metadata?.storyboard?.shots[0].duration).toBe(8);
        expect(result.skipped).toEqual([
            { nodeId: "cfg", title: "cfg", reason: "not_media" },
            { nodeId: "empty", title: "empty", reason: "no_media" },
        ]);
    });
});

describe("组存工具箱预设（快照/存储迁移/实例化）", () => {
    const nodes = [
        node("g", CanvasNodeType.Group, { groupColor: "#0891b2" }, 100, 100),
        node("a", CanvasNodeType.Image, { groupId: "g", storageKey: "key-a", content: "a.png" }, 132, 132),
        node("cfg", CanvasNodeType.Config, { groupId: "g", generationMode: "image", composerContent: "图" }, 500, 132),
    ];
    const connections = [{ id: "c1", fromNodeId: "a", toNodeId: "cfg" }];

    test("快照含封面/标签/组内连线", () => {
        const preset = snapshotGroupPreset(nodes, connections, "g", { id: "p1", name: "电商套图组", tags: ["电商", "套图", "电商"], note: "备注", now: "2026-12-14T00:00:00Z" })!;
        expect(preset.coverStorageKey).toBe("key-a");
        expect(preset.tags).toEqual(["电商", "套图"]);
        expect(preset.connections).toEqual([{ fromIndex: 0, toIndex: 1 }]);
        expect(preset.members[0].offsetX).toBe(32);
    });

    test("存储信封往返 + v0 裸数组迁移 + 损坏拒绝", () => {
        const preset = snapshotGroupPreset(nodes, connections, "g", { id: "p1", name: "组", tags: [], now: "2026-12-14T00:00:00Z" })!;
        const roundTrip = parseGroupPresets(serializeGroupPresets([preset]));
        expect(roundTrip.corrupt).toBe(false);
        expect(roundTrip.presets[0].name).toBe("组");
        const migrated = parseGroupPresets(JSON.stringify([preset]));
        expect(migrated.migrated).toBe(true);
        expect(migrated.presets).toHaveLength(1);
        expect(parseGroupPresets(JSON.stringify({ version: 99, presets: [] })).corrupt).toBe(true);
        expect(parseGroupPresets("{坏了").corrupt).toBe(true);
        expect(parseGroupPresets(null)).toEqual({ presets: [], corrupt: false, migrated: false });
    });

    test("实例化重写 id/归属/顺序/连线", () => {
        const preset = snapshotGroupPreset(nodes, connections, "g", { id: "p1", name: "组", tags: [], now: "2026-12-14T00:00:00Z" })!;
        const built = instantiateGroupPreset(preset, { origin: { x: 1000, y: 1000 }, createId: (kind, index) => `${kind}-${index ?? 0}` });
        expect(built.groupId).toBe("group-0");
        const members = orderedGroupMembers(built.nodes, built.groupId)!.members;
        expect(members.map((member) => member.id)).toEqual(["member-0", "member-1"]);
        expect(members[0].position).toEqual({ x: 1032, y: 1032 });
        expect(built.connections).toEqual([{ id: "connection-0", fromNodeId: "member-0", toNodeId: "member-1" }]);
    });
});
