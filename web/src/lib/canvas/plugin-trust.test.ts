// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { beforeEach, describe, expect, test } from "bun:test";

import { derivePluginCapabilities, HOST_GRANTED_CAPABILITIES } from "./plugin-admission";
import { isRegisteredNodeType, unregisterPluginNodes } from "./node-registry";
import { stagePlugin, trustPlugin, revokePluginTrust } from "./plugin-loader";
import { emptyPluginTrustRegistry, evaluateIfTrusted, grantPluginTrust, hashPluginSource, pendingTrustState, pluginTrustState, revokePluginTrust as revokeTrustEntry } from "./plugin-trust";
import { usePluginStore } from "@/stores/canvas/use-plugin-store";
import type { CanvasPlugin } from "@/types/canvas-plugin";

// plugin-runtime 在首次取用时会写 window.InfiniteCanvasRuntime；测试环境补一个 window 桩。
(globalThis as Record<string, unknown>).window ??= globalThis;

const g = globalThis as unknown as Record<string, number | undefined>;
const URL_A = "https://example.test/probe.js";

const probeSource = (id = "probe-plugin") => `
globalThis.__evalCount = (globalThis.__evalCount || 0) + 1;
export default {
    id: "${id}",
    name: "探针插件",
    version: "1.0.0",
    permissions: ["canvas-read"],
    nodes: [{ type: "${id}:card", title: "卡片", icon: null, defaultSize: { width: 200, height: 120 } }],
    setup: () => { globalThis.__setupCount = (globalThis.__setupCount || 0) + 1; },
};`;

const rejectedSource = `
globalThis.__evalCount = (globalThis.__evalCount || 0) + 1;
export default {
    id: "bad-plugin",
    name: "坏插件",
    version: "1.0.0",
    nodes: [],
    setup: () => { globalThis.__setupCount = (globalThis.__setupCount || 0) + 1; },
};`;

function resetStore() {
    usePluginStore.setState({ plugins: [], pending: [], trust: emptyPluginTrustRegistry(), loadIssues: {} });
    unregisterPluginNodes("probe-plugin");
    g.__evalCount = 0;
    g.__setupCount = 0;
}

describe("plugin-trust 状态机", () => {
    test("源码哈希稳定且随内容变化", () => {
        expect(hashPluginSource("abc")).toBe(hashPluginSource("abc"));
        expect(hashPluginSource("abc")).not.toBe(hashPluginSource("abd"));
        expect(hashPluginSource("abc")).not.toBe(hashPluginSource("abcd"));
    });

    test("grant 后 trusted，哈希不一致回 untrusted，revoke 回 untrusted", () => {
        const hash = hashPluginSource("src-v1");
        let registry = emptyPluginTrustRegistry();
        expect(pluginTrustState("p", hash, registry)).toBe("untrusted");
        registry = grantPluginTrust(registry, "p", hash, "2026-01-01T00:00:00.000Z");
        expect(pluginTrustState("p", hash, registry)).toBe("trusted");
        // 源码变化：同一信任条目对新哈希无效。
        expect(pluginTrustState("p", hashPluginSource("src-v2"), registry)).toBe("untrusted");
        registry = revokeTrustEntry(registry, "p");
        expect(pluginTrustState("p", hash, registry)).toBe("untrusted");
    });

    test("准入拒绝优先于信任条目", () => {
        const hash = hashPluginSource("src");
        const registry = grantPluginTrust(emptyPluginTrustRegistry(), "p", hash, "2026-01-01T00:00:00.000Z");
        expect(pluginTrustState("p", hash, registry, ["nodes 缺失"])).toBe("rejected");
        expect(pendingTrustState(["nodes 缺失"])).toBe("rejected");
        expect(pendingTrustState()).toBe("untrusted");
        expect(pluginTrustState("p", undefined, registry)).toBe("untrusted");
    });

    test("evaluateIfTrusted：非 trusted 态求值计数为 0，trusted 才执行", async () => {
        let calls = 0;
        const evaluate = async () => {
            calls += 1;
            return "ran";
        };
        expect(await evaluateIfTrusted("untrusted", evaluate)).toBeNull();
        expect(await evaluateIfTrusted("rejected", evaluate)).toBeNull();
        expect(calls).toBe(0);
        expect(await evaluateIfTrusted("trusted", evaluate)).toBe("ran");
        expect(calls).toBe(1);
    });

    test("HOST_GRANTED_CAPABILITIES 与 derivePluginCapabilities 的恒在部分对账一致", () => {
        const bare = { id: "x", name: "x", version: "1", nodes: [{ type: "x:a", title: "a", icon: null, defaultSize: { width: 1, height: 1 } }] } as unknown as CanvasPlugin;
        expect(derivePluginCapabilities(bare)).toEqual(HOST_GRANTED_CAPABILITIES);
    });
});

