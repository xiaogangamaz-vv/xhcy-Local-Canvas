// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import i18n from "@/i18n";
import { requestImageQuestion, type AiTextMessage } from "./image";
import { useAgentStore } from "@/stores/use-agent-store";
import { defaultConfig, type AiConfig, type ApiCallFormat } from "@/stores/use-config-store";

// Observe a promise's settlement without expect().rejects (本机 Bun 对 pending promise 的
// .rejects 会阻塞事件循环)；与 media-proxy-fallback.test.ts 的 track() 同一模式。
function track<T>(promise: Promise<T>) {
    const state = { settled: false, rejected: false, error: null as Error | null, value: undefined as T | undefined };
    const done = promise.then(
        (value) => {
            state.settled = true;
            state.value = value;
        },
        (error: Error) => {
            state.settled = true;
            state.rejected = true;
            state.error = error;
        },
    );
    return { state, done };
}

const MESSAGES: AiTextMessage[] = [{ role: "user", content: "优化这段提示词" }];

const textConfig = (apiFormat: ApiCallFormat, patch: Partial<AiConfig> = {}): AiConfig => ({
    ...defaultConfig,
    model: "c1::chat-model-x",
    textModel: "c1::chat-model-x",
    systemPrompt: "",
    channels: [
        {
            id: "c1",
            name: "平台",
            baseUrl: "https://api.example.com",
            apiKey: "sk-test",
            apiFormat,
            models: [{ name: "chat-model-x", capability: "text" }],
        },
    ],
    ...patch,
});

type FetchCall = { url: string; body: Record<string, unknown> };
let fetchCalls: FetchCall[] = [];
let fetchSpy: ReturnType<typeof spyOn> | null = null;

/** 直连走 direct 处置，Agent 代理（/agent/chat/completions）走 agent 处置；两路都记账。 */
function mockFetch(direct: () => Response, agent?: () => Response) {
    fetchCalls = [];
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        fetchCalls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
        if (url.includes("/agent/chat/completions")) {
            if (!agent) throw new Error(`unexpected agent proxy call: ${url}`);
            return agent();
        }
        return direct();
    });
}

function connectAgent() {
    useAgentStore.setState({ url: "http://127.0.0.1:17371", token: "test-token" });
}

const agentEnvelope = (status: number, data: unknown) => () => new Response(JSON.stringify({ ok: true, status, data }), { status: 200, headers: { "content-type": "application/json" } });

afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
    useAgentStore.setState({ url: "", token: "" });
});

