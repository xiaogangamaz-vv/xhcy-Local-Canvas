// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test} from "bun:test";

import { buildNodeGenerationContext} from "./canvas-node-generation";
import { REFERENCE_ROLE_INFO, type ReferenceRole} from "@/lib/canvas/reference-roles";
import i18n from "@/i18n";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData} from "@/types/canvas";
import { buildCharacterSheetDeployment} from "@/lib/canvas/character-studio";
import { createSubject} from "@/lib/canvas/subject-library";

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

describe("buildNodeGenerationContext · 参考视频/音频顺序", () => {
const videoNode = (id: string) => node({ id, type: CanvasNodeType.Video, metadata: { content: `https://example.com/${id}.mp4`, mimeType: "video/mp4"}});
const audioNode = (id: string) => node({ id, type: CanvasNodeType.Audio, metadata: { content: `https://example.com/${id}.mp3`, mimeType: "audio/mpeg"}});
const mediaNodes = [videoNode("vid-a"), videoNode("vid-b"), audioNode("aud-a"), audioNode("aud-b")];
const mediaConnections: CanvasConnection[] = mediaNodes.map((item, index) => ({ id: `mc${index}`, fromNodeId: item.id, toNodeId: "cfg-1"}));

test("同一份 referenceOrder 对视频/音频同样生效（各类内按相对序），无图片时也重排", () => {
const config = configNode({ prompt: "生成视频", referenceOrder: ["aud-b", "vid-b", "aud-a", "vid-a"]});
const context = buildNodeGenerationContext("cfg-1", [config, ...mediaNodes], mediaConnections, "生成视频");
expect(context.referenceVideos.map((video) => video.id)).toEqual(["vid-b", "vid-a"]);
expect(context.referenceAudios.map((audio) => audio.id)).toEqual(["aud-b", "aud-a"]);
expect(context.prompt).toBe("生成视频");
});

test("无标注时视频/音频保持连线序，上下文逐字节不变", () => {
const bare = buildNodeGenerationContext("cfg-1", [configNode({ prompt: "生成视频"}), ...mediaNodes], mediaConnections, "生成视频");
const empty = buildNodeGenerationContext("cfg-1", [configNode({ prompt: "生成视频", referenceRoles: {}, referenceOrder: []}), ...mediaNodes], mediaConnections, "生成视频");
expect(bare.referenceVideos.map((video) => video.id)).toEqual(["vid-a", "vid-b"]);
expect(bare.referenceAudios.map((audio) => audio.id)).toEqual(["aud-a", "aud-b"]);
expect(empty.referenceVideos.map((video) => video.id)).toEqual(bare.referenceVideos.map((video) => video.id));
expect(empty.referenceAudios.map((audio) => audio.id)).toEqual(bare.referenceAudios.map((audio) => audio.id));
expect(empty.prompt).toBe(bare.prompt);
});

test("图片/视频/音频混合时同一顺序列表各类独立重排，文本不纳入", () => {
const textNode = node({ id: "txt-1", type: CanvasNodeType.Text, metadata: { content: "旁白文本"}});
const mixed = [imgA, mediaNodes[0], textNode, imgB, mediaNodes[1]];
const mixedConnections: CanvasConnection[] = mixed.map((item, index) => ({ id: `xc${index}`, fromNodeId: item.id, toNodeId: "cfg-1"}));
const config = configNode({ prompt: "生成视频", referenceOrder: ["txt-1", "vid-b", "img-b", "vid-a", "img-a"]});
const context = buildNodeGenerationContext("cfg-1", [config, ...mixed], mixedConnections, "生成视频");
expect(context.referenceImages.map((image) => image.id)).toEqual(["img-b", "img-a"]);
expect(context.referenceVideos.map((video) => video.id)).toEqual(["vid-b", "vid-a"]);
expect(context.textCount).toBe(1);
expect(context.prompt).toContain("旁白文本");
});

test("@ 路径视频/音频顺序以提及为准，不按 referenceOrder 重排", () => {
const prompt = "@[node:vid-a] 先 @[node:vid-b] 后";
const config = configNode({ composerContent: prompt, prompt, referenceOrder: ["vid-b", "vid-a"]});
const context = buildNodeGenerationContext("cfg-1", [config, ...mediaNodes], mediaConnections, prompt);
expect(context.referenceVideos.map((video) => video.id)).toEqual(["vid-a", "vid-b"]);
expect(context.referenceAudios).toEqual([]);
});
});

describe("表情表/三视图派生 → 生成定稿组装（ComfyReel 小项 #9，只验组装不发调用）", () => {
test("派生配置节点经 buildNodeGenerationContext 定稿：提示词预填、参考图全带上且标 character", () => {
const subject = createSubject(
{ name: "林小满", profile: { appearance: "黑色长发" }, lockImages: [
{ assetId: "a1", storageKey: "img-1", url: "data:image/png;base64,back", role: "背面" },
{ assetId: "a2", storageKey: "img-2", url: "data:image/png;base64,front", role: "正面" },
] },
{ id: "subj-sheet", now: "2026-12-03T00:00:00.000Z" },
);
let seq = 0;
const deployment = buildCharacterSheetDeployment(subject, "expression", { x: 0, y: 0 }, { createId: () => `sheet-${seq++}` })!;
const config = deployment.nodes.find((item) => item.id === deployment.configNodeId)!;
const context = buildNodeGenerationContext(config.id, deployment.nodes, deployment.connections, config.metadata?.composerContent ?? "");
expect(context.imageCount).toBe(2);
// 主锁定图（正面）排第一，角色清单两张都标 character。
expect(context.referenceImages.map((image) => image.id)).toEqual(config.metadata?.referenceOrder);
expect(context.prompt).toContain("3×3");
expect(context.prompt).toContain(manifestHeader);
expect(context.prompt).toContain(imageLine(1, roleName("character")));
expect(context.prompt).toContain(imageLine(2, roleName("character")));
});
});
