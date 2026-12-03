// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { collectKnownSecrets, sanitizeSecretsInData, scrubErrorText, scrubSecrets, secretScrubNote } from "./secret-scrub";
import { defaultConfig, useConfigStore } from "@/stores/use-config-store";
import { useGenerationTaskStore } from "@/stores/use-generation-task-store";

const FAKE_KEY = "sk-test-FAKEKEY1234567890abcdef";
const OTHER_KEY = "channel-key-0987654321fedcba";

describe("collectKnownSecrets", () => {
    test("collects top-level and channel keys, dedupes, drops empty and short values", () => {
        const secrets = collectKnownSecrets({
            apiKey: FAKE_KEY,
            channels: [{ apiKey: OTHER_KEY }, { apiKey: FAKE_KEY }, { apiKey: "" }, { apiKey: "short" }, {}],
        });
        expect(secrets).toEqual([FAKE_KEY, OTHER_KEY].sort((a, b) => b.length - a.length));
        expect(collectKnownSecrets(null)).toEqual([]);
        expect(collectKnownSecrets(undefined)).toEqual([]);
        expect(collectKnownSecrets({})).toEqual([]);
    });
});

describe("scrubSecrets", () => {
    test("replaces a known secret value wherever it appears in error text", () => {
        const { text, scrubbedCount } = scrubSecrets(`401 from upstream: invalid api key ${FAKE_KEY} provided`, [FAKE_KEY]);
        expect(text).not.toContain(FAKE_KEY);
        expect(text).toContain("***");
        expect(scrubbedCount).toBe(1);
    });

    test("replaces the URL-encoded form of a known secret", () => {
        const secret = "ab cd+ef/gh12345";
        const encoded = encodeURIComponent(secret);
        const { text, scrubbedCount } = scrubSecrets(`redirected to https://x.test/cb?state=${encoded}`, [secret]);
        expect(text).not.toContain(encoded);
        expect(scrubbedCount).toBe(1);
    });

    test("Bearer pattern keeps the word Bearer and replaces only the token", () => {
        const upper = scrubSecrets("Authorization: Bearer abc.def-123 failed", []);
        expect(upper.text).toBe("Authorization: Bearer *** failed");
        expect(upper.scrubbedCount).toBe(1);
        const lower = scrubSecrets("sent bearer xyz98765 to upstream", []);
        expect(lower.text).toBe("sent bearer *** to upstream");
    });

    test("credential query params are replaced, other params survive", () => {
        const { text, scrubbedCount } = scrubSecrets("GET https://x.test/v1?key=zzz99999&model=m-1&access_token=tok12345 end", []);
        expect(text).toBe("GET https://x.test/v1?key=***&model=m-1&access_token=*** end");
        expect(scrubbedCount).toBe(2);
    });

    test("zero false positives on ordinary prose mentioning token/key", () => {
        const prose = "The token limit is 4096 tokens and a key feature is speed; set token=abc123 in prose, monkey business, dangling Bearer";
        const { text, scrubbedCount } = scrubSecrets(prose, [FAKE_KEY]);
        expect(text).toBe(prose);
        expect(scrubbedCount).toBe(0);
    });

    test("signed media URL signature params are deliberately left alone (not a credential param name here)", () => {
        const url = "https://cdn.test/v.mp4?sig=abc12345&x=1";
        const { text, scrubbedCount } = scrubSecrets(url, []);
        expect(text).toBe(url);
        expect(scrubbedCount).toBe(0);
    });

    test("scrubbing is idempotent: already-scrubbed text counts nothing more", () => {
        const once = scrubSecrets(`Bearer abc12345 and ${FAKE_KEY}`, [FAKE_KEY]);
        const twice = scrubSecrets(once.text, [FAKE_KEY]);
        expect(twice.text).toBe(once.text);
        expect(twice.scrubbedCount).toBe(0);
    });
});

