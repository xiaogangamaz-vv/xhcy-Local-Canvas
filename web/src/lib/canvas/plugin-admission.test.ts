// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { derivePluginCapabilities, validatePluginManifest } from "./plugin-admission";
import { SANDBOX_HTML_MAX_CHARS } from "./plugin-sandbox-bridge";
import type { CanvasPlugin } from "@/types/canvas-plugin";

const node = (patch?: Record<string, unknown>) => ({ type: "demo:card", title: "卡片", icon: null, defaultSize: { width: 320, height: 200 }, ...patch });
const plugin = (patch?: Record<string, unknown>): Record<string, unknown> => ({ id: "demo", name: "演示插件", version: "1.0.0", permissions: ["canvas-read"], nodes: [node()], ...patch });

describe("validatePluginManifest", () => {
    test("合法 manifest 通过且无警告", () => {
        const result = validatePluginManifest(plugin(), "1.2.0");
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.warnings).toEqual([]);
    });

    test("非对象与缺 id 拒载", () => {
        expect(validatePluginManifest(null, "1.2.0").ok).toBe(false);
        expect(validatePluginManifest("x", "1.2.0").ok).toBe(false);
        const missing = plugin();
        delete missing.id;
        expect(validatePluginManifest(missing, "1.2.0").ok).toBe(false);
    });

    test("id 含非法字符拒载", () => {
        expect(validatePluginManifest(plugin({ id: "bad id!" }), "1.2.0").ok).toBe(false);
        expect(validatePluginManifest(plugin({ id: "-leading-dash" }), "1.2.0").ok).toBe(false);
    });

    test("nodes 缺失或为空拒载", () => {
        expect(validatePluginManifest(plugin({ nodes: [] }), "1.2.0").ok).toBe(false);
        const missing = plugin();
        delete missing.nodes;
        expect(validatePluginManifest(missing, "1.2.0").ok).toBe(false);
    });

    test("节点缺 type 或 defaultSize 不可用拒载", () => {
        expect(validatePluginManifest(plugin({ nodes: [node({ type: "" })] }), "1.2.0").ok).toBe(false);
        expect(validatePluginManifest(plugin({ nodes: [node({ defaultSize: undefined })] }), "1.2.0").ok).toBe(false);
        expect(validatePluginManifest(plugin({ nodes: [node({ defaultSize: { width: 0, height: 10 } })] }), "1.2.0").ok).toBe(false);
    });

    test("节点类型与内置类型冲突拒载", () => {
        const result = validatePluginManifest(plugin({ nodes: [node({ type: "image" })] }), "1.2.0");
        expect(result.ok).toBe(false);
    });

    test("version 类型不对拒载，缺失只警告", () => {
        expect(validatePluginManifest(plugin({ version: 3 }), "1.2.0").ok).toBe(false);
        const missing = plugin();
        delete missing.version;
        const result = validatePluginManifest(missing, "1.2.0");
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.warnings.length).toBeGreaterThan(0);
    });

    test("minAppVersion 高于应用版本拒载，dev 版本号不按版本拒", () => {
        expect(validatePluginManifest(plugin({ minAppVersion: "2.0.0" }), "1.2.0").ok).toBe(false);
        expect(validatePluginManifest(plugin({ minAppVersion: "2.0.0" }), "dev").ok).toBe(true);
        expect(validatePluginManifest(plugin({ minAppVersion: "1.0.0" }), "1.2.0").ok).toBe(true);
        expect(validatePluginManifest(plugin({ minAppVersion: 2 }), "1.2.0").ok).toBe(false);
    });

    test("permissions 含未知值拒载，未声明只警告", () => {
        expect(validatePluginManifest(plugin({ permissions: ["root"] }), "1.2.0").ok).toBe(false);
        expect(validatePluginManifest(plugin({ permissions: "canvas-read" }), "1.2.0").ok).toBe(false);
        const undeclared = plugin();
        delete undeclared.permissions;
        const result = validatePluginManifest(undeclared, "1.2.0");
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.warnings.length).toBeGreaterThan(0);
    });

    test("css/setup 类型不对拒载", () => {
        expect(validatePluginManifest(plugin({ css: 42 }), "1.2.0").ok).toBe(false);
        expect(validatePluginManifest(plugin({ setup: "run" }), "1.2.0").ok).toBe(false);
    });

    test("无命名空间前缀与重复类型只警告", () => {
        const result = validatePluginManifest(plugin({ nodes: [node({ type: "plain" }), node({ type: "plain" })] }), "1.2.0");
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.warnings.length).toBe(3);
    });
});

