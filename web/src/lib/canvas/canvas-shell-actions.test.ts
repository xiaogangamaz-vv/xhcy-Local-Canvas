// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import {
    classifyShellShortcut,
    connectionTaskId,
    duplicateSelection,
    mergeGroups,
    nodeHasDeletableContent,
    nodeMediaSize,
    nodeRunStatus,
    nodeShotNo,
    planMentionRewriteAfterConnectionRemoval,
    portConnectCandidates,
    rewriteMentionsInText,
    searchCanvasNodes,
    type MentionReferenceLike,
} from "./canvas-shell-actions";

const node = (id: string, type: CanvasNodeType, x = 0, y = 0, metadata: CanvasNodeData["metadata"] = {}, title = id): CanvasNodeData => ({ id, type, title, position: { x, y }, width: 100, height: 80, metadata });
const conn = (fromNodeId: string, toNodeId: string): CanvasConnection => ({ id: `${fromNodeId}->${toNodeId}`, fromNodeId, toNodeId });

describe("classifyShellShortcut（第二批新增快捷键）", () => {
    test("新增键位逐项命中", () => {
        expect(classifyShellShortcut({ key: "Tab" })).toBe("createNode");
        expect(classifyShellShortcut({ key: "d", ctrlKey: true })).toBe("duplicateSelection");
        expect(classifyShellShortcut({ key: "D", metaKey: true })).toBe("duplicateSelection");
        expect(classifyShellShortcut({ key: "g", ctrlKey: true, altKey: true })).toBe("mergeGroups");
        expect(classifyShellShortcut({ key: "l", metaKey: true })).toBe("connectMode");
        expect(classifyShellShortcut({ key: "f", ctrlKey: true })).toBe("searchNodes");
        expect(classifyShellShortcut({ key: "v" })).toBe("toolSelect");
        expect(classifyShellShortcut({ key: "h" })).toBe("toolPan");
        expect(classifyShellShortcut({ key: "0", ctrlKey: true })).toBe("fitCanvas");
        expect(classifyShellShortcut({ key: "." })).toBe("fitSelection");
    });

    test("与既有快捷键互斥，不截走打组/粘贴/全选/撤销", () => {
        expect(classifyShellShortcut({ key: "g", ctrlKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "g", ctrlKey: true, shiftKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "v", ctrlKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "a", ctrlKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "z", ctrlKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "Tab", shiftKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "v", shiftKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: ".", shiftKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "d", altKey: true })).toBeNull();
        expect(classifyShellShortcut({ key: "f" })).toBeNull();
    });
});

describe("duplicateSelection（Ctrl+D / Alt 拖动复制）", () => {
    let seq = 0;
    const makeNodeId = (source: CanvasNodeData) => `${source.id}-copy${++seq}`;
    const makeConnectionId = () => `conn-copy${++seq}`;

    test("复制节点与内部连线、保留外部入边、不复制指向外部的出边", () => {
        seq = 0;
        const nodes = [node("a", CanvasNodeType.Image, 0, 0, { content: "blob:a" }), node("b", CanvasNodeType.Config, 200, 0), node("outside", CanvasNodeType.Image, -200, 0), node("down", CanvasNodeType.Image, 400, 0)];
        const connections = [conn("a", "b"), conn("outside", "a"), conn("b", "down")];
        const result = duplicateSelection(nodes, connections, new Set(["a", "b"]), makeNodeId, makeConnectionId)!;
        expect(result.nodes.map((item) => item.id)).toEqual(["a-copy1", "b-copy2"]);
        expect(result.nodes[0].position).toEqual({ x: 36, y: 36 });
        expect(result.nodes[0].title).toBe("a Copy");
        expect(result.selectedIds).toEqual(["a-copy1", "b-copy2"]);
        const edges = result.connections.map((item) => `${item.fromNodeId}->${item.toNodeId}`).sort();
        expect(edges).toEqual(["a-copy1->b-copy2", "outside->a-copy1"]);
    });

    test("选中分组整组复制并重映射成员 groupId；只选成员副本仍归原组", () => {
        seq = 0;
        const nodes = [node("g", CanvasNodeType.Group), node("m1", CanvasNodeType.Image, 10, 10, { groupId: "g" }), node("m2", CanvasNodeType.Text, 20, 20, { groupId: "g" })];
        const whole = duplicateSelection(nodes, [], new Set(["g"]), makeNodeId, makeConnectionId, { x: 0, y: 0 })!;
        expect(whole.nodes.map((item) => item.id)).toEqual(["g-copy1", "m1-copy2", "m2-copy3"]);
        expect(whole.nodes[1].metadata?.groupId).toBe("g-copy1");
        expect(whole.nodes[0].position).toEqual({ x: 0, y: 0 });

        seq = 0;
        const memberOnly = duplicateSelection(nodes, [], new Set(["m1"]), makeNodeId, makeConnectionId)!;
        expect(memberOnly.nodes).toHaveLength(1);
        expect(memberOnly.nodes[0].metadata?.groupId).toBe("g");
    });

    test("空选区返回 null；标题已带 Copy 不叠加", () => {
        expect(duplicateSelection([], [], new Set(), makeNodeId, makeConnectionId)).toBeNull();
        seq = 0;
        const result = duplicateSelection([node("a", CanvasNodeType.Image, 0, 0, {}, "主图 Copy")], [], new Set(["a"]), makeNodeId, makeConnectionId)!;
        expect(result.nodes[0].title).toBe("主图 Copy");
    });
});