describe("plugin-loader 信任门（登记不求值 / 信任才激活）", () => {
    beforeEach(resetStore);

    test("登记阶段：探针模块求值 0 次、setup 0 次、节点未注册、落 pending 未信任", () => {
        const result = stagePlugin(URL_A, probeSource());
        expect(result.kind).toBe("pending");
        expect(g.__evalCount).toBe(0);
        expect(g.__setupCount).toBe(0);
        expect(isRegisteredNodeType("probe-plugin:card")).toBe(false);
        const state = usePluginStore.getState();
        expect(state.pending).toHaveLength(1);
        expect(state.pending[0].sourceHash).toBe(hashPluginSource(probeSource()));
        expect(pendingTrustState(state.pending[0].admissionErrors)).toBe("untrusted");
    });

    test("信任后：求值一次、setup 跑一次、节点注册、记录转 trusted 且启用、pending 移除", async () => {
        stagePlugin(URL_A, probeSource());
        const result = await trustPlugin({ pendingUrl: URL_A });
        expect(result.ok).toBe(true);
        expect(g.__evalCount).toBe(1);
        expect(g.__setupCount).toBe(1);
        expect(isRegisteredNodeType("probe-plugin:card")).toBe(true);
        const state = usePluginStore.getState();
        expect(state.pending).toHaveLength(0);
        const record = state.plugins.find((item) => item.id === "probe-plugin");
        expect(record?.enabled).toBe(true);
        expect(record ? pluginTrustState(record.id, record.sourceHash, state.trust, record.admissionErrors) : "missing").toBe("trusted");
    });

    test("源码变化：已信任记录被注销、回未信任、停用、旧准入字段清除", async () => {
        stagePlugin(URL_A, probeSource());
        await trustPlugin({ pendingUrl: URL_A });
        expect(isRegisteredNodeType("probe-plugin:card")).toBe(true);
        const changed = probeSource().replace("探针插件", "探针插件改版");
        stagePlugin(URL_A, changed);
        expect(isRegisteredNodeType("probe-plugin:card")).toBe(false);
        const state = usePluginStore.getState();
        const record = state.plugins.find((item) => item.id === "probe-plugin");
        expect(record?.enabled).toBe(false);
        expect(record?.capabilities).toBeUndefined();
        expect(record ? pluginTrustState(record.id, record.sourceHash, state.trust, record.admissionErrors) : "missing").toBe("untrusted");
        // 新源码在重新信任前不被求值：计数只含信任时那一次。
        expect(g.__evalCount).toBe(1);
    });

    test("撤销信任：节点注销、停用、回未信任", async () => {
        stagePlugin(URL_A, probeSource());
        await trustPlugin({ pendingUrl: URL_A });
        revokePluginTrust("probe-plugin");
        expect(isRegisteredNodeType("probe-plugin:card")).toBe(false);
        const state = usePluginStore.getState();
        const record = state.plugins.find((item) => item.id === "probe-plugin");
        expect(record?.enabled).toBe(false);
        expect(record ? pluginTrustState(record.id, record.sourceHash, state.trust, record.admissionErrors) : "missing").toBe("untrusted");
    });

    test("准入硬拒绝不进信任流程：不激活、setup 不跑、落已拒绝态", async () => {
        stagePlugin(URL_A, rejectedSource);
        const result = await trustPlugin({ pendingUrl: URL_A });
        expect(result.ok).toBe(false);
        expect(result.errors?.length).toBeGreaterThan(0);
        expect(g.__setupCount).toBe(0);
        const state = usePluginStore.getState();
        expect(state.plugins.find((item) => item.id === "bad-plugin")).toBeUndefined();
        const pending = state.pending.find((item) => item.url === URL_A);
        expect(pending?.admissionErrors?.length).toBeGreaterThan(0);
        expect(pendingTrustState(pending?.admissionErrors)).toBe("rejected");
    });
});
