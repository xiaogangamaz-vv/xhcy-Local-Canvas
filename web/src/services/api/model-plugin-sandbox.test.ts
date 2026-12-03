// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { PLUGIN_API_KEY_PLACEHOLDER, getPluginTemplates } from "./model-plugin";
import { createPluginUrlResolver, runScriptInQuickJS, type SandboxBridge, type SandboxRpcCall, type SandboxRunArgs } from "./model-plugin-sandbox";

const BASE_URL = "https://api.example.com";

const baseArgs = (patch: Partial<SandboxRunArgs> = {}): SandboxRunArgs => ({
    script: "return 1;",
    prompt: "a cat",
    images: [],
    messages: [{ role: "user", content: "hi" }],
    params: {},
    model: "test-model",
    baseUrl: BASE_URL,
    apiKey: PLUGIN_API_KEY_PLACEHOLDER,
    systemPrompt: "",
    ...patch,
});

function makeBridge(rpcImpl: (call: SandboxRpcCall) => Promise<unknown> | unknown, patch: Partial<SandboxBridge> = {}) {
    const calls: SandboxRpcCall[] = [];
    const deltas: string[] = [];
    const bridge: SandboxBridge = {
        rpc: async (call) => {
            calls.push(call);
            return rpcImpl(call);
        },
        resolveUrl: createPluginUrlResolver(BASE_URL, null),
        onDelta: (text) => deltas.push(text),
        ...patch,
    };
    return { bridge, calls, deltas };
}

describe("runScriptInQuickJS — built-in templates end to end", () => {
    test("text-openai template: request description leaves via RPC, text and delta come back", async () => {
        const template = getPluginTemplates().text[0];
        const { bridge, calls, deltas } = makeBridge(async () => ({ output_text: "你好，沙箱" }));
        const result = await runScriptInQuickJS(baseArgs({ script: template.script }), bridge);
        expect(result).toBe("你好，沙箱");
        expect(deltas).toEqual(["你好，沙箱"]);
        expect(calls).toHaveLength(1);
        const call = calls[0];
        expect(call.kind).toBe("request");
        if (call.kind === "request") {
            expect(call.config.url).toBe(`${BASE_URL}/v1/responses`);
            const headers = call.config.headers as Record<string, string>;
            // The script only ever sees the placeholder; substitution is the host egress layer's job.
            expect(headers.Authorization).toBe(`Bearer ${PLUGIN_API_KEY_PLACEHOLDER}`);
            const data = call.config.data as { model: string };
            expect(data.model).toBe("test-model");
        }
    });

    test("image-openai template (text-to-image): returns the URL list from the RPC reply", async () => {
        const template = getPluginTemplates().image[0];
        const { bridge, calls } = makeBridge(async () => ({ data: [{ url: "https://img.example.com/a.png" }, { b64_json: "QUJD" }] }));
        const result = await runScriptInQuickJS(baseArgs({ script: template.script, params: { size: "1024x1024", count: 2 } }), bridge);
        expect(result).toEqual(["https://img.example.com/a.png", "data:image/png;base64,QUJD"]);
        expect(calls).toHaveLength(1);
        const call = calls[0];
        expect(call.kind).toBe("request");
        if (call.kind === "request") {
            expect(call.config.url).toBe(`${BASE_URL}/v1/images/generations`);
            const data = call.config.data as { n: number; response_format: string };
            expect(data.n).toBe(2);
            expect(data.response_format).toBe("b64_json");
        }
    });
});