describe("mergeGroups（Ctrl+Alt+G 多组合并）", () => {
    const nodes = [
        node("g1", CanvasNodeType.Group, 0, 0, {}, "组一"),
        node("a", CanvasNodeType.Image, 0, 0, { groupId: "g1" }),
        node("g2", CanvasNodeType.Group, 300, 0, {}, "组二"),
        node("b", CanvasNodeType.Image, 300, 0, { groupId: "g2" }),
        node("c", CanvasNodeType.Text, 600, 0),
        node("out", CanvasNodeType.Config, 900, 0),
    ];
    const connections = [conn("g2", "out"), conn("g1", "out"), conn("a", "out")];

    test("成员按原序并入保留组，散节点一并入组，组源连线改指并去重", () => {
        const result = mergeGroups(nodes, connections, new Set(["g1", "g2", "c"]))!;
        expect(result.groupId).toBe("g1");
        expect(result.mergedGroupCount).toBe(1);
        expect(result.mergedMemberCount).toBe(2);
        expect(result.nodes.map((item) => item.id)).toEqual(["g1", "a", "b", "c", "out"]);
        expect(result.nodes.filter((item) => item.metadata?.groupId === "g1").map((item) => item.id)).toEqual(["a", "b", "c"]);
        expect(result.connections.map((item) => `${item.fromNodeId}->${item.toNodeId}`)).toEqual(["g1->out", "a->out"]);
        // 保留组框重算包住全部成员
        const keeper = result.nodes[0];
        expect(keeper.position.x).toBeLessThanOrEqual(0);
        expect(keeper.position.x + keeper.width).toBeGreaterThanOrEqual(700);
    });

    test("选中组少于两个返回 null", () => {
        expect(mergeGroups(nodes, connections, new Set(["g1", "c"]))).toBeNull();
        expect(mergeGroups(nodes, connections, new Set(["a", "b"]))).toBeNull();
    });
});

describe("nodeHasDeletableContent（删有内容节点确认判定）", () => {
    test("媒体/文本/批次/剧本镜像/提示词算有内容，空节点不算", () => {
        expect(nodeHasDeletableContent(node("a", CanvasNodeType.Image, 0, 0, { content: "blob:x" }))).toBe(true);
        expect(nodeHasDeletableContent(node("a", CanvasNodeType.Image))).toBe(false);
        expect(nodeHasDeletableContent(node("a", CanvasNodeType.Text, 0, 0, { content: "  " }))).toBe(false);
        expect(nodeHasDeletableContent(node("a", CanvasNodeType.Text, 0, 0, { texts: [{ id: "t1", status: "success", content: "台词" }] }))).toBe(true);
        expect(nodeHasDeletableContent(node("a", CanvasNodeType.Image, 0, 0, { images: [{ id: "i1", status: "success", content: "blob:x", naturalWidth: 1, naturalHeight: 1, bytes: 1, mimeType: "image/png" }] }))).toBe(true);
        expect(nodeHasDeletableContent(node("a", CanvasNodeType.Text, 0, 0, { storyboard: { shots: [] } as never }))).toBe(true);
        expect(nodeHasDeletableContent(node("a", CanvasNodeType.Config, 0, 0, { composerContent: "画主图" }))).toBe(true);
        expect(nodeHasDeletableContent(node("a", CanvasNodeType.Group))).toBe(false);
    });
});

