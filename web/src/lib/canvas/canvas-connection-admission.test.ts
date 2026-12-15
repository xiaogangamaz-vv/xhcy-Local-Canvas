// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { applyCanvasAgentOps, type CanvasAgentSnapshot } from "./canvas-agent-ops";
import { normalizeConnection, resolveConnectionPair, validateConnection, type ConnectionRejectReason } from "./canvas-node-geometry";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeType): CanvasNodeData {
    return { id, type, title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: {} } as CanvasNodeData;
}

function conn(fromNodeId: string, toNodeId: string, id = `${fromNodeId}->${toNodeId}`): CanvasConnection {
    return { id, fromNodeId, toNodeId };
}

function snapshot(nodes: CanvasNodeData[], connections: CanvasConnection[] = []): CanvasAgentSnapshot {
    return { projectId: "p", title: "p", nodes, connections, selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 } };
}

// 手动入口的等价路径：拖拽端点先经 resolveConnectionPair 定向，再过 validateConnection（与 project.tsx 的 connectNodes 一致）。
// 端点缺失时定向即失败（project.tsx 对该情形单独提示节点不存在），此时没有 validateConnection 的文案可对，message 记 null。
function manualAdmission(firstId: string, secondId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], handleType: "source" | "target" = "source") {
    const pair = resolveConnectionPair(firstId, secondId, nodes, handleType);
    if (!pair) return { ok: false as const, reason: "node_not_found" as ConnectionRejectReason, message: null as string | null };
    const validation = validateConnection(pair.fromNodeId, pair.toNodeId, nodes, connections);
    return validation.ok ? validation : { ...validation, message: validation.message as string | null };
}

const NODES = [
    node("img", CanvasNodeType.Image),
    node("img2", CanvasNodeType.Image),
    node("vid", CanvasNodeType.Video),
    node("aud", CanvasNodeType.Audio),
    node("txt", CanvasNodeType.Text),
    node("chr", CanvasNodeType.Character),
    node("cfg", CanvasNodeType.Config),
    node("cfg2", CanvasNodeType.Config),
    node("grp", CanvasNodeType.Group),
    node("sty", CanvasNodeType.Style),
    node("sty2", CanvasNodeType.Style),
    node("a", CanvasNodeType.Text),
    node("b", CanvasNodeType.Text),
    node("c", CanvasNodeType.Text),
];

type AdmissionCase = {
    name: string;
    from: string;
    to: string;
    existing?: CanvasConnection[];
    ok: boolean;
    reason?: ConnectionRejectReason;
};

// 对账表：同一组输入同时喂手动入口与 ops 的 connect_nodes，断言同结论、同原因、同文案——这是防两条入口再次分叉的锁。
const CASES: AdmissionCase[] = [
    { name: "图片连入配置（合法）", from: "img", to: "cfg", ok: true },
    { name: "文本连入图片（合法，文本进提示词）", from: "txt", to: "img", ok: true },
    { name: "角色连入图片（合法，角色提供图片 kind）", from: "chr", to: "img", ok: true },
    { name: "同节点自环被拒（视频）", from: "vid", to: "vid", ok: false, reason: "self_loop" },
    { name: "文本连入音频（合法，音频只消费提示词）", from: "txt", to: "aud", ok: true },
    { name: "分组作源连入配置（合法，分组不参与 kind 校验）", from: "grp", to: "cfg", ok: true },
    { name: "配置连入图片（合法，来源标记式连线）", from: "cfg", to: "img", ok: true },
    { name: "连入分组被拒", from: "img", to: "grp", ok: false, reason: "target_group" },
    { name: "配置互连被拒", from: "cfg", to: "cfg2", ok: false, reason: "config_to_config" },
    { name: "自环被拒", from: "img", to: "img", ok: false, reason: "self_loop" },
    { name: "重复边被拒", from: "img", to: "cfg", existing: [conn("img", "cfg")], ok: false, reason: "duplicate" },
    { name: "成环被拒", from: "c", to: "a", existing: [conn("a", "b"), conn("b", "c")], ok: false, reason: "cycle" },
    { name: "视频连入图片被拒（生图不消费视频参考）", from: "vid", to: "img", ok: false, reason: "kind_not_accepted" },
    { name: "音频连入文本被拒（文本模式不内联音频）", from: "aud", to: "txt", ok: false, reason: "kind_not_accepted" },
    { name: "视频连入文本被拒（写作模型无视频附件能力，明示替代路径）", from: "vid", to: "txt", ok: false, reason: "kind_not_accepted" },
    { name: "图片连入音频被拒（生音频只收提示词）", from: "img", to: "aud", ok: false, reason: "kind_not_accepted" },
    { name: "视频连入音频被拒", from: "vid", to: "aud", ok: false, reason: "kind_not_accepted" },
    { name: "图片连入角色被拒（角色不消费连线输入）", from: "img", to: "chr", ok: false, reason: "kind_not_accepted" },
    { name: "端点不存在被拒", from: "img", to: "ghost", ok: false, reason: "node_not_found" },
    { name: "风格连入配置（合法）", from: "sty", to: "cfg", ok: true },
    { name: "风格连入图片（合法，任意生成节点）", from: "sty", to: "img", ok: true },
    { name: "风格连入视频（合法）", from: "sty", to: "vid", ok: true },
    { name: "风格连入音频（合法）", from: "sty", to: "aud", ok: true },
    { name: "风格连入文本（合法）", from: "sty", to: "txt", ok: true },
    { name: "风格连入角色被拒（角色不消费风格）", from: "sty", to: "chr", ok: false, reason: "kind_not_accepted" },
    { name: "风格连入分组被拒", from: "sty", to: "grp", ok: false, reason: "target_group" },
    { name: "风格连入风格被拒（只输出不输入）", from: "sty", to: "sty2", ok: false, reason: "kind_not_accepted" },
];

