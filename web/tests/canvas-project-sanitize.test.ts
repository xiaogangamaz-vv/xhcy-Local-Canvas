// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { sanitizeProjectData, summarizeSanitizeReports, validateCanvasExportFile } from "../src/lib/canvas/canvas-project-sanitize";

const goodNode = { id: "n1", type: "text", title: "节点", position: { x: 10, y: 20 }, width: 300, height: 160, metadata: { content: "hi" } };

describe("sanitizeProjectData 节点消毒", () => {
    test("完好项目原样通过，计数全 0", () => {
        const { project, report } = sanitizeProjectData({ nodes: [goodNode], connections: [{ id: "c1", fromNodeId: "n1", toNodeId: "n1" }], viewport: { x: 1, y: 2, k: 2 } });
        expect(report).toEqual({ repairedNodes: 0, droppedNodes: 0, droppedConnections: 0 });
        expect(project.nodes).toHaveLength(1);
        expect(project.connections).toHaveLength(1);
        expect(project.viewport).toEqual({ x: 1, y: 2, k: 2 });
    });

    test("缺 position/尺寸非法修默认值并计数（每节点至多计 1 次）", () => {
        const { project, report } = sanitizeProjectData({ nodes: [{ id: "n1", type: "image", title: "x", width: -5, height: Number.NaN }] });
        expect(report.repairedNodes).toBe(1);
        expect(report.droppedNodes).toBe(0);
        expect(project.nodes?.[0].position).toEqual({ x: 0, y: 0 });
        expect(project.nodes?.[0].width).toBeGreaterThan(0);
        expect(project.nodes?.[0].height).toBeGreaterThan(0);
    });

    test("缺 id、缺 type、重复 id 的节点被丢弃，重复保留首个", () => {
        const { project, report } = sanitizeProjectData({
            nodes: [goodNode, { ...goodNode, title: "重复" }, { type: "text", position: { x: 0, y: 0 }, width: 10, height: 10 }, { id: "n2", position: { x: 0, y: 0 }, width: 10, height: 10 }],
        });
        expect(report.droppedNodes).toBe(3);
        expect(project.nodes).toHaveLength(1);
        expect(project.nodes?.[0].title).toBe("节点");
    });

    test("metadata 非对象被丢弃并计修复；title 非字符串修复为空串", () => {
        const { project, report } = sanitizeProjectData({ nodes: [{ ...goodNode, metadata: "oops", title: 42 }] });
        expect(report.repairedNodes).toBe(1);
        expect(project.nodes?.[0].metadata).toBeUndefined();
        expect(project.nodes?.[0].title).toBe("");
    });

    test("nodes 非数组视为空；viewport 非法修复为默认", () => {
        const { project } = sanitizeProjectData({ nodes: "bad", connections: null, viewport: { x: "a" } });
        expect(project.nodes).toEqual([]);
        expect(project.connections).toEqual([]);
        expect(project.viewport).toEqual({ x: 0, y: 0, k: 1 });
    });

    test("非对象输入得到空项目而非抛错", () => {
        const { project, report } = sanitizeProjectData(null);
        expect(project.nodes).toEqual([]);
        expect(report.droppedNodes).toBe(0);
    });
});

describe("sanitizeProjectData 连线消毒", () => {
    test("悬空连线、重复连线 id、缺端点的连线被丢弃并计数", () => {
        const second = { ...goodNode, id: "n2" };
        const { project, report } = sanitizeProjectData({
            nodes: [goodNode, second],
            connections: [
                { id: "c1", fromNodeId: "n1", toNodeId: "n2" },
                { id: "c1", fromNodeId: "n1", toNodeId: "n2" },
                { id: "c2", fromNodeId: "n1", toNodeId: "ghost" },
                { id: "c3", fromNodeId: "n1" },
            ],
        });
        expect(report.droppedConnections).toBe(3);
        expect(project.connections).toHaveLength(1);
    });

    test("被丢弃节点的连线一并算悬空", () => {
        const { report } = sanitizeProjectData({ nodes: [goodNode, { type: "text" }], connections: [{ id: "c1", fromNodeId: "n1", toNodeId: "n2" }] });
        expect(report.droppedNodes).toBe(1);
        expect(report.droppedConnections).toBe(1);
    });
});

describe("validateCanvasExportFile 导入校验", () => {
    const goodFile = { app: "xhcy-canvas", version: 3, exportedAt: "2026-01-01T00:00:00.000Z", projects: [{ project: { id: "p1" }, files: [{ storageKey: "image:a", path: "projects/p1/files/a.png", mimeType: "image/png", bytes: 1 }] }] };

    test("合法文件通过", () => {
        const result = validateCanvasExportFile(goodFile);
        expect(result.ok).toBe(true);
    });

    test("app 不符、version 不符、projects 非数组分别给出具体原因", () => {
        expect(validateCanvasExportFile({ ...goodFile, app: "other" })).toMatchObject({ ok: false });
        const badVersion = validateCanvasExportFile({ ...goodFile, version: 2 });
        expect(badVersion.ok).toBe(false);
        if (!badVersion.ok) expect(badVersion.reason).toContain("version=2");
        expect(validateCanvasExportFile({ ...goodFile, projects: {} }).ok).toBe(false);
        expect(validateCanvasExportFile(null).ok).toBe(false);
        expect(validateCanvasExportFile("text").ok).toBe(false);
    });

    test("项目缺 project 或 files 条目不完整被拒", () => {
        expect(validateCanvasExportFile({ ...goodFile, projects: [{ files: [] }] }).ok).toBe(false);
        expect(validateCanvasExportFile({ ...goodFile, projects: [{ project: {}, files: [{ storageKey: "image:a" }] }] }).ok).toBe(false);
    });
});

describe("summarizeSanitizeReports", () => {
    test("汇总多份报告；全 0 时返回空串", () => {
        expect(summarizeSanitizeReports([{ repairedNodes: 0, droppedNodes: 0, droppedConnections: 0 }])).toBe("");
        expect(summarizeSanitizeReports([{ repairedNodes: 1, droppedNodes: 2, droppedConnections: 0 }, { repairedNodes: 0, droppedNodes: 0, droppedConnections: 3 }])).toBe("修复 1 个节点，丢弃 2 个坏节点，丢弃 3 条坏连线");
    });
});