describe("searchCanvasNodes（Ctrl+F 节点搜索）", () => {
    const nodes = [node("a", CanvasNodeType.Image, 0, 0, {}, "主图-正面"), node("b", CanvasNodeType.Text, 0, 0, { content: "主图卖点文案" }, "文案"), node("c", CanvasNodeType.Video, 0, 0, {}, "带货视频")];
    test("标题命中优先于正文命中；空查询返回全部", () => {
        expect(searchCanvasNodes(nodes, "主图").map((match) => match.node.id)).toEqual(["a", "b"]);
        expect(searchCanvasNodes(nodes, "").map((match) => match.node.id)).toEqual(["a", "b", "c"]);
        expect(searchCanvasNodes(nodes, "不存在")).toEqual([]);
    });
});

describe("portConnectCandidates（点端口弹菜单）", () => {
    test("按连线准入过滤：已连/自连/非法 kind 不出现", () => {
        const nodes = [node("img", CanvasNodeType.Image), node("cfg", CanvasNodeType.Config), node("vid", CanvasNodeType.Video), node("aud", CanvasNodeType.Audio), node("img2", CanvasNodeType.Image)];
        const connections = [conn("img", "cfg")];
        const fromImage = portConnectCandidates({ nodeId: "img", handleType: "source" }, nodes, connections).map((item) => item.id);
        expect(fromImage).toContain("vid");
        expect(fromImage).toContain("img2");
        expect(fromImage).not.toContain("cfg"); // 已连 duplicate
        expect(fromImage).not.toContain("aud"); // 音频节点不消费图片输入
        expect(fromImage).not.toContain("img"); // 自连
        const intoConfig = portConnectCandidates({ nodeId: "cfg", handleType: "target" }, nodes, connections).map((item) => item.id);
        expect(intoConfig).not.toContain("img");
        expect(intoConfig).toContain("vid");
    });
});

describe("connectionTaskId / 标题徽标 / 运行状态口径", () => {
    test("连线任务 ID 优先下游，其次上游，都没有为空", () => {
        const nodes = [node("cfg", CanvasNodeType.Config, 0, 0, { taskId: "task-up" }), node("img", CanvasNodeType.Image, 0, 0, { videoTaskId: "task-down" }), node("plain", CanvasNodeType.Image)];
        expect(connectionTaskId(conn("cfg", "img"), nodes)).toBe("task-down");
        expect(connectionTaskId(conn("cfg", "plain"), nodes)).toBe("task-up");
        expect(connectionTaskId(conn("plain", "plain"), nodes)).toBe("");
    });

    test("媒体尺寸取自然尺寸/批次主图，镜头号取 shotNo，无数据不编造", () => {
        expect(nodeMediaSize(node("a", CanvasNodeType.Image, 0, 0, { naturalWidth: 1920, naturalHeight: 1080 }))).toEqual({ width: 1920, height: 1080 });
        expect(nodeMediaSize(node("a", CanvasNodeType.Video, 0, 0, { naturalWidth: 720, naturalHeight: 1280 }))).toEqual({ width: 720, height: 1280 });
        expect(nodeMediaSize(node("a", CanvasNodeType.Image))).toBeNull();
        expect(nodeMediaSize(node("a", CanvasNodeType.Text, 0, 0, { naturalWidth: 10, naturalHeight: 10 }))).toBeNull();
        expect(nodeShotNo(node("a", CanvasNodeType.Audio, 0, 0, { shotNo: 3 }))).toBe(3);
        expect(nodeShotNo(node("a", CanvasNodeType.Audio))).toBeNull();
    });

    test("运行状态只用真实状态：上传中/排队位次/生成中", () => {
        const loading = node("a", CanvasNodeType.Image, 0, 0, { status: "loading" });
        expect(nodeRunStatus(node("a", CanvasNodeType.Image, 0, 0, { status: "success" }), "running", 0)).toBeNull();
        expect(nodeRunStatus(node("a", CanvasNodeType.Image, 0, 0, { status: "loading", uploading: true }), undefined, 0)).toEqual({ kind: "uploading" });
        expect(nodeRunStatus(loading, "queued", 3)).toEqual({ kind: "queued", ahead: 2 });
        expect(nodeRunStatus(loading, "queued", 1)).toEqual({ kind: "queued", ahead: 0 });
        expect(nodeRunStatus(loading, "queued", 0)).toEqual({ kind: "queued", ahead: null });
        expect(nodeRunStatus(loading, "running", 0)).toEqual({ kind: "running" });
        expect(nodeRunStatus(loading, undefined, 0)).toEqual({ kind: "running" });
    });
});

