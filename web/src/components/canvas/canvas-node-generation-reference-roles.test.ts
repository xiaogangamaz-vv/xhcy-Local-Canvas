// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test} from "bun:test";

import { buildNodeGenerationContext} from "./canvas-node-generation";
import { REFERENCE_ROLE_INFO, type ReferenceRole} from "@/lib/canvas/reference-roles";
import i18n from "@/i18n";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData} from "@/types/canvas";

const node = (partial: Partial<CanvasNodeData> & { id: string; type: CanvasNodeData["type"]}): CanvasNodeData => ({
title: partial.id,
position: { x: 0, y: 0},
width: 200,
height: 200,
...partial,
});

const imageNode = (id: string) => node({ id, type: CanvasNodeType.Image, metadata: { content: `data:image/png;base64,${id}`, mimeType: "image/png"}});
const imgA = imageNode("img-a");
const imgB = imageNode("img-b");
const imgC = imageNode("img-c");

const configNode = (metadata: CanvasNodeData["metadata"]) => node({ id: "cfg-1", type: CanvasNodeType.Config, metadata});

const connections: CanvasConnection[] = [
{ id: "c1", fromNodeId: "img-a", toNodeId: "cfg-1"},
{ id: "c2", fromNodeId: "img-b", toNodeId: "cfg-1"},
{ id: "c3", fromNodeId: "img-c", toNodeId: "cfg-1"},
];
const allNodes = (config: CanvasNodeData) => [config, imgA, imgB, imgC];

const en = Boolean(i18n.language?.startsWith("en"));
const manifestHeader = en ? "[Reference image roles]" : "【参考图角色】";
const roleName = (role: ReferenceRole) => (en? REFERENCE_ROLE_INFO[role].name.en: REFERENCE_ROLE_INFO[role].name.zh);
const imageLine = (index: number, body: string) => (en? `Image ${index} = ${body}`: `参考图${index}＝${body}`);

describe("buildNodeGenerationContext · 参考图角色与顺序", () => {
test("无标注时上下文与基线逐字节一致（提示词不变、参考图保持连线序）", () => {
const bare = buildNodeGenerationContext("cfg-1", allNodes(configNode({ prompt: "生成主图"})), connections, "生成主图");
const empty = buildNodeGenerationContext("cfg-1", allNodes(configNode({ prompt: "生成主图", referenceRoles: {}, referenceOrder: []})), connections, "生成主图");
expect(bare.prompt).toBe("生成主图");
expect(bare.referenceImages.map((image) => image.id)).toEqual(["img-a", "img-b", "img-c"]);
expect(empty.prompt).toBe(bare.prompt);
expect(empty.referenceImages.map((image) => image.id)).toEqual(["img-a", "img-b", "img-c"]);
expect(empty.prompt).not.toContain(manifestHeader);
});

test("角色+顺序：按持久化顺序重排，未列入者追加在后，清单按最终顺序编号", () => {
const config = configNode({ prompt: "生成主图", referenceRoles: { "img-a": "product", "img-c": "character"}, referenceOrder: ["img-c", "img-a"]});
const context = buildNodeGenerationContext("cfg-1", allNodes(config), connections, "生成主图");
expect(context.referenceImages.map((image) => image.id)).toEqual(["img-c", "img-a", "img-b"]);
expect(context.imageCount).toBe(3);
const manifest = context.prompt.split("\n\n").at(-1) || "";
expect(manifest.startsWith(manifestHeader)).toBe(true);
const lines = manifest.split("\n").slice(1);
expect(lines[0]).toContain(imageLine(1, roleName("character")));
expect(lines[1]).toContain(imageLine(2, roleName("product")));
expect(lines[2]).toContain(imageLine(3, en? "No role assigned": "未标注角色"));
expect(context.prompt.startsWith("生成主图")).toBe(true);
});

test("只有顺序没有角色：重排生效，但不拼清单、提示词不变", () => {
const config = configNode({ prompt: "生成主图", referenceOrder: ["img-b"]});
const context = buildNodeGenerationContext("cfg-1", allNodes(config), connections, "生成主图");
expect(context.referenceImages.map((image) => image.id)).toEqual(["img-b", "img-a", "img-c"]);
expect(context.prompt).toBe("生成主图");
});

test("@ 路径：提及顺序与持久化顺序冲突时以提及为准，角色清单按提及顺序编号", () => {
const prompt = "@[node:img-b] 参考这张，@[node:img-a] 还有这张";
const config = configNode({ composerContent: prompt, prompt, referenceRoles: { "img-a": "product"}, referenceOrder: ["img-a", "img-b"]});
const context = buildNodeGenerationContext("cfg-1", allNodes(config), connections, prompt);
expect(context.referenceImages.map((image) => image.id)).toEqual(["img-b", "img-a"]);
const manifest = context.prompt.split("\n\n").at(-1) || "";
expect(manifest.startsWith(manifestHeader)).toBe(true);
const lines = manifest.split("\n").slice(1);
expect(lines[0]).toContain(imageLine(1, en? "No role assigned": "未标注角色"));
expect(lines[1]).toContain(imageLine(2, roleName("product")));
});

test("悬空 id（节点已删）在角色与顺序里被丢弃，不影响其余标注", () => {
const config = configNode({ prompt: "生成主图", referenceRoles: { "gone-1": "product", "img-a": "style"}, referenceOrder: ["gone-1", "img-b"]});
const context = buildNodeGenerationContext("cfg-1", allNodes(config), connections, "生成主图");
expect(context.referenceImages.map((image) => image.id)).toEqual(["img-b", "img-a", "img-c"]);
const manifest = context.prompt.split("\n\n").at(-1) || "";
const lines = manifest.split("\n").slice(1);
expect(lines[1]).toContain(imageLine(2, roleName("style")));
expect(manifest).not.toContain("gone-1");
});

test("非法角色值被丢弃：不拼清单、不重排", () => {
const config = configNode({ prompt: "生成主图", referenceRoles: { "img-a": "hero"} as unknown as Record<string, ReferenceRole>});
const context = buildNodeGenerationContext("cfg-1", allNodes(config), connections, "生成主图");
expect(context.prompt).toBe("生成主图");
expect(context.referenceImages.map((image) => image.id)).toEqual(["img-a", "img-b", "img-c"]);
});

test("非配置节点不消费标注（角色只属于配置节点编排）", () => {
const source = node({ id: "img-a", type: CanvasNodeType.Image, metadata: { content: "data:image/png;base64,img-a", referenceRoles: { "img-b": "product"}, referenceOrder: ["img-b"]}});
const context = buildNodeGenerationContext("img-a", [source, imgB], [{ id: "c9", fromNodeId: "img-b", toNodeId: "img-a"}], "按参考图改");
expect(context.prompt).toBe("按参考图改");
expect(context.prompt).not.toContain(manifestHeader);
});
});
