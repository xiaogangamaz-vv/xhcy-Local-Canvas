// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, test } from "bun:test";

import { readSystemClipboard } from "./canvas-clipboard";

// NB-4 回归：剪贴板读权限被拒时，粘贴入口不许再抛未捕获的 NotAllowedError，
// 必须落成一个可判定的结果，由调用方给用户可见提示。
const originalNavigator = globalThis.navigator;

function stubClipboard(clipboard: unknown) {
    Object.defineProperty(globalThis, "navigator", { value: { clipboard }, configurable: true });
}

afterEach(() => {
    Object.defineProperty(globalThis, "navigator", { value: originalNavigator, configurable: true });
});

describe("readSystemClipboard", () => {
    test("permission denial resolves to a denied result instead of throwing", async () => {
        stubClipboard({
            read: async () => {
                throw new DOMException("Failed to execute 'read' on 'Clipboard': Read permission denied", "NotAllowedError");
            },
            readText: async () => {
                throw new DOMException("Read permission denied", "NotAllowedError");
            },
        });
        await expect(readSystemClipboard()).resolves.toEqual({ kind: "denied" });
    });

    test("an image item resolves to an image File", async () => {
        const blob = new Blob(["fake-png"], { type: "image/png" });
        stubClipboard({
            read: async () => [{ types: ["image/png"], getType: async () => blob }],
            readText: async () => "",
        });
        const result = await readSystemClipboard();
        expect(result.kind).toBe("image");
        if (result.kind === "image") {
            expect(result.file).toBeInstanceOf(File);
            expect(result.file.type).toBe("image/png");
        }
    });

    test("text-only clipboard resolves to text", async () => {
        stubClipboard({
            read: async () => [],
            readText: async () => "剪贴板文字",
        });
        await expect(readSystemClipboard()).resolves.toEqual({ kind: "text", text: "剪贴板文字" });
    });

    test("empty clipboard resolves to empty", async () => {
        stubClipboard({
            read: async () => [],
            readText: async () => "",
        });
        await expect(readSystemClipboard()).resolves.toEqual({ kind: "empty" });
    });

    test("missing clipboard API resolves to unavailable", async () => {
        stubClipboard(undefined);
        await expect(readSystemClipboard()).resolves.toEqual({ kind: "unavailable" });
    });
});

import { loadCopiedNodes, parseCopiedNodesPayload, saveCopiedNodes } from "./canvas-clipboard";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

// 跨画布/跨标签粘贴（ComfyReel #8）：复制落本地存储，换页后回读校验。
function fakeStorage() {
    const map = new Map<string, string>();
    return {
        map,
        getItem: async (name: string) => map.get(name) ?? null,
        setItem: async (name: string, value: string) => void map.set(name, value),
        removeItem: async (name: string) => void map.delete(name),
    };
}

const copiedNode = (id: string): CanvasNodeData => ({ id, type: "text", title: id, position: { x: 10, y: 20 }, width: 200, height: 120, metadata: { content: "hi" } });
const copiedConnection = { id: "c1", fromNodeId: "a", toNodeId: "b" } as CanvasConnection;

describe("copied nodes storage", () => {
    test("save then load round-trips nodes and connections", async () => {
        const storage = fakeStorage();
        expect(await saveCopiedNodes([copiedNode("a"), copiedNode("b")], [copiedConnection], storage)).toEqual({ ok: true });
        const loaded = await loadCopiedNodes(storage);
        expect(loaded?.nodes.map((node) => node.id)).toEqual(["a", "b"]);
        expect(loaded?.connections).toEqual([copiedConnection]);
    });

    test("corrupt or wrong-shape payloads load as null, never as nodes", async () => {
        const storage = fakeStorage();
        for (const raw of ["not json", "{}", JSON.stringify({ version: 2, nodes: [copiedNode("a")], connections: [] }), JSON.stringify({ version: 1, nodes: [{ id: "a" }], connections: [] }), JSON.stringify({ version: 1, nodes: [], connections: [] })]) {
            storage.map.set("xhcy-canvas:copied_nodes", raw);
            expect(await loadCopiedNodes(storage)).toBeNull();
        }
        expect(parseCopiedNodesPayload(null)).toBeNull();
    });

    test("oversized copy is refused with a visible reason, not silently saved", async () => {
        const storage = fakeStorage();
        const big = { ...copiedNode("a"), metadata: { content: "x".repeat(9 * 1024 * 1024) } };
        const result = await saveCopiedNodes([big], [], storage);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.reason).toBe("too-large");
        expect(storage.map.size).toBe(0);
    });

    test("storage failure resolves to unavailable with the original message", async () => {
        // Bun 雷区：拒绝断言走 track() 观察者，不用 expect().rejects。
        const track = (promise: Promise<unknown>) => {
            const state = { settled: false, rejected: false, value: undefined as unknown };
            void promise.then(
                (value) => {
                    state.settled = true;
                    state.value = value;
                },
                () => {
                    state.settled = true;
                    state.rejected = true;
                },
            );
            return state;
        };
        const storage = {
            getItem: async () => null,
            setItem: async () => {
                throw new Error("quota exceeded");
            },
            removeItem: async () => undefined,
        };
        const state = track(saveCopiedNodes([copiedNode("a")], [], storage));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(state.settled).toBe(true);
        expect(state.rejected).toBe(false);
        expect(state.value).toMatchObject({ ok: false, reason: "unavailable", message: "quota exceeded" });
    });
});