describe("rewriteMentionsInText（@ 删线改写）", () => {
    test("移除 @[node:id] 芯片，不动其它芯片与普通文本", () => {
        const text = "参考 @[node:img-1] 的构图和 @[node:img-2] 的配色，@小明 也看看";
        expect(rewriteMentionsInText(text, { removedNodeIds: new Set(["img-1"]) })).toBe("参考 的构图和 @[node:img-2] 的配色，@小明 也看看");
    });

    test("移除标签并重编号剩余标签，图片10 不被图片1 误伤", () => {
        const text = "用 图片1 做主图，图片2 做背景，图片10 是备选";
        const next = rewriteMentionsInText(text, {
            removedLabels: ["图片1"],
            renames: new Map([
                ["图片2", "图片1"],
                ["图片10", "图片9"],
            ]),
        });
        expect(next).toBe("用 做主图，图片1 做背景，图片9 是备选");
    });

    test("无变化原样返回；普通文本不误删", () => {
        expect(rewriteMentionsInText("今天拍了三张图片，构图不错", { removedLabels: ["图片1"] })).toBe("今天拍了三张图片，构图不错");
        expect(rewriteMentionsInText("参考视频 1 和参考视频 2", { removedLabels: ["参考视频 1"], renames: new Map([["参考视频 2", "参考视频 1"]]) })).toBe("和参考视频 1");
    });
});

describe("planMentionRewriteAfterConnectionRemoval（删线改写计划）", () => {
    // 假引用表：按连入顺序给图片编号，与 buildNodeMentionReferences 的标签口径一致。
    const buildReferences = (target: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[]): MentionReferenceLike[] => {
        let imageIndex = 0;
        return connections
            .filter((connection) => connection.toNodeId === target.id)
            .map((connection) => nodes.find((item) => item.id === connection.fromNodeId))
            .filter((item): item is CanvasNodeData => Boolean(item))
            .map((item) => ({ nodeId: item.id, label: `图片${++imageIndex}` }));
    };

    test("删上游连线：下游提示词移除该标签且剩余重编号；配置芯片按 id 移除", () => {
        const nodes = [
            node("img1", CanvasNodeType.Image, 0, 0, { content: "blob:1" }),
            node("img2", CanvasNodeType.Image, 0, 0, { content: "blob:2" }),
            node("cfg", CanvasNodeType.Config, 0, 0, { composerContent: "参考 @[node:img1] 和 @[node:img2] 生成", prompt: "用 图片1 的构图、图片2 的配色" }),
            node("bystander", CanvasNodeType.Text, 0, 0, { prompt: "图片1 是我手写的普通文本" }),
        ];
        const before = [conn("img1", "cfg"), conn("img2", "cfg")];
        const after = [conn("img2", "cfg")];
        const patches = planMentionRewriteAfterConnectionRemoval(nodes, before, after, [{ fromNodeId: "img1", toNodeId: "cfg" }], buildReferences);
        expect(patches.get("cfg")).toEqual({ composerContent: "参考 和 @[node:img2] 生成", prompt: "用 的构图、图片1 的配色" });
        expect(patches.has("bystander")).toBe(false);
        expect(patches.size).toBe(1);
    });

    test("无被删连线或引用无变化时计划为空", () => {
        const nodes = [node("img1", CanvasNodeType.Image, 0, 0, { content: "blob:1" }), node("cfg", CanvasNodeType.Config, 0, 0, { prompt: "画主图" })];
        const connections = [conn("img1", "cfg")];
        expect(planMentionRewriteAfterConnectionRemoval(nodes, connections, connections, [], buildReferences).size).toBe(0);
        expect(planMentionRewriteAfterConnectionRemoval(nodes, connections, [], [{ fromNodeId: "img1", toNodeId: "cfg" }], buildReferences).size).toBe(0);
    });
});
