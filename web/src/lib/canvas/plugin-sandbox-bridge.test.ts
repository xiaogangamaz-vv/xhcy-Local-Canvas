// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasNodeData } from "@/types/canvas";
import {
    buildSandboxInitMessage,
    buildSandboxPropsMessage,
    buildSandboxSrcDoc,
    clampSandboxRequestedHeight,
    getSandboxNodeFields,
    handleSandboxGuestMessage,
    parseSandboxGuestMessage,
    sanitizeSandboxMetadataPatch,
    serializeSandboxTheme,
    SANDBOX_BRIDGE_SCRIPT,
    SANDBOX_CSP,
    SANDBOX_IFRAME_SANDBOX_ATTR,
    SANDBOX_REQUEST_MAX_HEIGHT,
    SANDBOX_REQUEST_MIN_HEIGHT,
    type SandboxIntentHost,
} from "./plugin-sandbox-bridge";

const node = (patch?: Record<string, unknown>): CanvasNodeData => ({ id: "n1", type: "sandbox-demo:counter", title: "计数卡", position: { x: 10, y: 20 }, width: 300, height: 240, metadata: { sandboxCount: 3 }, ...patch }) as unknown as CanvasNodeData;

describe("getSandboxNodeFields", () => {
    test("sandbox 定义读出字段，其余一律 null", () => {
        expect(getSandboxNodeFields({ renderMode: "sandbox", sandboxHtml: "<p>x</p>" })).toEqual({ renderMode: "sandbox", sandboxHtml: "<p>x</p>" });
        expect(getSandboxNodeFields({ renderMode: "sandbox", sandboxHtml: "" })).toBeNull();
        expect(getSandboxNodeFields({ renderMode: "sandbox" })).toBeNull();
        expect(getSandboxNodeFields({ renderMode: "react", sandboxHtml: "<p>x</p>" })).toBeNull();
        expect(getSandboxNodeFields({})).toBeNull();
        expect(getSandboxNodeFields(null)).toBeNull();
        expect(getSandboxNodeFields(undefined)).toBeNull();
    });
});

describe("parseSandboxGuestMessage", () => {
    test("三种合法意图通过校验", () => {
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "updateMetadata", payload: { patch: { a: 1 } } }).ok).toBe(true);
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "applyOps", payload: { ops: [{ type: "update_node", id: "n1" }] } }).ok).toBe(true);
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "requestSize", payload: { height: 200 } }).ok).toBe(true);
    });

    test("版本不对、类型不对、非对象拒绝", () => {
        expect(parseSandboxGuestMessage({ v: 2, type: "intent", action: "requestSize", payload: { height: 1 } })).toEqual({ ok: false, reason: "bad-version" });
        expect(parseSandboxGuestMessage({ v: 1, type: "props", action: "requestSize", payload: { height: 1 } })).toEqual({ ok: false, reason: "unknown-type" });
        expect(parseSandboxGuestMessage(null)).toEqual({ ok: false, reason: "not-object" });
        expect(parseSandboxGuestMessage("intent")).toEqual({ ok: false, reason: "not-object" });
        expect(parseSandboxGuestMessage([{ v: 1 }])).toEqual({ ok: false, reason: "not-object" });
    });

    test("action 不在白名单拒绝（防 guest 借桥摸宿主其他能力）", () => {
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "deleteNode", payload: {} })).toEqual({ ok: false, reason: "unknown-action" });
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "updateMetadata2", payload: { patch: {} } })).toEqual({ ok: false, reason: "unknown-action" });
    });

    test("payload 形状不对拒绝", () => {
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "updateMetadata", payload: { patch: [1] } }).ok).toBe(false);
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "updateMetadata", payload: {} }).ok).toBe(false);
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "applyOps", payload: { ops: "x" } }).ok).toBe(false);
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "applyOps", payload: { ops: [{ id: "n1" }] } }).ok).toBe(false);
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "requestSize", payload: { height: "200" } }).ok).toBe(false);
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "requestSize", payload: { height: Number.NaN } }).ok).toBe(false);
        expect(parseSandboxGuestMessage({ v: 1, type: "intent", action: "requestSize" }).ok).toBe(false);
    });
});

