// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

import { buildCharacterDeployment, buildCharacterSheetDeployment, buildCharacterSheetPrompt, groupLockImagesBySlot, primaryLockReference, setLockImageSlot, summarizeCharacterUsage, viewSlotOfRole, type CharacterUsageProjectInput } from "./character-studio";
import { createSubject, type Subject, type SubjectLockImage } from "./subject-library";

const NOW = "2026-12-03T00:00:00.000Z";

const character = (lockImages: SubjectLockImage[]): Subject =>
    createSubject(
        {
            name: "林小满",
            profile: { appearance: "黑色长发，杏眼", outfit: "米白针织开衫", personality: "安静克制" },
            lockImages,
        },
        { id: "subj-1", now: NOW },
    );

describe("viewSlotOfRole / groupLockImagesBySlot / setLockImageSlot", () => {
    test("role 关键词派生槽位：背优先于侧、特写优先于正", () => {
        expect(viewSlotOfRole("背面")).toBe("back");
        expect(viewSlotOfRole("左侧面")).toBe("side");
        expect(viewSlotOfRole("面部特写")).toBe("closeup");
        expect(viewSlotOfRole("正面特写")).toBe("closeup");
        expect(viewSlotOfRole("正面")).toBe("front");
        expect(viewSlotOfRole("三视图")).toBe("other");
        expect(viewSlotOfRole("")).toBe("other");
        expect(viewSlotOfRole(undefined)).toBe("other");
    });

    test("英文槽位词整词匹配：background/surface/inside 不误归槽（#12c）", () => {
        expect(viewSlotOfRole("background")).toBe("other");
        expect(viewSlotOfRole("surface detail")).toBe("other");
        expect(viewSlotOfRole("inside view")).toBe("other");
        expect(viewSlotOfRole("back view")).toBe("back");
        expect(viewSlotOfRole("face close-up")).toBe("closeup");
        expect(viewSlotOfRole("side-profile")).toBe("side");
    });

    test("分组保持原序并带原下标", () => {
        const images: SubjectLockImage[] = [
            { assetId: "a1", role: "正面" },
            { assetId: "a2", role: "背面" },
            { assetId: "a3", role: "正面" },
            { assetId: "a4" },
        ];
        const groups = groupLockImagesBySlot(images);
        expect(groups.front.map((item) => item.index)).toEqual([0, 2]);
        expect(groups.back.map((item) => item.index)).toEqual([1]);
        expect(groups.other.map((item) => item.index)).toEqual([3]);
    });

    test("改槽位写规范 role；移回 other 时清掉已知槽位标签、保留自定义文本", () => {
        const images: SubjectLockImage[] = [{ assetId: "a1" }, { assetId: "a2", role: "三视图" }];
        const slotted = setLockImageSlot(images, 0, "back");
        expect(slotted[0].role).toBe("背面");
        expect(images[0].role).toBeUndefined();
        expect(setLockImageSlot(slotted, 0, "other")[0].role).toBeUndefined();
        expect(setLockImageSlot(images, 1, "other")[1].role).toBe("三视图");
    });
});