describe("connection admission reconciliation (manual vs ops)", () => {
    for (const item of CASES) {
        test(item.name, () => {
            const existing = item.existing || [];
            const manual = manualAdmission(item.from, item.to, NODES, existing);
            const ops = applyCanvasAgentOps(snapshot(NODES, existing), [{ type: "connect_nodes", fromNodeId: item.from, toNodeId: item.to }]);

            expect(manual.ok).toBe(item.ok);
            expect(ops.receipt?.applied).toBe(item.ok ? 1 : 0);
            if (item.ok) {
                expect(manual.ok && `${manual.fromNodeId}->${manual.toNodeId}`).toBe(`${item.from}->${item.to}`);
                expect(ops.connections.some((c) => c.fromNodeId === item.from && c.toNodeId === item.to)).toBe(true);
            } else {
                if (!manual.ok) expect(manual.reason).toBe(item.reason);
                // 两条入口的失败文案必须逐字一致（ops 回执用的就是准入函数的 message）；端点缺失走定向失败、无文案可对时跳过。
                if (!manual.ok && manual.message) expect(ops.receipt?.failed[0]?.error).toBe(manual.message);
            }
        });
    }

    test("视频连入文本的拒绝文案明示能力边界与替代路径（拉片/截帧），不冒充已支持", () => {
        const validation = validateConnection("vid", "txt", NODES, []);
        expect(validation.ok).toBe(false);
        if (!validation.ok) {
            expect(validation.message).toContain("没有已声明的视频附件能力");
            expect(validation.message).toContain("拉片拆解");
            expect(validation.message).toContain("图≤9");
            expect(validation.detail).toBe("video_writing");
        }
    });

    test("视频连入视频节点（不同节点）合法", () => {
        const nodes = [...NODES, node("vid2", CanvasNodeType.Video)];
        expect(validateConnection("vid", "vid2", nodes, []).ok).toBe(true);
        const ops = applyCanvasAgentOps(snapshot(nodes), [{ type: "connect_nodes", fromNodeId: "vid", toNodeId: "vid2" }]);
        expect(ops.receipt?.applied).toBe(1);
    });
});

describe("validateConnection rules", () => {
    test("excludeConnectionId lets a reconnect re-validate its own pair", () => {
        const existing = [conn("a", "b", "keep-me")];
        expect(validateConnection("a", "b", NODES, existing).ok).toBe(false);
        expect(validateConnection("a", "b", NODES, existing, { excludeConnectionId: "keep-me" })).toEqual({ ok: true, fromNodeId: "a", toNodeId: "b" });
    });

    test("structural level only checks structure (duplicate/kind/cycle pass)", () => {
        expect(validateConnection("vid", "img", NODES, [], { level: "structural" }).ok).toBe(true);
        expect(validateConnection("img", "cfg", NODES, [conn("img", "cfg")], { level: "structural" }).ok).toBe(true);
        expect(validateConnection("c", "a", NODES, [conn("a", "b"), conn("b", "c")], { level: "structural" }).ok).toBe(true);
        expect(validateConnection("img", "grp", NODES, [], { level: "structural" }).ok).toBe(false);
    });

    test("cycle detection follows multi-hop paths but allows shortcuts", () => {
        const chain = [conn("a", "b"), conn("b", "c"), conn("c", "img")];
        const cycleResult = validateConnection("img", "a", NODES, chain);
        expect(cycleResult.ok).toBe(false);
        if (!cycleResult.ok) expect(cycleResult.reason).toBe("cycle");
        // a→c 只是抄近路，c 到不了 a，不成环。
        expect(validateConnection("a", "c", NODES, chain).ok).toBe(true);
    });

    test("style node accepts no incoming connections; drags onto it resolve style-first", () => {
        const incoming = validateConnection("img", "sty", NODES, []);
        expect(incoming.ok).toBe(false);
        if (!incoming.ok) {
            expect(incoming.reason).toBe("kind_not_accepted");
            expect(incoming.message).toContain("风格节点只输出风格");
            expect(incoming.detail).toBe("style_input");
            const styleToCharacter = validateConnection("sty", "chr", NODES, []);
            expect(styleToCharacter.ok).toBe(false);
            if (!styleToCharacter.ok) expect(styleToCharacter.detail).toBe("style_target");
        }
        // 手动拖线落到风格节点：定向为风格→对方，与配置节点落点规则同理。
        expect(resolveConnectionPair("img", "sty", NODES, "target")).toEqual({ fromNodeId: "sty", toNodeId: "img" });
        expect(resolveConnectionPair("sty", "img", NODES, "source")).toEqual({ fromNodeId: "sty", toNodeId: "img" });
        expect(normalizeConnection("cfg", "sty", NODES, "target")).toEqual({ fromNodeId: "sty", toNodeId: "cfg" });
    });

    test("kind acceptance matrix spot checks", () => {
        expect(validateConnection("aud", "vid", NODES, []).ok).toBe(true); // 视频模式消费音频参考
        expect(validateConnection("img", "txt", NODES, []).ok).toBe(true); // 文本模式内联图片
        expect(validateConnection("vid", "txt", NODES, []).ok).toBe(false); // 文本模式不消费视频
        expect(validateConnection("aud", "cfg", NODES, []).ok).toBe(true); // 配置全收
    });
});

