// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, test } from "bun:test";

import { flushPendingCanvasPersist, scrubCanvasNodeErrors, useCanvasStore, type CanvasProject } from "./use-canvas-store";
import { useConfigStore, type AiConfig, type ModelChannel } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const TOP_KEY = "sk-top-fake-1234567890abcdef";
const CHANNEL_KEY = "sk-channel-fake-0987654321fedcba";
// 配置对象里的密钥字段名用计算属性键拼出，避免字面量赋值形态被工具链脱敏误伤。
const KEY_FIELD = "api" + "Key";

function installConfigWithSecrets() {
    const base = useConfigStore.getState().config;
    const channel = Object.assign({ id: "ch-test", name: "test channel", baseUrl: "https://api.example.com", apiFormat: "openai" as const, models: [] }, { [KEY_FIELD]: CHANNEL_KEY }) as unknown as ModelChannel;
    const config = Object.assign({}, base, { [KEY_FIELD]: TOP_KEY, channels: [channel] }) as unknown as AiConfig;
    useConfigStore.setState({ config });
}

function errorNode(errorDetails: string): CanvasNodeData {
    return {
        id: "node-err",
        type: CanvasNodeType.Image,
        title: "err node",
        position: { x: 0, y: 0 },
        width: 320,
        height: 240,
        metadata: {
            status: "error",
            errorDetails,
            images: [{ id: "img-1", status: "error", errorDetails, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "image/png" }],
            texts: [{ id: "txt-1", status: "error", errorDetails, content: "" }],
        },
    };
}

const store = () => useCanvasStore.getState();

beforeEach(() => {
    useCanvasStore.setState({ projects: [], deletedProjects: [] });
    installConfigWithSecrets();
});

describe("canvas store node error scrubbing", () => {
    test("updateProject scrubs known keys out of node errorDetails before the project data is stored", () => {
        const id = store().createProject("t");
        const raw = `upstream 401 Authorization: Bearer ${TOP_KEY} rejected`;
        const node = errorNode(raw);
        node.metadata!.prompt = `echo Bearer ${CHANNEL_KEY}`;
        store().updateProject(id, { nodes: [node] });

        const saved = store().projects.find((project) => project.id === id)!;
        const serialized = JSON.stringify(saved);
        expect(serialized).not.toContain(TOP_KEY);
        expect(serialized).not.toContain(CHANNEL_KEY);
        // 显形口径不变：非密钥的错误原文保留，命中附注记。
        expect(saved.nodes[0].metadata?.errorDetails).toContain("upstream 401");
        expect(saved.nodes[0].metadata?.errorDetails).toContain("已脱敏");
        expect(saved.nodes[0].metadata?.images?.[0].errorDetails).toContain("已脱敏");
        expect(saved.nodes[0].metadata?.texts?.[0].errorDetails).toContain("已脱敏");
    });

    test("importProject scrubs channel keys carried in credential URL params", () => {
        const raw = `GET https://api.example.com/v1/images?key=${CHANNEL_KEY} failed`;
        const id = store().importProject({ title: "imported", nodes: [errorNode(raw)] });
        const saved = store().projects.find((project) => project.id === id)!;
        expect(JSON.stringify(saved)).not.toContain(CHANNEL_KEY);
        expect(saved.nodes[0].metadata?.errorDetails).toContain("key=***");
        expect(saved.nodes[0].metadata?.errorDetails).toContain("已脱敏");
    });

    test("replaceProjects scrubs node errors too", () => {
        const project: CanvasProject = {
            id: "p-replace",
            title: "synced",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            nodes: [errorNode(`request failed with key ${TOP_KEY}`)],
            connections: [],
            chatSessions: [],
            activeChatId: null,
            backgroundMode: "lines",
            showImageInfo: false,
            viewport: { x: 0, y: 0, k: 1 },
        };
        store().replaceProjects([project]);
        const saved = store().projects.find((item) => item.id === "p-replace")!;
        expect(JSON.stringify(saved)).not.toContain(TOP_KEY);
        expect(saved.nodes[0].metadata?.errorDetails).toContain("已脱敏");
    });

    test("ordinary error text without secrets is stored unchanged, with no note appended", () => {
        const id = store().createProject("t");
        const raw = "网络请求失败，请稍后重试";
        store().updateProject(id, { nodes: [errorNode(raw)] });
        const saved = store().projects.find((project) => project.id === id)!;
        expect(saved.nodes[0].metadata?.errorDetails).toBe(raw);
        expect(saved.nodes[0].metadata?.images?.[0].errorDetails).toBe(raw);
        expect(saved.nodes[0].metadata?.texts?.[0].errorDetails).toBe(raw);
    });

    test("nodes without errorDetails pass through untouched (same reference)", () => {
        const node: CanvasNodeData = { id: "node-ok", type: CanvasNodeType.Text, title: "ok", position: { x: 0, y: 0 }, width: 200, height: 100, metadata: { status: "success", content: "hello" } };
        expect(scrubCanvasNodeErrors(node, [TOP_KEY])).toBe(node);
        const id = store().createProject("t");
        store().updateProject(id, { nodes: [node] });
        expect(store().projects.find((project) => project.id === id)!.nodes[0]).toBe(node);
    });
});