describe("buildCharacterDeployment", () => {
    const locks: SubjectLockImage[] = [
        { assetId: "a1", storageKey: "img-1", url: "blob:front", role: "背面" },
        { assetId: "a2", storageKey: "img-2", url: "blob:face", role: "正面" },
        { assetId: "a3" },
    ];

    test("无可用锁定图返回 null（与「用于生成」空引用早退同口径）", () => {
        expect(buildCharacterDeployment(character([{ assetId: "a3" }]), { x: 0, y: 0 })).toBeNull();
        expect(buildCharacterDeployment(character([]), { x: 0, y: 0 })).toBeNull();
    });

    test("成套编排：设定文本 + 角色节点（主图取正面槽）+ 锁定图成行，不建连线", () => {
        let seq = 0;
        const deployment = buildCharacterDeployment(character(locks), { x: 400, y: 200 }, () => `id-${seq++}`);
        expect(deployment).not.toBeNull();
        expect(deployment!.imageCount).toBe(2);
        expect(deployment!.connections).toEqual([]);
        const [text, role, ...images] = deployment!.nodes;
        expect(text.type).toBe(CanvasNodeType.Text);
        expect(text.metadata?.content).toContain("黑色长发，杏眼");
        expect(role.type).toBe(CanvasNodeType.Character);
        expect(role.title).toBe("林小满");
        expect(role.metadata?.content).toBe("blob:face");
        expect(role.metadata?.storageKey).toBe("img-2");
        expect(role.metadata?.prompt).toContain("米白针织开衫");
        expect(images.map((item) => item.type)).toEqual([CanvasNodeType.Image, CanvasNodeType.Image]);
        expect(images[0].position.x).toBeGreaterThan(role.position.x);
        expect(primaryLockReference(character(locks))?.storageKey).toBe("img-2");
    });

    test("设定为空时不落文本节点，角色节点 prompt 为空串", () => {
        let seq = 0;
        const bare = createSubject({ name: "无设定", lockImages: [{ assetId: "a1", url: "blob:x" }] }, { id: "s2", now: NOW });
        const deployment = buildCharacterDeployment(bare, { x: 0, y: 0 }, () => `id-${seq++}`);
        expect(deployment!.nodes.map((item) => item.type)).toEqual([CanvasNodeType.Character, CanvasNodeType.Image]);
        expect(deployment!.nodes[0].metadata?.prompt).toBe("");
    });
});

describe("summarizeCharacterUsage", () => {
    const node = (id: string, type: CanvasNodeData["type"], metadata: CanvasNodeData["metadata"]): CanvasNodeData => ({ id, type, title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata });

    test("四类各归其位、每节点只计一次、跨项目汇总", () => {
        const subject = character([{ assetId: "a1", storageKey: "img-1", url: "https://cdn/lock.png", role: "正面" }]);
        const projects: CharacterUsageProjectInput[] = [
            {
                id: "p1",
                title: "项目一",
                nodes: [
                    node("anchor-img", CanvasNodeType.Image, { storageKey: "img-1", content: "blob:x" }),
                    node("anchor-char", CanvasNodeType.Character, { content: "https://cdn/lock.png" }),
                    node("gen-result", CanvasNodeType.Image, { content: "blob:out", references: ["https://cdn/lock.png"] }),
                    node("owned", CanvasNodeType.Image, { content: "blob:out2", inputOwnerId: "anchor-char" }),
                    node("down", CanvasNodeType.Text, { content: "下游" }),
                    node("unrelated", CanvasNodeType.Text, { content: "无关" }),
                ],
                connections: [
                    { id: "c1", fromNodeId: "anchor-img", toNodeId: "down" },
                    { id: "c2", fromNodeId: "anchor-img", toNodeId: "gen-result" },
                ],
            },
            { id: "p2", title: "项目二", nodes: [node("other", CanvasNodeType.Text, { content: "无" })], connections: [] },
        ];
        const summary = summarizeCharacterUsage(subject, projects);
        expect(summary.projects).toHaveLength(1);
        const first = summary.projects[0];
        expect(first.anchors.map((item) => item.nodeId)).toEqual(["anchor-img", "anchor-char"]);
        expect(first.referenceUses.map((item) => item.nodeId)).toEqual(["gen-result"]);
        expect(first.ownedResults.map((item) => item.nodeId)).toEqual(["owned"]);
        // gen-result 同时是连线下游，但已归 reference 类，不重复计。
        expect(first.downstream.map((item) => item.nodeId)).toEqual(["down"]);
        expect(summary.totals).toEqual({ anchor: 2, reference: 1, owned: 1, downstream: 1 });
    });

    test("批量图子项的 storageKey 也算锚点；无锁图引用时不产出项目条目", () => {
        const subject = character([{ assetId: "a1", storageKey: "img-9", role: "正面" }]);
        const projects: CharacterUsageProjectInput[] = [
            { id: "p1", title: "项目一", nodes: [node("batch", CanvasNodeType.Image, { images: [{ id: "i1", status: "success", content: "blob:b", storageKey: "img-9", naturalWidth: 1, naturalHeight: 1, bytes: 1, mimeType: "image/png" }] })], connections: [] },
        ];
        const summary = summarizeCharacterUsage(subject, projects);
        expect(summary.projects[0].anchors.map((item) => item.nodeId)).toEqual(["batch"]);
    });
});