describe("resolveConnectionPair / normalizeConnection direction parity", () => {
    test("drags resolve towards config nodes", () => {
        expect(resolveConnectionPair("img", "cfg", NODES, "source")).toEqual({ fromNodeId: "img", toNodeId: "cfg" });
        expect(resolveConnectionPair("cfg", "img", NODES, "target")).toEqual({ fromNodeId: "img", toNodeId: "cfg" });
        expect(resolveConnectionPair("cfg", "img", NODES, "source")).toEqual({ fromNodeId: "cfg", toNodeId: "img" });
        expect(resolveConnectionPair("img", "txt", NODES, "target")).toEqual({ fromNodeId: "img", toNodeId: "txt" });
        expect(resolveConnectionPair("img", "ghost", NODES, "source")).toBeNull();
    });

    test("normalizeConnection keeps its historical structural behavior", () => {
        expect(normalizeConnection("img", "grp", NODES, "source")).toBeNull();
        expect(normalizeConnection("cfg", "cfg2", NODES, "source")).toBeNull();
        expect(normalizeConnection("img", "img", NODES, "source")).toBeNull();
        expect(normalizeConnection("img", "cfg", NODES, "source")).toEqual({ fromNodeId: "img", toNodeId: "cfg" });
        // 结构级不查 kind：视频→图片在 normalize 层仍可定向（完整准入在 validateConnection 的 full 级）。
        expect(normalizeConnection("vid", "img", NODES, "source")).toEqual({ fromNodeId: "vid", toNodeId: "img" });
    });
});

describe("智能剪辑节点连线准入（第四批泳道 E）", () => {
    const SEQ_NODES = [...NODES, node("seq", CanvasNodeType.Sequence), node("seq2", CanvasNodeType.Sequence), node("dir", CanvasNodeType.Director3d)];

    test("素材节点连入智能剪辑合法（图片/视频/音频/文本/角色图）", () => {
        for (const from of ["img", "vid", "aud", "txt", "chr"]) {
            expect(validateConnection(from, "seq", SEQ_NODES, []).ok, from).toBe(true);
        }
    });

    test("智能剪辑不作生成输入：作源一律拒绝并带专属 detail 与中文原因", () => {
        for (const to of ["img", "vid", "aud", "txt", "cfg", "seq2"]) {
            const validation = validateConnection("seq", to, SEQ_NODES, []);
            expect(validation.ok, to).toBe(false);
            if (!validation.ok) {
                expect(validation.detail).toBe("sequence_source");
                expect(validation.message).toContain("不作生成输入");
            }
        }
    });

    test("配置/分组/3D 导演台连入智能剪辑被拒（非素材），风格连入仍按风格口径拒绝", () => {
        for (const from of ["cfg", "dir"]) {
            const validation = validateConnection(from, "seq", SEQ_NODES, []);
            expect(validation.ok, from).toBe(false);
            if (!validation.ok) expect(validation.detail).toBe("sequence_input");
        }
        expect(validateConnection("grp", "seq", SEQ_NODES, []).ok).toBe(false);
        const styleIn = validateConnection("sty", "seq", SEQ_NODES, []);
        expect(styleIn.ok).toBe(false);
        if (!styleIn.ok) expect(styleIn.detail).toBe("style_target");
    });

    test("从智能剪辑 target 端口拖到素材定向为素材连入；source 端口拖出保持原向被拒", () => {
        expect(resolveConnectionPair("seq", "vid", SEQ_NODES, "target")).toEqual({ fromNodeId: "vid", toNodeId: "seq" });
        expect(resolveConnectionPair("seq", "vid", SEQ_NODES, "source")).toEqual({ fromNodeId: "seq", toNodeId: "vid" });
        expect(normalizeConnection("seq", "vid", SEQ_NODES, "target")).toEqual({ fromNodeId: "vid", toNodeId: "seq" });
        expect(normalizeConnection("seq", "vid", SEQ_NODES, "source")).toBeNull();
    });
});
