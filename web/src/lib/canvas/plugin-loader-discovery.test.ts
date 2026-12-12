// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { LOCAL_PLUGIN_INDEX_URL, loadLocalPlugins } from "./plugin-loader";
import { emptyPluginTrustRegistry } from "./plugin-trust";
import { usePluginStore } from "@/stores/canvas/use-plugin-store";

// plugin-runtime 在首次取用时会写 window.InfiniteCanvasRuntime；测试环境补一个 window 桩。
(globalThis as Record<string, unknown>).window ??= globalThis;

const SPA_HTML = '<!doctype html><html lang="zh-CN"><head><title>星火画布</title></head><body><div id="root"></div></body></html>';
const VALID_SOURCE = 'export default { id: "probe-local", name: "探针", version: "1.0.0", nodes: [] };';

type Stub = { status: number; body: string };
const realFetch = globalThis.fetch;

// 按 URL 前缀路由的 fetch 桩（条目请求带 ?t= 缓存戳，前缀匹配即可）。
function stubFetch(routes: Record<string, Stub>) {
    globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        const hit = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
        if (!hit) throw new TypeError(`fetch failed: ${url}`);
        const { status, body } = hit[1];
        return { ok: status >= 200 && status < 300, status, text: async () => body };
    }) as typeof fetch;
}

function resetStore() {
    usePluginStore.setState({ plugins: [], pending: [], trust: emptyPluginTrustRegistry(), loadIssues: {} });
}

describe("loadLocalPlugins 发现失败显形（PT-004d）", () => {
    beforeEach(resetStore);
    afterEach(() => {
        globalThis.fetch = realFetch;
    });

    test("index.json 404：进发现失败（带 HTTP 状态与原文），不产生待信任插件", async () => {
        stubFetch({ [LOCAL_PLUGIN_INDEX_URL]: { status: 404, body: "404 Not Found: /plugins/index.json" } });
        await loadLocalPlugins();
        const state = usePluginStore.getState();
        expect(state.loadIssues[LOCAL_PLUGIN_INDEX_URL]).toContain("404");
        expect(state.loadIssues[LOCAL_PLUGIN_INDEX_URL]).toContain("404 Not Found");
        expect(state.pending).toEqual([]);
    });

    test("index.json 坏 JSON：进发现失败（带解析错误原文），不产生待信任插件", async () => {
        stubFetch({ [LOCAL_PLUGIN_INDEX_URL]: { status: 200, body: '["/plugins/a.js",' } });
        await loadLocalPlugins();
        const state = usePluginStore.getState();
        expect(state.loadIssues[LOCAL_PLUGIN_INDEX_URL]?.length).toBeGreaterThan(0);
        expect(state.pending).toEqual([]);
    });

    test("index.json 被 SPA fallback 掩成 200 HTML：进发现失败，不产生待信任插件", async () => {
        stubFetch({ [LOCAL_PLUGIN_INDEX_URL]: { status: 200, body: SPA_HTML } });
        await loadLocalPlugins();
        const state = usePluginStore.getState();
        expect(state.loadIssues[LOCAL_PLUGIN_INDEX_URL]?.length).toBeGreaterThan(0);
        expect(state.pending).toEqual([]);
    });

    test("index.json 格式非预期（非字符串数组）：进发现失败并带原文摘录", async () => {
        stubFetch({ [LOCAL_PLUGIN_INDEX_URL]: { status: 200, body: '{"plugins":["/plugins/a.js"]}' } });
        await loadLocalPlugins();
        const state = usePluginStore.getState();
        expect(state.loadIssues[LOCAL_PLUGIN_INDEX_URL]).toContain('{"plugins"');
        expect(state.pending).toEqual([]);
    });

    test("index 列死链、条目被 SPA fallback 掩成 200 HTML：条目进发现失败，HTML 不当待信任插件", async () => {
        stubFetch({
            [LOCAL_PLUGIN_INDEX_URL]: { status: 200, body: '["/plugins/gone.js"]' },
            "/plugins/gone.js": { status: 200, body: SPA_HTML },
        });
        await loadLocalPlugins();
        const state = usePluginStore.getState();
        expect(state.loadIssues["/plugins/gone.js"]).toContain("<!doctype html>");
        expect(state.loadIssues[LOCAL_PLUGIN_INDEX_URL]).toBeUndefined();
        expect(state.pending).toEqual([]);
    });

    test("index.json 为空数组 []（没放本地插件的正常态）：无发现失败、不常驻红错", async () => {
        stubFetch({ [LOCAL_PLUGIN_INDEX_URL]: { status: 200, body: "[]" } });
        await loadLocalPlugins();
        const state = usePluginStore.getState();
        expect(state.loadIssues).toEqual({});
        expect(state.pending).toEqual([]);
    });

    test("有效 index + 有效插件 JS：暂存待信任、无发现失败；索引恢复后陈旧失败被清除", async () => {
        stubFetch({ [LOCAL_PLUGIN_INDEX_URL]: { status: 404, body: "gone" } });
        await loadLocalPlugins();
        expect(usePluginStore.getState().loadIssues[LOCAL_PLUGIN_INDEX_URL]).toContain("404");

        stubFetch({
            [LOCAL_PLUGIN_INDEX_URL]: { status: 200, body: '["/plugins/probe.js"]' },
            "/plugins/probe.js": { status: 200, body: VALID_SOURCE },
        });
        await loadLocalPlugins();
        const state = usePluginStore.getState();
        expect(state.loadIssues).toEqual({});
        expect(state.pending.map((item) => item.url)).toEqual(["/plugins/probe.js"]);
        expect(state.pending[0].local).toBe(true);
    });
});