describe("sanitizeSandboxMetadataPatch", () => {
    test("只留 JSON 纯数据，函数/undefined 丢弃，原型污染键丢弃", () => {
        const patch = JSON.parse('{"__proto__":{"polluted":true},"constructor":1}') as Record<string, unknown>;
        patch.keep = { n: 1, s: "x", b: true, nil: null, list: [1, "a", null] };
        patch.dropFn = () => 1;
        patch.dropUndef = undefined;
        const cleaned = sanitizeSandboxMetadataPatch(patch);
        expect(cleaned).toEqual({ keep: { n: 1, s: "x", b: true, nil: null, list: [1, "a", null] } });
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    test("非对象 patch 返回 null", () => {
        expect(sanitizeSandboxMetadataPatch(null)).toBeNull();
        expect(sanitizeSandboxMetadataPatch([1, 2])).toBeNull();
        expect(sanitizeSandboxMetadataPatch("x")).toBeNull();
    });
});

describe("handleSandboxGuestMessage 意图路由", () => {
    function fakeHost() {
        const calls: { metadata: unknown[]; ops: unknown[]; heights: number[] } = { metadata: [], ops: [], heights: [] };
        const host: SandboxIntentHost = {
            updateMetadata: (patch) => calls.metadata.push(patch),
            applyOps: (ops) => calls.ops.push(ops),
            requestSize: (height) => calls.heights.push(height),
        };
        return { host, calls };
    }

    test("updateMetadata 落到消毒后的 patch", () => {
        const { host, calls } = fakeHost();
        const patch = JSON.parse('{"__proto__":{"x":1},"sandboxCount":5}') as Record<string, unknown>;
        patch.fn = () => 1;
        const result = handleSandboxGuestMessage({ v: 1, type: "intent", action: "updateMetadata", payload: { patch } }, host);
        expect(result).toEqual({ ok: true, action: "updateMetadata" });
        expect(calls.metadata).toEqual([{ sandboxCount: 5 }]);
    });

    test("applyOps 原样转交受控执行面", () => {
        const { host, calls } = fakeHost();
        const ops = [{ type: "update_node", id: "n1", patch: { title: "新标题" } }];
        const result = handleSandboxGuestMessage({ v: 1, type: "intent", action: "applyOps", payload: { ops } }, host);
        expect(result.ok).toBe(true);
        expect(calls.ops).toEqual([ops]);
    });

    test("requestSize 宿主夹取后应用", () => {
        const { host, calls } = fakeHost();
        handleSandboxGuestMessage({ v: 1, type: "intent", action: "requestSize", payload: { height: 10 } }, host);
        handleSandboxGuestMessage({ v: 1, type: "intent", action: "requestSize", payload: { height: 99999 } }, host);
        handleSandboxGuestMessage({ v: 1, type: "intent", action: "requestSize", payload: { height: 333.6 } }, host);
        expect(calls.heights).toEqual([SANDBOX_REQUEST_MIN_HEIGHT, SANDBOX_REQUEST_MAX_HEIGHT, 334]);
        expect(clampSandboxRequestedHeight(80)).toBe(80);
        expect(clampSandboxRequestedHeight(1200)).toBe(1200);
    });

    test("非法消息宿主一步都不执行", () => {
        const { host, calls } = fakeHost();
        expect(handleSandboxGuestMessage({ v: 1, type: "intent", action: "rm", payload: {} }, host).ok).toBe(false);
        expect(handleSandboxGuestMessage({ v: 9, type: "intent", action: "requestSize", payload: { height: 100 } }, host).ok).toBe(false);
        expect(calls).toEqual({ metadata: [], ops: [], heights: [] });
    });
});

describe("宿主消息构造与 props 裁剪", () => {
    test("init 带节点 id、扁平主题与语言", () => {
        const message = buildSandboxInitMessage("n1", canvasThemes.dark, "zh-CN");
        expect(message).toMatchObject({ v: 1, type: "init", nodeId: "n1", locale: "zh-CN" });
        expect(message.theme["node.panel"]).toBe(canvasThemes.dark.node.panel);
        expect(message.theme["canvas.background"]).toBe(canvasThemes.dark.canvas.background);
        expect(Object.values(message.theme).every((value) => typeof value === "string")).toBe(true);
        expect(serializeSandboxTheme(canvasThemes.light)["selection.stroke"]).toBe(canvasThemes.light.selection.stroke);
    });

    test("props 只带身份/几何子集与选中态，position 不下发", () => {
        const message = buildSandboxPropsMessage(node(), true);
        expect(message.data).toEqual({ id: "n1", type: "sandbox-demo:counter", title: "计数卡", width: 300, height: 240 });
        expect(message.selected).toBe(true);
        expect(message.metadata).toEqual({ sandboxCount: 3 });
    });

    test("长 data URL 只留省略标记，长字符串截断，深层嵌套截断", () => {
        const big = `data:image/png;base64,${"A".repeat(5000)}`;
        const message = buildSandboxPropsMessage(node({ metadata: { content: big, long: "x".repeat(40000), deep: { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } } } }), false);
        const metadata = message.metadata as Record<string, unknown>;
        expect(metadata.content).toBe(`[omitted data url, ${big.length} chars]`);
        expect((metadata.long as string).length).toBeLessThan(40000);
        expect(JSON.stringify(metadata.deep)).not.toContain('"g"');
    });
});

describe("srcDoc 组装", () => {
    test("含 CSP meta、桥脚本与插件 HTML，且 CSP 在插件内容之前", () => {
        const doc = buildSandboxSrcDoc('<div id="x">hi</div><script>window.XhcySandbox.onProps(function(){})</script>');
        expect(doc).toContain(`http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}"`);
        expect(doc).toContain(SANDBOX_BRIDGE_SCRIPT);
        expect(doc).toContain('<div id="x">hi</div>');
        expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf('<div id="x">'));
        expect(doc.indexOf("XhcySandbox={")).toBeLessThan(doc.indexOf('<div id="x">'));
        expect(SANDBOX_CSP).toContain("connect-src 'none'");
        expect(SANDBOX_CSP).toContain("default-src 'none'");
    });

    test("iframe sandbox 属性只有 allow-scripts，绝不含 allow-same-origin", () => {
        expect(SANDBOX_IFRAME_SANDBOX_ATTR).toBe("allow-scripts");
        expect(SANDBOX_IFRAME_SANDBOX_ATTR).not.toContain("allow-same-origin");
    });
});