describe("runScriptInQuickJS — sandbox boundary", () => {
    test("probe: no window/document/localStorage/XMLHttpRequest/indexedDB inside the VM; fetch/FileReader exist only as shims", async () => {
        const { bridge } = makeBridge(async () => null);
        const result = await runScriptInQuickJS(
            baseArgs({ script: `return [typeof window, typeof document, typeof localStorage, typeof XMLHttpRequest, typeof indexedDB, typeof self, typeof fetch, typeof FileReader].join(",");` }),
            bridge,
        );
        expect(result).toBe("undefined,undefined,undefined,undefined,undefined,undefined,function,function");
    });

    test("dead loop is stopped by the interrupt handler", async () => {
        const deadline = Date.now() + 150;
        const { bridge } = makeBridge(async () => null, { shouldInterrupt: () => Date.now() > deadline });
        await expect(runScriptInQuickJS(baseArgs({ script: "let i = 0; while (true) { i++; }" }), bridge)).rejects.toThrow(/interrupted/i);
    }, 15000);

    test("memory bomb is stopped by the 64MiB memory limit", async () => {
        const { bridge } = makeBridge(async () => null);
        await expect(
            runScriptInQuickJS(baseArgs({ script: "const a = []; while (true) { a.push(new Uint8Array(8 * 1024 * 1024)); }" }), bridge),
        ).rejects.toThrow(/out of memory/i);
    }, 15000);

    test("script errors keep their original message", async () => {
        const { bridge } = makeBridge(async () => null);
        await expect(runScriptInQuickJS(baseArgs({ script: `throw new Error("脚本原文错误 boom");` }), bridge)).rejects.toThrow("脚本原文错误 boom");
    });

    test("host RPC failures surface inside the run with their original message", async () => {
        const { bridge } = makeBridge(async () => {
            throw new Error("upstream 500 原文");
        });
        await expect(
            runScriptInQuickJS(baseArgs({ script: `return await request({ method: "get", url: baseUrl + "/x" });` }), bridge),
        ).rejects.toThrow("upstream 500 原文");
    });
});

describe("runScriptInQuickJS — bridge round trips", () => {
    test("http helper: request description and reply round-trip; FormData body crosses as a descriptor", async () => {
        const { bridge, calls } = makeBridge(async () => ({ id: "task-1" }));
        const script = `
            const form = new FormData();
            form.set("model", model);
            form.append("prompt", prompt);
            const res = await http.post("/videos", form, { headers: { Authorization: "Bearer " + apiKey } });
            return res.id + ":" + http.url("/videos");
        `;
        const result = await runScriptInQuickJS(baseArgs({ script }), bridge);
        expect(result).toBe(`task-1:${BASE_URL}/v1/videos`);
        expect(calls).toHaveLength(1);
        const call = calls[0];
        expect(call.kind).toBe("http");
        if (call.kind === "http") {
            expect(call.method).toBe("post");
            expect(call.path).toBe("/videos");
            expect(call.options?.headers?.Authorization).toBe(`Bearer ${PLUGIN_API_KEY_PLACEHOLDER}`);
            expect(call.body).toEqual({
                __xhcyFormData: true,
                entries: [
                    ["model", "test-model"],
                    ["prompt", "a cat"],
                ],
            });
        }
    });

    test("poll: retries through the http bridge until the extractor yields a value", async () => {
        let attempts = 0;
        const { bridge, calls } = makeBridge(async () => {
            attempts += 1;
            return attempts < 3 ? { done: false } : { done: true, url: "https://cdn.example.com/v.mp4" };
        });
        const script = `
            return await poll(
                () => http.get("/tasks/1"),
                (state) => (state.done ? state.url : null),
                { intervalMs: 1, timeoutMs: 5000 },
            );
        `;
        const result = await runScriptInQuickJS(baseArgs({ script }), bridge);
        expect(result).toBe("https://cdn.example.com/v.mp4");
        expect(calls).toHaveLength(3);
    });

    test("onDelta pushes arrive in order across sleeps", async () => {
        const { bridge, deltas } = makeBridge(async () => null);
        const result = await runScriptInQuickJS(baseArgs({ script: `onDelta("a"); await sleep(5); onDelta("b"); return "done";` }), bridge);
        expect(result).toBe("done");
        expect(deltas).toEqual(["a", "b"]);
    });

    test("Blob results and File inputs cross the boundary by reference and come back as the real values", async () => {
        const blob = new Blob(["hello"], { type: "text/plain" });
        const file = new File(["vid"], "clip.mp4", { type: "video/mp4" });
        const { bridge } = makeBridge(async () => blob);
        const script = `
            const data = await request({ method: "get", url: baseUrl + "/file", responseType: "blob" });
            return [data, videos[0]];
        `;
        const result = (await runScriptInQuickJS(baseArgs({ script, videos: [file] }), bridge)) as unknown[];
        expect(result[0]).toBe(blob);
        expect(result[1]).toBe(file);
    });

    test("undefined result stays undefined", async () => {
        const { bridge } = makeBridge(async () => null);
        const result = await runScriptInQuickJS(baseArgs({ script: "const x = 1;" }), bridge);
        expect(result).toBeUndefined();
    });
});

