// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildNodeGenerationContext, type NodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-helpers";
import { buildInputFingerprintParts, computeInputFingerprint, currentInputFingerprints, isInputStale, resolveInputOwner } from "./input-fingerprint";
import { defaultConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

const node = (partial: Partial<CanvasNodeData> & { id: string; type: CanvasNodeData["type"] }): CanvasNodeData => ({
    title: partial.id,
    position: { x: 0, y: 0 },
    width: 200,
    height: 200,
    ...partial,
});

const imageRef = (id: string, storageKey: string) => node({ id, type: CanvasNodeType.Image, metadata: { content: `data:image/png;base64,${id}`, mimeType: "image/png", storageKey } });
const textRef = node({ id: "text-1", type: CanvasNodeType.Text, metadata: { content: "保留商品原图细节" } });
const configNode = (extra: CanvasNodeData["metadata"] = {}) => node({ id: "cfg-1", type: CanvasNodeType.Config, metadata: { composerContent: "生成 1 张电商主图", prompt: "生成 1 张电商主图", ...extra } });

const baseConnections: CanvasConnection[] = [
    { id: "c1", fromNodeId: "text-1", toNodeId: "cfg-1" },
    { id: "c2", fromNodeId: "img-1", toNodeId: "cfg-1" },
    { id: "c3", fromNodeId: "cfg-1", toNodeId: "result-1" },
];

// 模拟派发侧：按原始提示词参数构建上下文并算指纹（与 use-generation-dispatch 的写入推导同口径）。
function dispatchFingerprint(owner: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[], prompt: string): string {
    const context = buildNodeGenerationContext(owner.id, nodes, connections, prompt);
    const config = buildGenerationConfig(defaultConfig, owner, "image");
    return computeInputFingerprint(buildInputFingerprintParts(context, owner, config, "image", false));
}

function resultNode(fingerprint: string, extra: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    return node({ id: "result-1", type: CanvasNodeType.Image, metadata: { status: "success", prompt: "生成 1 张电商主图", inputFingerprint: fingerprint, inputOwnerId: "cfg-1", ...extra } });
}

describe("computeInputFingerprint / buildInputFingerprintParts", () => {
    const context = (prompt: string, refs: { id: string; storageKey?: string }[]): NodeGenerationContext => ({
        prompt,
        referenceImages: refs.map((ref) => ({ id: ref.id, name: `${ref.id}.png`, type: "image/png", dataUrl: "data:,", storageKey: ref.storageKey })),
        referenceVideos: [],
        referenceAudios: [],
        textCount: 0,
        imageCount: refs.length,
        videoCount: 0,
        audioCount: 0,
    });

    test("相同构成得到相同指纹，提示词不同则不同", () => {
        const a = computeInputFingerprint(buildInputFingerprintParts(context("画一只猫", [{ id: "i1", storageKey: "sk1" }]), undefined, defaultConfig, "image", false));
        const b = computeInputFingerprint(buildInputFingerprintParts(context("画一只猫", [{ id: "i1", storageKey: "sk1" }]), undefined, defaultConfig, "image", false));
        const c = computeInputFingerprint(buildInputFingerprintParts(context("画一只狗", [{ id: "i1", storageKey: "sk1" }]), undefined, defaultConfig, "image", false));
        expect(a).toBe(b);
        expect(a).not.toBe(c);
        expect(a.startsWith("v1:")).toBe(true);
    });

    test("参考顺序与存储键都入指纹：换序或换图（id 不变）都会改变指纹", () => {
        const ordered = computeInputFingerprint(buildInputFingerprintParts(context("p", [{ id: "i1", storageKey: "sk1" }, { id: "i2", storageKey: "sk2" }]), undefined, defaultConfig, "image", false));
        const swapped = computeInputFingerprint(buildInputFingerprintParts(context("p", [{ id: "i2", storageKey: "sk2" }, { id: "i1", storageKey: "sk1" }]), undefined, defaultConfig, "image", false));
        const replaced = computeInputFingerprint(buildInputFingerprintParts(context("p", [{ id: "i1", storageKey: "sk9" }, { id: "i2", storageKey: "sk2" }]), undefined, defaultConfig, "image", false));
        expect(ordered).not.toBe(swapped);
        expect(ordered).not.toBe(replaced);
    });

    test("角色标注与写入顺序无关（排序后入指纹），增删角色改变指纹", () => {
        const ownerA = configNode({ referenceRoles: { "img-1": "product", "img-2": "scene" } });
        const ownerB = configNode({ referenceRoles: { "img-2": "scene", "img-1": "product" } });
        const fpA = computeInputFingerprint(buildInputFingerprintParts(context("p", []), ownerA, defaultConfig, "image", false));
        const fpB = computeInputFingerprint(buildInputFingerprintParts(context("p", []), ownerB, defaultConfig, "image", false));
        const fpNone = computeInputFingerprint(buildInputFingerprintParts(context("p", []), configNode(), defaultConfig, "image", false));
        expect(fpA).toBe(fpB);
        expect(fpA).not.toBe(fpNone);
    });

    test("视频模式：seed 入指纹（批 4 · D11），改 seed 即指纹不同，未设置与空一致", () => {
        const noSeed = computeInputFingerprint(buildInputFingerprintParts(context("p", []), undefined, { ...defaultConfig, seed: "" }, "video", false));
        const seedA = computeInputFingerprint(buildInputFingerprintParts(context("p", []), undefined, { ...defaultConfig, seed: "42" }, "video", false));
        const seedB = computeInputFingerprint(buildInputFingerprintParts(context("p", []), undefined, { ...defaultConfig, seed: "7" }, "video", false));
        expect(seedA).not.toBe(noSeed);
        expect(seedA).not.toBe(seedB);
    });

    test("自引用只在 includeSelfReference 且源为带内容图片节点时入指纹，且排在最前", () => {
        const owner = imageRef("img-self", "sk-self");
        const withSelf = buildInputFingerprintParts(context("p", [{ id: "i1", storageKey: "sk1" }]), owner, defaultConfig, "image", true);
        const withoutSelf = buildInputFingerprintParts(context("p", [{ id: "i1", storageKey: "sk1" }]), owner, defaultConfig, "image", false);
        expect(withSelf.references[0]).toBe("image:img-self:sk-self");
        expect(withoutSelf.references).toEqual(["image:i1:sk1"]);
    });
});

describe("isInputStale · 配置节点产出结果", () => {
    const setup = () => {
        const config = configNode();
        const img = imageRef("img-1", "sk-1");
        const nodes = [config, textRef, img];
        const fingerprint = dispatchFingerprint(config, nodes, baseConnections, "生成 1 张电商主图");
        const result = resultNode(fingerprint);
        return { config, img, nodes: [...nodes, result], result, fingerprint };
    };

    test("输入未变时不过期（派发推导与比较重算一致）", () => {
        const { nodes, result } = setup();
        expect(isInputStale(result, nodes, baseConnections, defaultConfig, buildNodeGenerationContext)).toBe(false);
    });

    test("改配置节点提示词 → 过期", () => {
        const { nodes, result } = setup();
        const changed = nodes.map((item) => (item.id === "cfg-1" ? configNode({ composerContent: "换一套构图", prompt: "换一套构图" }) : item));
        expect(isInputStale(result, changed, baseConnections, defaultConfig, buildNodeGenerationContext)).toBe(true);
    });

    test("参考图被覆盖换图（id 不变、存储键变）→ 过期", () => {
        const { nodes, result } = setup();
        const changed = nodes.map((item) => (item.id === "img-1" ? imageRef("img-1", "sk-2") : item));
        expect(isInputStale(result, changed, baseConnections, defaultConfig, buildNodeGenerationContext)).toBe(true);
    });

    test("断开参考图 → 过期", () => {
        const { nodes, result } = setup();
        const connections = baseConnections.filter((connection) => connection.id !== "c2");
        expect(isInputStale(result, nodes, connections, defaultConfig, buildNodeGenerationContext)).toBe(true);
    });

    test("给参考图加角色标注 → 过期", () => {
        const { nodes, result } = setup();
        const changed = nodes.map((item) => (item.id === "cfg-1" ? configNode({ referenceRoles: { "img-1": "product" } }) : item));
        expect(isInputStale(result, changed, baseConnections, defaultConfig, buildNodeGenerationContext)).toBe(true);
    });

    test("改配置节点的模型 → 过期（关键参数入指纹）", () => {
        const { nodes, result } = setup();
        const changed = nodes.map((item) => (item.id === "cfg-1" ? configNode({ model: "another-model" }) : item));
        expect(isInputStale(result, changed, baseConnections, defaultConfig, buildNodeGenerationContext)).toBe(true);
    });

    test("参考图重排（referenceOrder）→ 过期", () => {
        const img2 = imageRef("img-2", "sk-2");
        const config = configNode();
        const nodes = [config, textRef, imageRef("img-1", "sk-1"), img2];
        const connections: CanvasConnection[] = [...baseConnections, { id: "c4", fromNodeId: "img-2", toNodeId: "cfg-1" }];
        const fingerprint = dispatchFingerprint(config, nodes, connections, "生成 1 张电商主图");
        const result = resultNode(fingerprint);
        const withResult = [...nodes, result];
        expect(isInputStale(result, withResult, connections, defaultConfig, buildNodeGenerationContext)).toBe(false);
        const reordered = withResult.map((item) => (item.id === "cfg-1" ? configNode({ referenceOrder: ["img-2", "img-1"] }) : item));
        expect(isInputStale(result, reordered, connections, defaultConfig, buildNodeGenerationContext)).toBe(true);
    });

    test("没有指纹的老节点永不过期；生成中的节点不判过期", () => {
        const { nodes } = setup();
        const legacy = node({ id: "result-1", type: CanvasNodeType.Image, metadata: { status: "success", prompt: "x" } });
        expect(isInputStale(legacy, [...nodes.slice(0, 3), legacy], baseConnections, defaultConfig, buildNodeGenerationContext)).toBe(false);
        const { result, nodes: withResult } = setup();
        const loading = { ...result, metadata: { ...result.metadata, status: "loading" as const } };
        const changed = withResult.map((item) => (item.id === "cfg-1" ? configNode({ composerContent: "改了", prompt: "改了" }) : item.id === "result-1" ? loading : item));
        expect(isInputStale(loading, changed, baseConnections, defaultConfig, buildNodeGenerationContext)).toBe(false);
    });

    test("owner 被删除 → 过期（输入已不存在，诚实亮标）", () => {
        const { nodes, result } = setup();
        const withoutConfig = nodes.filter((item) => item.id !== "cfg-1");
        expect(isInputStale(result, withoutConfig, baseConnections, defaultConfig, buildNodeGenerationContext)).toBe(true);
    });

    test("resolveInputOwner 优先 inputOwnerId，其次配置祖先，最后自身", () => {
        const { nodes, result } = setup();
        expect(resolveInputOwner(result, nodes, baseConnections).id).toBe("cfg-1");
        const noOwnerMark = { ...result, metadata: { ...result.metadata, inputOwnerId: undefined } };
        expect(resolveInputOwner(noOwnerMark, nodes, baseConnections).id).toBe("cfg-1");
        const orphan = node({ id: "solo", type: CanvasNodeType.Image, metadata: {} });
        expect(resolveInputOwner(orphan, [orphan], []).id).toBe("solo");
    });

    test("currentInputFingerprints 给出候选集且包含派发指纹", () => {
        const { nodes, result, fingerprint } = setup();
        const candidates = currentInputFingerprints(result, nodes, baseConnections, defaultConfig, buildNodeGenerationContext);
        expect(candidates).toContain(fingerprint);
    });
});

describe("isInputStale · 图片节点自产结果（原地生成）", () => {
    test("自产指纹按定稿提示词重建推导，未变不过期、接入新参考后过期", () => {
        const self = imageRef("img-self", "sk-self");
        const nodes = [self];
        // 派发自产口径：先按原始提示词出定稿，再以定稿提示词重建上下文算指纹（与派发实现一致）。
        const rawContext = buildNodeGenerationContext("img-self", nodes, [], "把背景换成海边");
        const effectivePrompt = rawContext.prompt.trim();
        const rebuilt = buildNodeGenerationContext("img-self", nodes, [], effectivePrompt);
        const config = buildGenerationConfig(defaultConfig, self, "image");
        const fingerprint = computeInputFingerprint(buildInputFingerprintParts(rebuilt, self, config, "image", false));
        const generated: CanvasNodeData = { ...self, metadata: { ...self.metadata, status: "success", prompt: effectivePrompt, inputFingerprint: fingerprint, inputOwnerId: "img-self" } };
        expect(isInputStale(generated, [generated], [], defaultConfig, buildNodeGenerationContext)).toBe(false);
        // 之后接入一张新的参考图再比较 → 输入已变。
        const ref = imageRef("img-new", "sk-new");
        const connections: CanvasConnection[] = [{ id: "cx", fromNodeId: "img-new", toNodeId: "img-self" }];
        expect(isInputStale(generated, [generated, ref], connections, defaultConfig, buildNodeGenerationContext)).toBe(true);
    });
});