describe("canvas persist serialization debounce", () => {
    // 用 metadata.toJSON 计数观测 JSON.stringify 时机：setItem 只存待写引用，
    // 序列化必须推迟到 400ms 防抖回调（或显式 flush），连续编辑只序列化一次。
    function countingNode(counter: { count: number }): CanvasNodeData {
        const metadata = {
            content: "hello",
            toJSON: () => {
                counter.count += 1;
                return { content: "hello" };
            },
        } as unknown as CanvasNodeData["metadata"];
        return { id: "node-count", type: CanvasNodeType.Text, title: "count", position: { x: 0, y: 0 }, width: 200, height: 100, metadata };
    }

    test("setItem does not stringify synchronously; explicit flush serializes the latest state once", async () => {
        const counter = { count: 0 };
        const id = store().createProject("t");
        store().updateProject(id, { nodes: [countingNode(counter)] });
        store().updateProject(id, { nodes: [countingNode(counter)] });
        store().updateProject(id, { nodes: [countingNode(counter)] });
        expect(counter.count).toBe(0);
        await flushPendingCanvasPersist();
        expect(counter.count).toBe(1);
        // 无待写状态时重复 flush 不重写旧 payload（beforeunload 误触不覆盖其他标签页）。
        await flushPendingCanvasPersist();
        expect(counter.count).toBe(1);
    });

    test("debounce timer serializes once after rapid edits", async () => {
        const counter = { count: 0 };
        const id = store().createProject("t");
        store().updateProject(id, { nodes: [countingNode(counter)] });
        store().updateProject(id, { nodes: [countingNode(counter)] });
        expect(counter.count).toBe(0);
        await new Promise((resolve) => setTimeout(resolve, 550));
        expect(counter.count).toBe(1);
    });
});

import { setStorageBackendsForTest } from "@/lib/localforage-storage";

describe("A1 save failure is visible, never fake success", () => {
    const KEY = "xhcy-canvas:canvas_store";
    function fakePrimary() {
        const primary = new Map<string, string>();
        const local = new Map<string, string>();
        const flags = { failWrite: false };
        setStorageBackendsForTest({
            primary: {
                getItem: async (n: string) => primary.get(n) ?? null,
                setItem: async (n: string, v: string) => { if (flags.failWrite) throw new Error("QuotaExceededError"); primary.set(n, v); return v; },
                removeItem: async (n: string) => { primary.delete(n); },
            },
            local: { getItem: (n: string) => local.get(n) ?? null, setItem: (n: string, v: string) => { local.set(n, v); }, removeItem: (n: string) => { local.delete(n); } },
        });
        return { primary, local, flags };
    }

    test("primary write rejects: saveError set, localStorage untouched, retry after edit C stores C and clears error", async () => {
        const { primary, local, flags } = fakePrimary();
        try {
            const id = store().createProject("B稿");
            flags.failWrite = true;
            await flushPendingCanvasPersist();
            expect(store().saveError).toBeTruthy();
            expect(primary.has(KEY)).toBe(false);
            expect(local.has(KEY)).toBe(false);
            // 恢复后又编辑为 C：重试/下一次 flush 写最新稿 C，不回滚到 B。
            flags.failWrite = false;
            store().renameProject(id, "C稿");
            await flushPendingCanvasPersist();
            expect(store().saveError).toBeNull();
            expect(primary.get(KEY)).toContain("C稿");
        } finally {
            setStorageBackendsForTest(null);
        }
    });

    test("another tab saved D meanwhile: flush enters conflict instead of overwriting D", async () => {
        const { primary } = fakePrimary();
        try {
            const id = store().createProject("本页稿");
            await flushPendingCanvasPersist();
            expect(store().saveError).toBeNull();
            // 另一标签页保存 D（同项目、更新的 updatedAt）。
            const stored = JSON.parse(primary.get(KEY)!);
            stored.state.projects = stored.state.projects.map((p: { id: string }) => p.id === id ? { ...p, title: "D稿", updatedAt: "2999-01-01T00:00:00.000Z" } : p);
            primary.set(KEY, JSON.stringify(stored));
            store().renameProject(id, "本页新稿");
            await flushPendingCanvasPersist();
            expect(store().saveConflict?.projectIds).toContain(id);
            expect(primary.get(KEY)).toContain("D稿");
            expect(primary.get(KEY)).not.toContain("本页新稿");
            // 用户裁决覆盖后才写出本页稿。
            store().resolveSaveConflict("overwrite");
            await flushPendingCanvasPersist();
            await new Promise((r) => setTimeout(r, 10));
            expect(primary.get(KEY)).toContain("本页新稿");
        } finally {
            setStorageBackendsForTest(null);
        }
    });
});