describe("validatePluginManifest · B2 沙箱节点", () => {
    test("合法 sandbox 定义通过且无警告", () => {
        const result = validatePluginManifest(plugin({ nodes: [node({ renderMode: "sandbox", sandboxHtml: "<p>hi</p>" })] }), "1.2.0");
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.warnings).toEqual([]);
    });

    test("sandbox 模式缺 sandboxHtml 或为空拒载", () => {
        expect(validatePluginManifest(plugin({ nodes: [node({ renderMode: "sandbox" })] }), "1.2.0").ok).toBe(false);
        expect(validatePluginManifest(plugin({ nodes: [node({ renderMode: "sandbox", sandboxHtml: "" })] }), "1.2.0").ok).toBe(false);
        expect(validatePluginManifest(plugin({ nodes: [node({ renderMode: "sandbox", sandboxHtml: 42 })] }), "1.2.0").ok).toBe(false);
    });

    test("sandboxHtml 超过上限拒载，恰在上限通过", () => {
        const tooLarge = "x".repeat(SANDBOX_HTML_MAX_CHARS + 1);
        expect(validatePluginManifest(plugin({ nodes: [node({ renderMode: "sandbox", sandboxHtml: tooLarge })] }), "1.2.0").ok).toBe(false);
        const atLimit = "x".repeat(SANDBOX_HTML_MAX_CHARS);
        expect(validatePluginManifest(plugin({ nodes: [node({ renderMode: "sandbox", sandboxHtml: atLimit })] }), "1.2.0").ok).toBe(true);
    });

    test("renderMode 非法值拒载", () => {
        expect(validatePluginManifest(plugin({ nodes: [node({ renderMode: "iframe" })] }), "1.2.0").ok).toBe(false);
        expect(validatePluginManifest(plugin({ nodes: [node({ renderMode: 1 })] }), "1.2.0").ok).toBe(false);
    });

    test("react 模式（显式或缺省）误带 sandboxHtml 只警告", () => {
        const explicit = validatePluginManifest(plugin({ nodes: [node({ renderMode: "react", sandboxHtml: "<p/>" })] }), "1.2.0");
        expect(explicit.ok).toBe(true);
        if (explicit.ok) expect(explicit.warnings.length).toBe(1);
        const implicit = validatePluginManifest(plugin({ nodes: [node({ sandboxHtml: "<p/>" })] }), "1.2.0");
        expect(implicit.ok).toBe(true);
        if (implicit.ok) expect(implicit.warnings.length).toBe(1);
    });
});

describe("derivePluginCapabilities", () => {
    test("sandbox 节点标注 sandboxRender，与同 realm 的 customUi 区分且不进恒在部分", () => {
        const keys = derivePluginCapabilities(plugin({ nodes: [node({ renderMode: "sandbox", sandboxHtml: "<p/>" })] }) as unknown as CanvasPlugin).map((item) => item.key);
        expect(keys).toEqual(["nodes", "sandboxRender", "canvasRead", "canvasWrite", "aiGenerate", "storage", "network"]);
    });

    test("宿主能力面恒在，结构特征逐项判定", () => {
        const bare = derivePluginCapabilities(plugin() as unknown as CanvasPlugin).map((item) => item.key);
        expect(bare).toEqual(["nodes", "canvasRead", "canvasWrite", "aiGenerate", "storage", "network"]);
        const rich = derivePluginCapabilities(plugin({ css: ".x{}", setup: () => {}, nodes: [node({ Panel: () => null })] }) as unknown as CanvasPlugin);
        expect(rich.map((item) => item.key)).toEqual(["nodes", "customUi", "styles", "setup", "canvasRead", "canvasWrite", "aiGenerate", "storage", "network"]);
        expect(rich.filter((item) => item.high).map((item) => item.key)).toEqual(["setup", "canvasWrite", "aiGenerate", "network"]);
    });
});
