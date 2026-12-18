// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { DIRECTOR_PRESETS } from "./director-presets";
import { resolveStyleSources, styleNodeAudience } from "./style-resolution";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

const node = (partial: Partial<CanvasNodeData> & { id: string; type: CanvasNodeData["type"] }): CanvasNodeData => ({ title: partial.id, position: { x: 0, y: 0 }, width: 200, height: 200, ...partial });
const presetA = DIRECTOR_PRESETS[0].id;
const presetB = DIRECTOR_PRESETS[1].id;
const styleNode = (id: string, presetId: string, extra?: CanvasNodeData["metadata"]) =>
    node({ id, type: CanvasNodeType.Style, metadata: { directorSelections: [{ presetId, dimensions: ["style", "lighting"] }], ...extra } });

describe("resolveStyleSources 组内继承与优先级", () => {
    test("同组风格节点被组内生成节点继承（无需连线）", () => {
        const config = node({ id: "cfg", type: CanvasNodeType.Config, metadata: { groupId: "g1", generationMode: "video" } });
        const group = node({ id: "g1", type: CanvasNodeType.Group });
        const style = styleNode("s1", presetA, { groupId: "g1" });
        const resolution = resolveStyleSources(config, [config, group, style], []);
        expect(resolution.sources.map((source) => [source.nodeId, source.tier])).toEqual([["s1", "group"]]);
        expect(resolution.selections).toHaveLength(1);
    });

    test("连到分组节点的风格节点对组内成员生效", () => {
        const config = node({ id: "cfg", type: CanvasNodeType.Config, metadata: { groupId: "g1" } });
        const group = node({ id: "g1", type: CanvasNodeType.Group });
        const style = styleNode("s1", presetA);
        const connections: CanvasConnection[] = [{ id: "c1", fromNodeId: "s1", toNodeId: "g1" }];
        const resolution = resolveStyleSources(config, [config, group, style], connections);
        expect(resolution.sources.map((source) => source.tier)).toEqual(["group"]);
    });

    test("优先级 own < group < direct，同维度覆盖标注到被压来源", () => {
        const config = node({
            id: "cfg",
            type: CanvasNodeType.Config,
            metadata: { groupId: "g1", directorSelections: [{ presetId: presetA, dimensions: ["style"] }], stylePalette: ["#111111"] },
        });
        const groupStyle = styleNode("sg", presetB, { groupId: "g1", stylePalette: ["#222222"] });
        const directStyle = styleNode("sd", presetA, { styleGrading: "teal-orange" });
        const connections: CanvasConnection[] = [{ id: "c1", fromNodeId: "sd", toNodeId: "cfg" }];
        const resolution = resolveStyleSources(config, [config, groupStyle, directStyle], connections);
        expect(resolution.sources.map((source) => source.tier)).toEqual(["own", "group", "direct"]);
        // style 维度最终由 direct 胜出，own/group 标注被覆盖；lighting 由 direct 胜出，group 被覆盖。
        expect(resolution.sources[0].overriddenDimensions).toEqual(["style"]);
        expect(resolution.sources[1].overriddenDimensions.sort()).toEqual(["lighting", "style"]);
        expect(resolution.sources[2].overriddenDimensions).toEqual([]);
        // 配色取最后一个有定义的（group），own 配色被覆盖；调色取 direct。
        expect(resolution.palette).toEqual(["#222222"]);
        expect(resolution.sources[0].paletteOverridden).toBe(true);
        expect(resolution.gradingId).toBe("teal-orange");
    });

    test("同一风格节点同组+直连只算一次且取 direct 档", () => {
        const config = node({ id: "cfg", type: CanvasNodeType.Config, metadata: { groupId: "g1" } });
        const style = styleNode("s1", presetA, { groupId: "g1" });
        const connections: CanvasConnection[] = [{ id: "c1", fromNodeId: "s1", toNodeId: "cfg" }];
        const resolution = resolveStyleSources(config, [config, style], connections);
        expect(resolution.sources).toHaveLength(1);
        expect(resolution.sources[0].tier).toBe("direct");
    });

    test("非配置生成节点自身勾选不生效，组内风格仍继承；无风格时空解析", () => {
        const video = node({ id: "v1", type: CanvasNodeType.Video, metadata: { groupId: "g1", generationMode: "video", directorSelections: [{ presetId: presetA, dimensions: ["style"] }] } });
        const style = styleNode("s1", presetB, { groupId: "g1" });
        const resolution = resolveStyleSources(video, [video, style], []);
        expect(resolution.sources.map((source) => source.nodeId)).toEqual(["s1"]);
        const empty = resolveStyleSources(video, [video], []);
        expect(empty.sources).toEqual([]);
        expect(empty.selections).toEqual([]);
    });

    test("styleNodeAudience：直连/同组/连分组三路影响面去重", () => {
        const style = styleNode("s1", presetA, { groupId: "g1" });
        const inGroup = node({ id: "cfg1", type: CanvasNodeType.Config, metadata: { groupId: "g1" } });
        const direct = node({ id: "cfg2", type: CanvasNodeType.Config, metadata: {} });
        const group2 = node({ id: "g2", type: CanvasNodeType.Group });
        const inGroup2 = node({ id: "cfg3", type: CanvasNodeType.Config, metadata: { groupId: "g2" } });
        const plainImage = node({ id: "img1", type: CanvasNodeType.Image, metadata: { groupId: "g1", content: "data:," } });
        const connections: CanvasConnection[] = [
            { id: "c1", fromNodeId: "s1", toNodeId: "cfg2" },
            { id: "c2", fromNodeId: "s1", toNodeId: "g2" },
        ];
        const audience = styleNodeAudience(style, [style, inGroup, direct, group2, inGroup2, plainImage], connections);
        expect(audience.map((item) => [item.nodeId, item.via]).sort()).toEqual([
            ["cfg1", "group"],
            ["cfg2", "direct"],
            ["cfg3", "group"],
        ]);
    });
});
