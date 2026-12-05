// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";

import type { RunPluginArgs } from "./model-plugin";
import { createPluginUrlResolver, runScriptInQuickJS, type SandboxFormDataData, type SandboxRpcCall } from "./model-plugin-sandbox";
import type { SandboxClientDeps } from "./model-plugin-sandbox-client";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";

/**
 * 与 model-plugin.test.ts 同一测试替身：生产 runModelPlugin 走真实 Worker 客户端，
 * 本文件把客户端模块 mock 成直接调用 QuickJS 核心的等价实现（桥形一致），
 * mock 必须在 ./model-plugin 被导入前注册（下方动态导入），只存在于本文件。
 */
mock.module("./model-plugin-sandbox-client", () => ({ runModelPluginInSandbox: runModelPluginInSandboxForTest }));

const { requestAudioGeneration } = await import("./audio");
const { resolveModelScriptScope, trustScript } = await import("./model-plugin-trust");

function isFormDataData(value: unknown): value is SandboxFormDataData {
    return typeof value === "object" && value !== null && (value as SandboxFormDataData).__xhcyFormData === true;
}

function rehydrate(value: unknown): unknown {
    if (isFormDataData(value)) {
        const form = new FormData();
        for (const [name, entry] of value.entries) {
            const resolved = rehydrate(entry);
            if (typeof resolved === "string") form.append(name, resolved);
            else if (resolved instanceof Blob) form.append(name, resolved, resolved instanceof File ? resolved.name : "blob");
            else if (resolved !== undefined && resolved !== null) form.append(name, String(resolved));
        }
        return form;
    }
    if (Array.isArray(value)) return value.map((item) => rehydrate(item));
    if (typeof value === "object" && value !== null && !(value instanceof Blob)) {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) out[key] = rehydrate(entry);
        return out;
    }
    return value;
}

async function runModelPluginInSandboxForTest<T = unknown>(args: RunPluginArgs, deps: SandboxClientDeps): Promise<T> {
    if (args.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const { config } = args;
    const result = await runScriptInQuickJS(
        {
            script: args.script,
            prompt: args.prompt,
            images: args.images,
            videos: args.videos,
            audios: args.audios,
            messages: args.messages,
            params: args.params,
            model: config.model,
            baseUrl: config.baseUrl,
            apiKey: "",
            systemPrompt: config.systemPrompt,
            reasoningEffort: config.reasoningEffort,
        },
        {
            resolveUrl: createPluginUrlResolver(config.baseUrl, deps.localProxyBase),
            onDelta: args.onDelta,
            isAborted: () => args.signal?.aborted ?? false,
            rpc: async (call: SandboxRpcCall) => {
                if (call.kind === "http") {
                    return call.method === "post" ? deps.http.post(call.path, rehydrate(call.body), call.options) : deps.http.get(call.path, call.options);
                }
                return deps.request(rehydrate(call.config) as Record<string, unknown> & { url: string });
            },
        },
    );
    return result as T;
}

// 脚本把观察到的 speed 类型与值原样返回；宿主会把字符串结果当作 base64 音频源拼成
// data: URL 再 fetch —— 测试拦截 fetch，从 URL 里读回观察结果。
const SPEED_PROBE_SCRIPT = 'return typeof params.speed + ":" + String(params.speed);';

const scriptAudioConfig = (patch: Partial<AiConfig> = {}): AiConfig => ({
    ...defaultConfig,
    model: "tts-script-model",
    audioModel: "tts-script-model",
    systemPrompt: "",
    audioSpeed: "1.25",
    channels: [
        {
            id: "relay",
            name: "中转",
            baseUrl: "https://ai.xhcyai.org/v1",
            apiKey: "sk-test",
            apiFormat: "openai",
            models: [{ name: "tts-script-model", capability: "audio", script: SPEED_PROBE_SCRIPT }],
        },
    ],
    ...patch,
});

let fetchSpy: ReturnType<typeof spyOn> | null = null;
let fetchedUrls: string[] = [];

afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
});

describe("audio script params (D9 speed type alignment)", () => {
    test("the script receives speed as a number, matching the direct path", async () => {
        const config = scriptAudioConfig();
        await trustScript(resolveModelScriptScope(config), SPEED_PROBE_SCRIPT);
        fetchedUrls = [];
        fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
            fetchedUrls.push(String(input));
            return new Response(new Blob(["fake-audio"], { type: "audio/mpeg" }), { status: 200, headers: { "content-type": "audio/mpeg" } });
        });
        const blob = await requestAudioGeneration(config, "你好");
        expect(blob.size).toBe(10);
        expect(fetchedUrls).toHaveLength(1);
        expect(fetchedUrls[0]).toContain("number:1.25");
    });
});
