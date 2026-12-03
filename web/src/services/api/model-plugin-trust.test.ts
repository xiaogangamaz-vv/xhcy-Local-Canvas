// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import axios, { type AxiosResponse } from "axios";

import { getPluginTemplates, runModelPlugin } from "./model-plugin";
import {
    MODEL_SCRIPT_UNTRUSTED_CODE,
    assertModelScriptTrusted,
    getModelScriptTrustState,
    hashModelScript,
    isBuiltinTemplateSource,
    isScriptTrusted,
    parseModelScriptTrust,
    resolveModelScriptScope,
    revokeScript,
    serializeModelScriptTrust,
    trustScript,
    type ModelScriptTrustRecord,
} from "./model-plugin-trust";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";

const config = (patch: Partial<AiConfig> = {}): AiConfig => ({ ...defaultConfig, ...patch });

describe("hashModelScript", () => {
    test("同一源码哈希稳定，首尾空白不影响（编辑器保存与运行时同口径 trim）", async () => {
        const source = "return await generate({ prompt });";
        expect(await hashModelScript(source)).toBe(await hashModelScript(source));
        expect(await hashModelScript(`\n  ${source}\n`)).toBe(await hashModelScript(source));
        expect(await hashModelScript(source)).toMatch(/^[0-9a-f]{64}$/);
    });

    test("改一个字符哈希即不同", async () => {
        expect(await hashModelScript("return 1;")).not.toBe(await hashModelScript("return 2;"));
    });
});

describe("parseModelScriptTrust / serializeModelScriptTrust", () => {
    const records: ModelScriptTrustRecord[] = [{ scopeId: "chan::m1", scriptHash: "abc123", trustedAt: "2026-12-03T00:00:00.000Z" }];

    test("序列化往返保真", () => {
        expect(parseModelScriptTrust(serializeModelScriptTrust(records))).toEqual(records);
    });

    test("信封损坏/版本不符/字段残缺一律按无信任处理（fail-closed），坏记录不连坐好记录", () => {
        expect(parseModelScriptTrust(null)).toEqual([]);
        expect(parseModelScriptTrust("not json")).toEqual([]);
        expect(parseModelScriptTrust(JSON.stringify({ version: 99, records }))).toEqual([]);
        expect(parseModelScriptTrust(JSON.stringify({ version: 1, records: "nope" }))).toEqual([]);
        const mixed = parseModelScriptTrust(JSON.stringify({ version: 1, records: [...records, { scopeId: 1 }, { scopeId: "x" }] }));
        expect(mixed).toEqual(records);
    });
});

describe("resolveModelScriptScope", () => {
    test("编码值原样规范化；请求配置按 baseUrl 定位渠道；定位不到退回模型名", () => {
        expect(resolveModelScriptScope(config(), "my-chan::my-model")).toBe("my-chan::my-model");
        const scoped = config({
            baseUrl: "https://relay.example.com",
            model: "gpt-image-2",
            channels: [
                { id: "a", name: "A", baseUrl: "https://a.example.com", apiKey: "k", apiFormat: "openai", models: [{ name: "gpt-image-2", capability: "image" }] },
                { id: "b", name: "B", baseUrl: "https://relay.example.com", apiKey: "k", apiFormat: "openai", models: [{ name: "gpt-image-2", capability: "image" }] },
            ],
        });
        // 两个渠道同名模型时，请求配置的 baseUrl 指向渠道 b。
        expect(resolveModelScriptScope(scoped)).toBe("b::gpt-image-2");
        expect(resolveModelScriptScope(config({ model: "no-such-model" }))).toBe("no-such-model");
    });
});

describe("trust registry", () => {
    test("登记后已信任；改一字即未信任；scope 之间互不连坐", async () => {
        const source = "return await doThing();";
        expect(await isScriptTrusted("scope-x", source)).toBe(false);
        await trustScript("scope-x", source);
        expect(await isScriptTrusted("scope-x", source)).toBe(true);
        expect(await isScriptTrusted("scope-x", "return await doThing2();")).toBe(false);
        expect(await isScriptTrusted("scope-y", source)).toBe(false);
    });

    test("撤销：带 source 只撤该脚本，不带 source 撤整个 scope", async () => {
        await trustScript("scope-r", "return 1;");
        await trustScript("scope-r", "return 2;");
        await revokeScript("scope-r", "return 1;");
        expect(await isScriptTrusted("scope-r", "return 1;")).toBe(false);
        expect(await isScriptTrusted("scope-r", "return 2;")).toBe(true);
        await revokeScript("scope-r");
        expect(await isScriptTrusted("scope-r", "return 2;")).toBe(false);
    });
});

describe("built-in templates & trust state", () => {
    test("8 个内置模板全部识别为 builtin，任意自写脚本不是", async () => {
        const templates = Object.values(getPluginTemplates()).flat();
        expect(templates).toHaveLength(8);
        for (const template of templates) {
            expect(await isBuiltinTemplateSource(template.script)).toBe(true);
            expect(await getModelScriptTrustState("any-scope", template.script)).toBe("builtin");
        }
        expect(await isBuiltinTemplateSource("return 1;")).toBe(false);
    });

    test("三态流转：未信任 → 登记后已信任", async () => {
        const source = "return await customCall();";
        expect(await getModelScriptTrustState("scope-state", source)).toBe("untrusted");
        await trustScript("scope-state", source);
        expect(await getModelScriptTrustState("scope-state", source)).toBe("trusted");
    });
});

describe("runModelPlugin trust gate", () => {
    let requestSpy: ReturnType<typeof spyOn> | null = null;
    afterEach(() => {
        requestSpy?.mockRestore();
        requestSpy = null;
    });

    test("未信任脚本被拒绝：错误带 MODEL_SCRIPT_UNTRUSTED code 且不发出任何请求", async () => {
        requestSpy = spyOn(axios, "request").mockImplementation(async () => ({ data: {} }) as AxiosResponse);
        const cfg = config({ model: "gate-model-untrusted" });
        let caught: unknown = null;
        try {
            await runModelPlugin({ capability: "text", script: "return 'pwned';", config: cfg });
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error & { code?: string }).code).toBe(MODEL_SCRIPT_UNTRUSTED_CODE);
        expect((caught as Error).message).toContain("未经信任");
        expect(requestSpy.mock.calls.length).toBe(0);
        // assertModelScriptTrusted 直接调用时同样抛该 code。
        await expect(assertModelScriptTrusted("gate-scope", "return 1;")).rejects.toMatchObject({ code: MODEL_SCRIPT_UNTRUSTED_CODE });
    });

    test("登记信任后同一脚本可执行", async () => {
        const cfg = config({ model: "gate-model-trusted" });
        await trustScript(resolveModelScriptScope(cfg), "return 42;");
        await expect(runModelPlugin<number>({ capability: "text", script: "return 42;", config: cfg })).resolves.toBe(42);
    });

    test("内置模板免登记直接放行（mock 上游验证走通执行路径）", async () => {
        requestSpy = spyOn(axios, "request").mockImplementation(async () => ({ data: { output_text: "ok" } }) as AxiosResponse);
        const template = getPluginTemplates().text[0];
        const cfg = config({ model: "gate-model-builtin" });
        await expect(runModelPlugin<string>({ capability: "text", script: template.script, config: cfg, messages: [{ role: "user", content: "hi" }], onDelta: () => {} })).resolves.toBe("ok");
    });
});
