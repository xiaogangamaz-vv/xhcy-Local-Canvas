// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { classifyChannelProbeError, normalizeChannelBaseUrl, probeChannelConnection, validateChannelDraft } from "./channel-probe";
import type { ModelChannel } from "@/stores/use-config-store";

const channel = (patch: Partial<ModelChannel> = {}): ModelChannel => ({ id: "c1", name: "test", baseUrl: "https://api.example.com", apiKey: "sk-test", apiFormat: "openai", models: [], ...patch });

describe("validateChannelDraft", () => {
    test("empty baseUrl is required, malformed or non-http(s) is invalid", () => {
        expect(validateChannelDraft({ baseUrl: "  ", apiKey: "k" })).toEqual({ baseUrl: "required" });
        expect(validateChannelDraft({ baseUrl: "api.example.com", apiKey: "k" })).toEqual({ baseUrl: "invalid" });
        expect(validateChannelDraft({ baseUrl: "ftp://api.example.com", apiKey: "k" })).toEqual({ baseUrl: "invalid" });
        expect(validateChannelDraft({ baseUrl: "https://", apiKey: "k" })).toEqual({ baseUrl: "invalid" });
    });

    test("empty apiKey is required; a well-formed draft has no errors", () => {
        expect(validateChannelDraft({ baseUrl: "https://api.example.com/v1", apiKey: " " })).toEqual({ apiKey: "required" });
        expect(validateChannelDraft({ baseUrl: "http://localhost:8080/", apiKey: "sk-x" })).toEqual({});
    });
});

describe("normalizeChannelBaseUrl", () => {
    test("trims whitespace and trailing slashes like the store import path", () => {
        expect(normalizeChannelBaseUrl("  https://api.example.com/v1/  ")).toBe("https://api.example.com/v1");
        expect(normalizeChannelBaseUrl("https://api.example.com")).toBe("https://api.example.com");
    });

    test("unparseable values come back trimmed but untouched", () => {
        expect(normalizeChannelBaseUrl(" not a url ")).toBe("not a url");
    });
});

describe("classifyChannelProbeError", () => {
    test("auth failures win over other buckets", () => {
        expect(classifyChannelProbeError("Request failed with status code 401")).toBe("auth");
        expect(classifyChannelProbeError("鉴权失败，请检查 API Key、套餐权限或模型权限")).toBe("auth");
        expect(classifyChannelProbeError("Invalid API key provided")).toBe("auth");
    });

    test("status-bearing messages are http, bare failures are network", () => {
        expect(classifyChannelProbeError("请求失败（HTTP 500），请检查 Base URL 和 API Key 是否正确")).toBe("http");
        expect(classifyChannelProbeError("接口地址不存在（404），请检查 Base URL 和模型选择")).toBe("http");
        expect(classifyChannelProbeError("Network Error")).toBe("network");
        expect(classifyChannelProbeError("请求失败")).toBe("network");
        expect(classifyChannelProbeError("Failed to fetch")).toBe("network");
    });

    test("timeout wording and unknown messages", () => {
        expect(classifyChannelProbeError("生图请求超时，接口长时间没有返回")).toBe("timeout");
        expect(classifyChannelProbeError("timeout of 0ms exceeded")).toBe("timeout");
        expect(classifyChannelProbeError("something unexpected happened")).toBe("unknown");
    });
});

describe("probeChannelConnection", () => {
    test("direct success reports via direct", async () => {
        const result = await probeChannelConnection(channel(), { fetchDirect: async () => ["a", "b"], fetchViaAgent: async () => null });
        expect(result).toEqual({ ok: true, models: ["a", "b"], via: "direct" });
    });

    test("direct failure falls back to the agent proxy", async () => {
        const result = await probeChannelConnection(channel(), {
            fetchDirect: async () => {
                throw new Error("Failed to fetch");
            },
            fetchViaAgent: async () => ["m1"],
        });
        expect(result).toEqual({ ok: true, models: ["m1"], via: "agent" });
    });

    test("when both paths fail the direct error is reported verbatim", async () => {
        const result = await probeChannelConnection(channel(), {
            fetchDirect: async () => {
                throw new Error("Request failed with status code 401");
            },
            fetchViaAgent: async () => {
                throw new Error("agent exploded");
            },
        });
        expect(result).toEqual({ ok: false, kind: "auth", message: "Request failed with status code 401" });
    });

    test("no agent available also reports the direct error", async () => {
        const result = await probeChannelConnection(channel(), {
            fetchDirect: async () => {
                throw new Error("Network Error");
            },
            fetchViaAgent: async () => null,
        });
        expect(result).toEqual({ ok: false, kind: "network", message: "Network Error" });
    });

    test("PT-008: an echoed draft key is scrubbed from the reported message, note kept", async () => {
        const draftKey = "sk-draft-FAKEKEY1234567890";
        const result = await probeChannelConnection(channel({ apiKey: draftKey }), {
            fetchDirect: async () => {
                throw new Error(`invalid api key provided: ${draftKey}`);
            },
            fetchViaAgent: async () => null,
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.kind).toBe("auth");
            expect(result.message).not.toContain(draftKey);
            expect(result.message).toContain("invalid api key provided: ***");
            expect(result.message).toContain("（已脱敏 1 处疑似密钥）");
        }
    });

    test("a probe that never settles resolves as timeout", async () => {
        const result = await probeChannelConnection(channel(), {
            fetchDirect: () => new Promise<string[]>(() => {}),
            fetchViaAgent: async () => null,
            timeoutMs: 10,
            timeoutMessage: "连接超时（15 秒）",
        });
        expect(result).toEqual({ ok: false, kind: "timeout", message: "连接超时（15 秒）" });
    });
});
