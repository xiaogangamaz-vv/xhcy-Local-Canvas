// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { receiptLogLevel, resolveLogLevel } from "../src/components/agent/agent-log-level";

describe("receiptLogLevel", () => {
    test("successful tool receipt with an empty failed array is info, not error", () => {
        expect(receiptLogLevel({ ok: true, applied: 1, failed: [], createdNodes: [{ id: "text-1" }] })).toBe("info");
    });

    test("receipt with failed entries is error", () => {
        expect(receiptLogLevel({ ok: true, applied: 0, failed: [{ index: 0, type: "delete_node", error: "节点已锁定" }] })).toBe("error");
    });

    test("the failed array alone decides even without an ok field", () => {
        expect(receiptLogLevel({ failed: [] })).toBe("info");
        expect(receiptLogLevel({ failed: [{ index: 1 }] })).toBe("error");
    });

    test("the ok flag decides when there is no failed array", () => {
        expect(receiptLogLevel({ ok: true })).toBe("info");
        expect(receiptLogLevel({ ok: false })).toBe("error");
    });

    test("non-receipt values fall through to the next stage", () => {
        expect(receiptLogLevel({ type: "agent_log", message: "failed to load" })).toBe("");
        expect(receiptLogLevel("failed")).toBe("");
        expect(receiptLogLevel(null)).toBe("");
        expect(receiptLogLevel([{ ok: false }])).toBe("");
    });
});

describe("resolveLogLevel", () => {
    test("a successful receipt is info even though its JSON text contains the word \"failed\"", () => {
        const receipt = { ok: true, applied: 1, failed: [], createdNodes: [], updatedNodeIds: ["text-1"], deletedNodeIds: [] };
        const raw = JSON.stringify(receipt);
        expect(resolveLogLevel([receipt], `画布操作完成\n${raw}\n${raw}`)).toBe("info");
    });

    test("a receipt with failures is error", () => {
        const receipt = { ok: false, applied: 0, failed: [{ index: 0, error: "boom" }] };
        expect(resolveLogLevel([receipt], "画布操作完成")).toBe("error");
    });

    test("a declared level still outranks the receipt check", () => {
        expect(resolveLogLevel([{ level: "error", ok: true, failed: [] }], "画布操作完成")).toBe("error");
    });

    test("mcp.startup status keeps its existing priority", () => {
        expect(resolveLogLevel([{ type: "mcp.startup", status: "failed", ok: true, failed: [] }], "启动")).toBe("error");
        expect(resolveLogLevel([{ type: "mcp.startup", status: "cancelled" }], "启动")).toBe("warning");
        expect(resolveLogLevel([{ type: "mcp.startup", status: "ready" }], "启动失败")).toBe("info");
    });

    test("plain text mentioning failure still resolves to error via keywords (no regression)", () => {
        expect(resolveLogLevel([], "处理失败\n模型服务请求失败（HTTP 403）")).toBe("error");
        expect(resolveLogLevel([], "Log\nupstream request failed")).toBe("error");
    });

    test("plain informational text stays info", () => {
        expect(resolveLogLevel([], "画布操作完成\n已创建 3 个节点")).toBe("info");
    });
});