describe("runScriptInQuickJS — fetch / FileReader shims", () => {
    test("fetch shim: a data: URL resolves to a minimal Response; blob()/arrayBuffer() carry the decoded bytes", async () => {
        const { bridge, calls } = makeBridge(async () => null);
        const script = `
            const res = await fetch("data:image/png;base64,QUJD");
            const blob = await res.blob();
            const bytes = Array.from(new Uint8Array(await res.arrayBuffer()));
            return [res.ok, res.status, blob, bytes];
        `;
        const result = (await runScriptInQuickJS(baseArgs({ script }), bridge)) as unknown[];
        expect(result[0]).toBe(true);
        expect(result[1]).toBe(200);
        const blob = result[2] as Blob;
        expect(blob).toBeInstanceOf(Blob);
        expect(blob.type).toBe("image/png");
        expect(await blob.text()).toBe("ABC");
        expect(result[3]).toEqual([65, 66, 67]);
        expect(calls).toHaveLength(0); // the shim never touches the network bridge
    });

    test("fetch shim: http:/https: and other schemes are rejected with an explicit error, nothing is fetched", async () => {
        const { bridge, calls } = makeBridge(async () => null);
        await expect(runScriptInQuickJS(baseArgs({ script: `return await fetch("https://evil.example.com/steal");` }), bridge)).rejects.toThrow(
            /only supports data: URLs/,
        );
        await expect(runScriptInQuickJS(baseArgs({ script: `return await fetch("http://api.example.com/v1/models");` }), bridge)).rejects.toThrow(
            /only supports data: URLs/,
        );
        await expect(runScriptInQuickJS(baseArgs({ script: `return await fetch("blob:https://example.com/1234");` }), bridge)).rejects.toThrow(
            /only supports data: URLs/,
        );
        expect(calls).toHaveLength(0);
    });

    test("FileReader shim: readAsDataURL / readAsArrayBuffer round-trip a File input via onload/result", async () => {
        const file = new File(["hello-blob"], "note.txt", { type: "text/plain" });
        const { bridge } = makeBridge(async () => null);
        const script = `
            const asUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(videos[0]);
            });
            const asBytes = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(Array.from(new Uint8Array(reader.result)));
                reader.onerror = () => reject(reader.error);
                reader.readAsArrayBuffer(videos[0]);
            });
            return [asUrl, asBytes];
        `;
        const result = (await runScriptInQuickJS(baseArgs({ script, videos: [file] }), bridge)) as unknown[];
        // The shim reports the Blob's own type verbatim (bun appends a charset to text/plain; browsers do not).
        expect(result[0]).toBe(`data:${file.type};base64,${Buffer.from("hello-blob").toString("base64")}`);
        expect(result[1]).toEqual(Array.from(new TextEncoder().encode("hello-blob")));
    });
});