describe("requestImageQuestion 文本代理回退", () => {
    test("openai-compat 直连 TypeError（跨域拦截）→ Agent 代理成功回填，onDelta 一次", async () => {
        connectAgent();
        mockFetch(
            () => {
                throw new TypeError("Failed to fetch");
            },
            agentEnvelope(200, { choices: [{ message: { content: "优化后的提示词" } }] }),
        );
        const deltas: string[] = [];
        const answer = await requestImageQuestion(textConfig("openai-compat", { temperature: 0.7 }), MESSAGES, (text) => deltas.push(text));
        expect(answer).toBe("优化后的提示词");
        expect(deltas).toEqual(["优化后的提示词"]);
        expect(fetchCalls).toHaveLength(2);
        expect(fetchCalls[0].url).toContain("/chat/completions");
        expect(fetchCalls[1].url).toContain("/agent/chat/completions");
        expect(fetchCalls[1].body.baseUrl).toBe("https://api.example.com");
        expect(fetchCalls[1].body.apiKey).toBe("sk-test");
        const body = fetchCalls[1].body.body as Record<string, unknown>;
        expect(body.model).toBe("chat-model-x");
        expect(body.messages).toEqual(MESSAGES);
        expect(body.stream).toBe(false);
        expect(body.temperature).toBe(0.7);
    });

    test("openai（Responses）直连 TypeError 同样回退到 chat completions 代理", async () => {
        connectAgent();
        mockFetch(
            () => {
                throw new TypeError("Failed to fetch");
            },
            agentEnvelope(200, { choices: [{ message: { content: "译文" } }] }),
        );
        const answer = await requestImageQuestion(textConfig("openai"), MESSAGES, () => undefined);
        expect(answer).toBe("译文");
        expect(fetchCalls[0].url).toContain("/responses");
        expect(fetchCalls[1].url).toContain("/agent/chat/completions");
    });

    test("代理回空内容走 noContent 口径并经 onDelta 回填一次", async () => {
        connectAgent();
        mockFetch(
            () => {
                throw new TypeError("Failed to fetch");
            },
            agentEnvelope(200, { choices: [{ message: { content: "" } }] }),
        );
        const deltas: string[] = [];
        const answer = await requestImageQuestion(textConfig("openai-compat"), MESSAGES, (text) => deltas.push(text));
        expect(answer).toBe(i18n.t("apiErrors.noContent"));
        expect(deltas).toEqual([i18n.t("apiErrors.noContent")]);
    });

    test("Agent 未连接 → 增强错误含模型名、渠道 host 与 networkUnreachable 原文", async () => {
        mockFetch(() => {
            throw new TypeError("Failed to fetch");
        });
        const tracked = track(requestImageQuestion(textConfig("openai-compat"), MESSAGES, () => undefined));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toContain("chat-model-x");
        expect(tracked.state.error?.message).toContain("api.example.com");
        expect(tracked.state.error?.message).toContain(i18n.t("apiErrors.networkUnreachable"));
        // 未连接时代理不发 fetch，只有直连一次。
        expect(fetchCalls).toHaveLength(1);
    });

    test("直连 HTTP 400 不回退（避免重复计费/掩盖真实错误），透出上游原文", async () => {
        connectAgent();
        mockFetch(
            () => new Response(JSON.stringify({ error: { message: "上游参数错误" } }), { status: 400, headers: { "content-type": "application/json" } }),
            agentEnvelope(200, { choices: [{ message: { content: "不该被调用" } }] }),
        );
        const tracked = track(requestImageQuestion(textConfig("openai-compat"), MESSAGES, () => undefined));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toBe("上游参数错误");
        expect(fetchCalls).toHaveLength(1);
    });

    test("代理回 status>=400 透出上游原文", async () => {
        connectAgent();
        mockFetch(
            () => {
                throw new TypeError("Failed to fetch");
            },
            agentEnvelope(429, { error: { message: "额度不足" } }),
        );
        const tracked = track(requestImageQuestion(textConfig("openai-compat"), MESSAGES, () => undefined));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toBe("额度不足");
        expect(fetchCalls).toHaveLength(2);
    });

    test("gemini 直连网络失败不回退（协议不同），原样抛 networkUnreachable", async () => {
        connectAgent();
        mockFetch(
            () => {
                throw new TypeError("Failed to fetch");
            },
            agentEnvelope(200, { choices: [{ message: { content: "不该被调用" } }] }),
        );
        const tracked = track(requestImageQuestion(textConfig("gemini"), MESSAGES, () => undefined));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toBe(i18n.t("apiErrors.networkUnreachable"));
        expect(fetchCalls).toHaveLength(1);
    });

    test("取消不回退", async () => {
        connectAgent();
        mockFetch(
            () => {
                throw new DOMException("The user aborted a request.", "AbortError");
            },
            agentEnvelope(200, { choices: [{ message: { content: "不该被调用" } }] }),
        );
        const controller = new AbortController();
        controller.abort();
        const tracked = track(requestImageQuestion(textConfig("openai-compat"), MESSAGES, () => undefined, { signal: controller.signal }));
        await tracked.done;
        expect(tracked.state.rejected).toBe(true);
        expect(tracked.state.error?.message).toBe(i18n.t("apiErrors.requestCanceled"));
        expect(fetchCalls).toHaveLength(1);
    });
});