describe("scrubErrorText", () => {
    test("appends the scrub note with the hit count when something was replaced", () => {
        const result = scrubErrorText(`boom ${FAKE_KEY}`, [FAKE_KEY]);
        expect(result).toBe(`boom ***\n${secretScrubNote(1)}`);
        expect(result).toContain("（已脱敏 1 处疑似密钥）");
    });

    test("clean errors pass through untouched and undefined stays undefined", () => {
        expect(scrubErrorText("plain failure", [FAKE_KEY])).toBe("plain failure");
        expect(scrubErrorText(undefined, [FAKE_KEY])).toBeUndefined();
    });
});

describe("sanitizeSecretsInData", () => {
    test("secret-named string fields are replaced wholesale, at any depth", () => {
        const input = { apiKey: FAKE_KEY, nested: { authorization: "Bearer abc12345" }, list: [{ password: "hunter2-hunter2" }], keep: "ok" };
        const { value, scrubbedCount } = sanitizeSecretsInData(input, []);
        expect(value).toEqual({ apiKey: "***", nested: { authorization: "***" }, list: [{ password: "***" }], keep: "ok" });
        expect(scrubbedCount).toBe(3);
    });

    test("ordinary string fields are content-scrubbed; ids and numeric token fields are untouched", () => {
        const input = { error: `failed with ${FAKE_KEY}`, upstreamTaskId: "task-123", tokenCount: 42, meta: { token: 7 } };
        const { value, scrubbedCount } = sanitizeSecretsInData(input, [FAKE_KEY]);
        expect(value.error).toBe("failed with ***");
        expect(value.upstreamTaskId).toBe("task-123");
        expect(value.tokenCount).toBe(42);
        expect(value.meta.token).toBe(7);
        expect(scrubbedCount).toBe(1);
    });

    test("does not mutate the input and leaves data URLs and non-plain objects alone", () => {
        const when = new Date(0);
        const input = { dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==", when, nested: { error: `x ${FAKE_KEY}` } };
        const { value, scrubbedCount } = sanitizeSecretsInData(input, [FAKE_KEY]);
        expect(input.nested.error).toContain(FAKE_KEY);
        expect(value.nested.error).not.toContain(FAKE_KEY);
        expect(value.dataUrl).toBe(input.dataUrl);
        expect(value.when).toBe(when);
        expect(scrubbedCount).toBe(1);
    });
});

describe("generation task store integration", () => {
    beforeEach(() => {
        useGenerationTaskStore.setState({ tasks: [] });
        useConfigStore.setState({
            config: { ...defaultConfig, apiKey: FAKE_KEY, channels: [{ id: "c1", name: "c1", baseUrl: "https://x.test", apiKey: OTHER_KEY, apiFormat: "openai", models: [] }] },
        });
    });

    afterEach(() => {
        useConfigStore.setState({ config: defaultConfig });
        useGenerationTaskStore.setState({ tasks: [] });
    });

    test("finishTask persists a scrubbed error with the note, never the raw key", () => {
        const task = useGenerationTaskStore.getState().startTask({ source: "canvas", kind: "image" });
        useGenerationTaskStore.getState().finishTask(task.id, { status: "failed", error: `upstream 401: Bearer ${OTHER_KEY} rejected` });
        const saved = useGenerationTaskStore.getState().tasks.find((item) => item.id === task.id);
        expect(saved?.error).not.toContain(OTHER_KEY);
        expect(saved?.error).toContain("Bearer ***");
        expect(saved?.error).toContain("（已脱敏 1 处疑似密钥）");
    });

    test("startTask scrubs a key pasted into the prompt summary", () => {
        const task = useGenerationTaskStore.getState().startTask({ source: "canvas", kind: "image", promptSummary: `draw with key ${FAKE_KEY}` });
        expect(task.promptSummary).not.toContain(FAKE_KEY);
        expect(task.promptSummary).toContain("***");
    });

    test("clean errors keep their exact original text (显形纪律不变)", () => {
        const task = useGenerationTaskStore.getState().startTask({ source: "canvas", kind: "video" });
        useGenerationTaskStore.getState().finishTask(task.id, { status: "failed", error: "boom" });
        const saved = useGenerationTaskStore.getState().tasks.find((item) => item.id === task.id);
        expect(saved?.error).toBe("boom");
    });
});