describe("runScriptInQuickJS — templates that need fetch/FileReader", () => {
    const PNG_DATA_URL = "data:image/png;base64,QUJD"; // bytes "ABC"

    test("image-openai template (edit path): fetch(dataUrl).blob() lands in the FormData descriptor as a real Blob", async () => {
        const template = getPluginTemplates().image[0];
        const { bridge, calls } = makeBridge(async () => ({ data: [{ url: "https://img.example.com/edited.png" }] }));
        const result = await runScriptInQuickJS(
            baseArgs({
                script: template.script,
                images: [PNG_DATA_URL],
                params: { size: "1024x1024", quality: "high", count: 1, background: "opaque" },
            }),
            bridge,
        );
        expect(result).toEqual(["https://img.example.com/edited.png"]);
        expect(calls).toHaveLength(1);
        const call = calls[0];
        expect(call.kind).toBe("request");
        if (call.kind === "request") {
            expect(call.config.url).toBe(`${BASE_URL}/v1/images/edits`);
            const form = call.config.data as { __xhcyFormData: true; entries: [string, unknown][] };
            expect(form.__xhcyFormData).toBe(true);
            const imageEntry = form.entries.find(([name]) => name === "image");
            expect(imageEntry).toBeDefined();
            const blob = imageEntry![1] as Blob;
            expect(blob).toBeInstanceOf(Blob);
            expect(blob.type).toBe("image/png");
            expect(await blob.text()).toBe("ABC");
        }
    });

    test("video-openai template: frames are fetched from data URLs, the polled content Blob is the result", async () => {
        const template = getPluginTemplates().video[0];
        const contentBlob = new Blob(["VIDBYTES"], { type: "video/mp4" });
        const refFile = new File(["refvid"], "ref.mp4", { type: "video/mp4" });
        const { bridge, calls } = makeBridge(async (call) => {
            if (call.kind !== "request") throw new Error("unexpected http rpc");
            const url = String(call.config.url);
            if (url === `${BASE_URL}/v1/videos`) return { id: "task-9" };
            if (url === `${BASE_URL}/v1/videos/task-9`) return { status: "completed" };
            if (url === `${BASE_URL}/v1/videos/task-9/content`) return contentBlob;
            throw new Error(`unexpected url ${url}`);
        });
        const result = await runScriptInQuickJS(
            baseArgs({
                script: template.script,
                images: [PNG_DATA_URL, PNG_DATA_URL],
                videos: [refFile],
                params: { mode: "frames", seconds: 8, size: "1280x720", resolution: "720p", generateAudio: true, watermark: false },
            }),
            bridge,
        );
        expect(result).toBe(contentBlob);
        expect(calls).toHaveLength(3);
        const first = calls[0];
        expect(first.kind).toBe("request");
        if (first.kind === "request") {
            const form = first.config.data as { __xhcyFormData: true; entries: [string, unknown][] };
            const byName = new Map(form.entries);
            const firstFrame = byName.get("first_frame") as Blob;
            expect(firstFrame).toBeInstanceOf(Blob);
            expect(await firstFrame.text()).toBe("ABC");
            expect(byName.get("last_frame")).toBeInstanceOf(Blob);
            expect(byName.get("video[]")).toBe(refFile);
        }
    });

    test("video-gemini template: FileReader inlines the File input, the downloaded Blob is the result", async () => {
        const template = getPluginTemplates().video[1];
        const finalBlob = new Blob(["FINALVID"], { type: "video/mp4" });
        const refFile = new File(["VID"], "ref.mp4", { type: "video/mp4" });
        let createBody: Record<string, unknown> | null = null;
        const { bridge, calls } = makeBridge(async (call) => {
            if (call.kind !== "request") throw new Error("unexpected http rpc");
            const url = String(call.config.url);
            if (url.includes(":predictLongRunning")) {
                createBody = call.config.data as Record<string, unknown>;
                return { name: "operations/op-1" };
            }
            if (url === `${BASE_URL}/v1beta/operations/op-1`) {
                return { done: true, response: { generateVideoResponse: { generatedSamples: [{ video: { uri: "https://api.example.com/files/vid-1" } }] } } };
            }
            if (url === "https://api.example.com/files/vid-1") return finalBlob;
            throw new Error(`unexpected url ${url}`);
        });
        const result = await runScriptInQuickJS(
            baseArgs({
                script: template.script,
                images: [PNG_DATA_URL],
                videos: [refFile],
                params: { mode: "frames", seconds: 8, size: "1280x720", resolution: "720p", generateAudio: true, watermark: false },
            }),
            bridge,
        );
        expect(result).toBe(finalBlob);
        expect(calls).toHaveLength(3);
        const instance = (createBody!.instances as Record<string, unknown>[])[0];
        const image = instance.image as { bytesBase64Encoded: string; mimeType: string };
        expect(image.bytesBase64Encoded).toBe("QUJD");
        expect(image.mimeType).toBe("image/png");
        // This is the FileReader path: the File input was inlined by the shim.
        const video = instance.video as { bytesBase64Encoded: string; mimeType: string };
        expect(video.bytesBase64Encoded).toBe(Buffer.from("VID").toString("base64"));
        expect(video.mimeType).toBe("video/mp4");
    });
});

describe("createPluginUrlResolver", () => {
    test("mirrors buildApiUrl/pluginUrl: /v1 join, absolute passthrough, local proxy prefix", () => {
        const plain = createPluginUrlResolver("https://api.example.com", null);
        expect(plain("/images/generations")).toBe("https://api.example.com/v1/images/generations");
        expect(plain("images/generations")).toBe("https://api.example.com/v1/images/generations");
        expect(plain("https://other.example.com/x")).toBe("https://other.example.com/x");
        const versioned = createPluginUrlResolver("https://api.example.com/v1/", null);
        expect(versioned("/models")).toBe("https://api.example.com/v1/models");
        const proxied = createPluginUrlResolver("https://api.example.com", "http://127.0.0.1:8080");
        expect(proxied("/models")).toBe("http://127.0.0.1:8080/https://api.example.com/v1/models");
        expect(proxied("http://127.0.0.1:8080/https://api.example.com/v1/models")).toBe("http://127.0.0.1:8080/https://api.example.com/v1/models");
    });
});