describe("buildCharacterSheetPrompt / buildCharacterSheetDeployment（表情表/三视图派生）", () => {
    const locks: SubjectLockImage[] = [
        { assetId: "a1", storageKey: "img-1", url: "blob:back", role: "背面" },
        { assetId: "a2", storageKey: "img-2", url: "blob:front", role: "正面" },
        { assetId: "a3" },
    ];

    test("提示词：身份锁定 + 设定拼入 + 版式规格 + 无文字要求；空设定不拼空行", () => {
        const expression = buildCharacterSheetPrompt(character(locks), "expression");
        expect(expression).toContain("同一角色");
        expect(expression).toContain("黑色长发，杏眼");
        expect(expression).toContain("米白针织开衫");
        expect(expression).toContain("3×3");
        expect(expression).toContain("不要出现任何文字");
        const turnaround = buildCharacterSheetPrompt(character(locks), "turnaround");
        expect(turnaround).toContain("正面、侧面、背面");
        expect(turnaround).not.toContain("3×3");
        const bare = createSubject({ name: "无设定", lockImages: locks }, { id: "subj-2", now: NOW });
        expect(buildCharacterSheetPrompt(bare, "expression")).not.toContain("角色设定：");
        expect(buildCharacterSheetPrompt(character(locks), "turnaround", "en")).toContain("front view, side profile view, back view");
        expect(buildCharacterSheetPrompt(character(locks), "expression", "en")).toContain("No text");
    });

    test("无可用锁定图返回 null（调用方显形失败，不静默）", () => {
        expect(buildCharacterSheetDeployment(character([{ assetId: "a3" }]), "expression", { x: 0, y: 0 })).toBeNull();
        expect(buildCharacterSheetDeployment(character([]), "turnaround", { x: 0, y: 0 })).toBeNull();
    });

    test("派生编排：主图排第一、参考图逐张连线进配置节点、预填提示词/画幅/角色标注", () => {
        let seq = 0;
        const deployment = buildCharacterSheetDeployment(character(locks), "turnaround", { x: 100, y: 50 }, { model: "img-model", createId: () => `id-${seq++}` });
        expect(deployment).not.toBeNull();
        expect(deployment!.referenceCount).toBe(2);
        const config = deployment!.nodes.find((node) => node.id === deployment!.configNodeId)!;
        const images = deployment!.nodes.filter((node) => node.type === CanvasNodeType.Image);
        expect(images.map((node) => node.metadata?.storageKey)).toEqual(["img-2", "img-1"]);
        expect(deployment!.connections.map((conn) => [conn.fromNodeId, conn.toNodeId])).toEqual(images.map((node) => [node.id, config.id]));
        expect(config.type).toBe(CanvasNodeType.Config);
        expect(config.title).toBe("林小满 三视图");
        expect(config.metadata?.generationMode).toBe("image");
        expect(config.metadata?.model).toBe("img-model");
        expect(config.metadata?.size).toBe("16:9");
        expect(config.metadata?.count).toBe(1);
        expect(config.metadata?.status).toBe("idle");
        expect(config.metadata?.composerContent).toBe(deployment!.prompt);
        expect(config.metadata?.referenceOrder).toEqual(images.map((node) => node.id));
        expect(config.metadata?.referenceRoles).toEqual(Object.fromEntries(images.map((node) => [node.id, "character"])));
        // 配置节点在参考图行下方左对齐，不与参考图重叠。
        expect(config.position.x).toBe(100);
        expect(config.position.y).toBeGreaterThan(images[0].position.y + images[0].height);
    });

    test("表情表画幅 1:1；不给 model 时不写 model（回退全局配置）；标题可由调用方按语言给", () => {
        const deployment = buildCharacterSheetDeployment(character(locks), "expression", { x: 0, y: 0 }, { title: "Lin Expression Sheet", lang: "en" });
        const config = deployment!.nodes.find((node) => node.id === deployment!.configNodeId)!;
        expect(config.title).toBe("Lin Expression Sheet");
        expect(config.metadata?.size).toBe("1:1");
        expect(config.metadata?.model).toBeUndefined();
        expect(config.metadata?.composerContent).toContain("3x3 grid");
    });
});
