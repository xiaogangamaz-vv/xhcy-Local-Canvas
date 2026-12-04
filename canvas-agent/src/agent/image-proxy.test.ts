import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import test from "node:test";

import { ImageProxyValidationError, parseImageEditRequest, parseImageGenerateRequest, proxyImageEdit, proxyImageGenerate } from "./image-proxy.js";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function startUpstream(handler: Handler): Promise<{ baseUrl: string; close: () => void }> {
    const server: Server = createServer(handler);
    const baseUrl = await new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
        });
    });
    return {
        baseUrl,
        close: () => {
            server.closeAllConnections?.();
            server.close();
        },
    };
}

function readBody(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => resolve(Buffer.concat(chunks)));
    });
}

const PNG_DATA_URL = `data:image/png;base64,${Buffer.from("fake-png-bytes").toString("base64")}`;
const JPEG_DATA_URL = `data:image/jpeg;base64,${Buffer.from("fake-jpeg-bytes").toString("base64")}`;

test("proxyImageGenerate posts the contract shape and returns b64 results as dataUrls", async () => {
    let seen: { url?: string; authorization?: string; idempotencyKey?: string; body?: Record<string, unknown> } = {};
    const upstream = await startUpstream(async (req, res) => {
        const body = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
        seen = { url: req.url, authorization: req.headers.authorization, idempotencyKey: req.headers["idempotency-key"], body };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from("hello-image").toString("base64") }] }));
    });
    try {
        const input = parseImageGenerateRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "nano-banana-2", prompt: "一只猫", size: "1024x1024", clientOperationId: "op-1" });
        const images = await proxyImageGenerate(input);
        assert.equal(seen.url, "/v1/images/generations");
        assert.equal(seen.authorization, "Bearer good-key");
        assert.equal(seen.idempotencyKey, "op-1");
        assert.deepEqual(seen.body, { model: "nano-banana-2", prompt: "一只猫", n: 1, size: "1024x1024", response_format: "url" });
        assert.deepEqual(images, [`data:image/png;base64,${Buffer.from("hello-image").toString("base64")}`]);
    } finally {
        upstream.close();
    }
});

test("proxyImageGenerate downloads url results with the same key and keeps the downloaded mime", async () => {
    let downloadAuthorization = "";
    const upstream = await startUpstream((req, res) => {
        if (req.url === "/v1/images/content/1") {
            downloadAuthorization = req.headers.authorization || "";
            res.writeHead(200, { "content-type": "image/jpeg" });
            res.end(Buffer.from("jpeg-bytes"));
            return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ url: `http://${req.headers.host}/v1/images/content/1` }] }));
    });
    try {
        const images = await proxyImageGenerate(parseImageGenerateRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "gpt-image-2.5", prompt: "海报" }));
        assert.equal(downloadAuthorization, "Bearer good-key");
        assert.deepEqual(images, [`data:image/jpeg;base64,${Buffer.from("jpeg-bytes").toString("base64")}`]);
    } finally {
        upstream.close();
    }
});

test("proxyImageEdit sends multipart in the direct version's shape (single image field)", async () => {
    let contentType = "";
    let raw = "";
    const upstream = await startUpstream(async (req, res) => {
        contentType = req.headers["content-type"] || "";
        raw = (await readBody(req)).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from("edited").toString("base64") }] }));
    });
    try {
        const images = await proxyImageEdit(parseImageEditRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "nano-banana-2", prompt: "换背景", size: "1024x1024", images: [PNG_DATA_URL] }));
        assert.match(contentType, /^multipart\/form-data; boundary=/);
        assert.match(raw, /name="model"\r\n\r\nnano-banana-2/);
        assert.match(raw, /name="prompt"\r\n\r\n换背景/);
        assert.match(raw, /name="n"\r\n\r\n1/);
        assert.match(raw, /name="response_format"\r\n\r\nurl/);
        assert.match(raw, /name="size"\r\n\r\n1024x1024/);
        assert.match(raw, /name="image"; filename="reference-1\.png"\r\nContent-Type: image\/png/);
        assert.ok(raw.includes("fake-png-bytes"));
        assert.deepEqual(images, [`data:image/png;base64,${Buffer.from("edited").toString("base64")}`]);
    } finally {
        upstream.close();
    }
});

test("proxyImageEdit reroutes platform channels to /images/generations with a JSON image field", async () => {
    // 平台 baseUrl 无法指向本地假上游，改用注入 fetchFn 截获请求并回一段合法的上游响应。
    let seen: { url?: string; contentType?: string; idempotencyKey?: string; body?: Record<string, unknown> } = {};
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
        const headers = (init?.headers || {}) as Record<string, string>;
        seen = {
            url: String(url),
            contentType: headers["Content-Type"],
            idempotencyKey: headers["Idempotency-Key"],
            body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        };
        return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from("edited").toString("base64") }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const images = await proxyImageEdit(
        parseImageEditRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "nano-banana-2", prompt: "换背景", size: "1024x1024", images: [PNG_DATA_URL], clientOperationId: "op-7" }),
        { fetchFn },
    );
    assert.equal(seen.url, "https://ai.xhcyai.org/v1/images/generations");
    assert.equal(seen.contentType, "application/json");
    assert.equal(seen.idempotencyKey, "op-7");
    assert.deepEqual(seen.body, { model: "nano-banana-2", prompt: "换背景", n: 1, size: "1024x1024", response_format: "url", image: [PNG_DATA_URL] });
    assert.deepEqual(images, [`data:image/png;base64,${Buffer.from("edited").toString("base64")}`]);
});

function captureFetch() {
    const seen: { url?: string; body?: Record<string, unknown> } = {};
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
        seen.url = String(url);
        seen.body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    return { seen, fetchFn };
}

test("proxyImageGenerate forwards web-shaped aspect fields and drops the pixel size", async () => {
    const { seen, fetchFn } = captureFetch();
    const input = parseImageGenerateRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "nano-banana-2", prompt: "一只猫", size: "1360x2048", aspectRatio: "2:3", imageSize: "2K" });
    assert.equal(input.aspectRatio, "2:3");
    assert.equal(input.imageSize, "2K");
    await proxyImageGenerate(input, { fetchFn });
    assert.equal(seen.url, "https://ai.xhcyai.org/v1/images/generations");
    assert.deepEqual(seen.body, { model: "nano-banana-2", prompt: "一只猫", n: 1, aspect_ratio: "2:3", image_size: "2K", response_format: "url" });
});

test("proxyImageEdit forwards aspect fields on the platform generations reroute", async () => {
    const { seen, fetchFn } = captureFetch();
    const input = parseImageEditRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "nano-banana-2", prompt: "换背景", size: "1360x2048", aspectRatio: "2:3", imageSize: "2K", images: [PNG_DATA_URL] });
    await proxyImageEdit(input, { fetchFn });
    assert.equal(seen.url, "https://ai.xhcyai.org/v1/images/generations");
    assert.deepEqual(seen.body, { model: "nano-banana-2", prompt: "换背景", n: 1, aspect_ratio: "2:3", image_size: "2K", response_format: "url", image: [PNG_DATA_URL] });
});

test("proxyImageEdit uses the image[] field for multiple reference images", async () => {
    let raw = "";
    const upstream = await startUpstream(async (req, res) => {
        raw = (await readBody(req)).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }));
    });
    try {
        await proxyImageEdit(parseImageEditRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "m", prompt: "p", images: [PNG_DATA_URL, JPEG_DATA_URL] }));
        assert.equal((raw.match(/name="image\[\]"/g) || []).length, 2);
        assert.match(raw, /filename="reference-1\.png"/);
        assert.match(raw, /filename="reference-2\.jpeg"/);
    } finally {
        upstream.close();
    }
});

test("proxyImageGenerate passes upstream error bodies through verbatim with the status code", async () => {
    const upstream = await startUpstream((_req, res) => {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "response_format_not_supported", message: "response format not supported for this image model" } }));
    });
    try {
        await assert.rejects(
            () => proxyImageGenerate(parseImageGenerateRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "nano-banana-2", prompt: "p" })),
            /HTTP 400：\{"error":\{"code":"response_format_not_supported","message":"response format not supported for this image model"\}\}/,
        );
    } finally {
        upstream.close();
    }
});

test("proxyImageGenerate reports timeouts as upstream timeouts", async () => {
    const upstream = await startUpstream((_req, res) => {
        setTimeout(() => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [] }));
        }, 300);
    });
    try {
        await assert.rejects(
            () => proxyImageGenerate(parseImageGenerateRequest({ baseUrl: upstream.baseUrl, apiKey: "k", model: "m", prompt: "p" }), { timeoutMs: 50 }),
            /上游生图请求超时/,
        );
    } finally {
        upstream.close();
    }
});

test("proxyImageGenerate fails readably when no image comes back and when a result url cannot be downloaded", async () => {
    const empty = await startUpstream((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
    });
    try {
        await assert.rejects(
            () => proxyImageGenerate(parseImageGenerateRequest({ baseUrl: empty.baseUrl, apiKey: "k", model: "m", prompt: "p" })),
            /没有返回可用图片/,
        );
    } finally {
        empty.close();
    }
    const gone = await startUpstream((req, res) => {
        if (req.url === "/v1/images/content/gone") {
            res.writeHead(404, { "content-type": "text/plain" });
            res.end("not here");
            return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ url: `http://${req.headers.host}/v1/images/content/gone` }] }));
    });
    try {
        await assert.rejects(
            () => proxyImageGenerate(parseImageGenerateRequest({ baseUrl: gone.baseUrl, apiKey: "k", model: "m", prompt: "p" })),
            /下载上游图片失败：HTTP 404：not here/,
        );
    } finally {
        gone.close();
    }
});

test("image proxy request parsing rejects missing fields, bad schemes, bad keys and bad reference data", () => {
    const good = { baseUrl: "https://example.com", apiKey: "good-key", model: "m", prompt: "p" };
    assert.throws(() => parseImageGenerateRequest({ ...good, baseUrl: "" }), ImageProxyValidationError);
    assert.throws(() => parseImageGenerateRequest({ ...good, apiKey: "" }), /缺少 API Key/);
    assert.throws(() => parseImageGenerateRequest({ ...good, apiKey: "含中文的key" }), /API Key 格式不对/);
    assert.throws(() => parseImageGenerateRequest({ ...good, baseUrl: "ftp://example.com" }), /http\/https/);
    assert.throws(() => parseImageGenerateRequest({ ...good, baseUrl: "not a url" }), /渠道地址格式不对/);
    assert.throws(() => parseImageGenerateRequest({ ...good, model: " " }), /缺少模型/);
    assert.throws(() => parseImageGenerateRequest({ ...good, prompt: " " }), /缺少提示词/);
    assert.throws(() => parseImageGenerateRequest({ ...good, n: 0 }), /n 必须为正整数/);
    assert.throws(() => parseImageGenerateRequest({ ...good, n: 1.5 }), /n 必须为正整数/);
    assert.throws(() => parseImageEditRequest({ ...good, images: [] }), /缺少参考图/);
    assert.throws(() => parseImageEditRequest({ ...good, images: ["https://example.com/a.png"] }), /参考图数据格式不正确（第 1 张）/);
    assert.throws(() => parseImageEditRequest({ ...good, images: [PNG_DATA_URL, "data:text/plain;base64,aGk="] }), /参考图数据格式不正确（第 2 张）/);
    // 合法入参不抛，且缺省 n=1、size/clientOperationId 为 undefined。
    const parsed = parseImageGenerateRequest(good);
    assert.equal(parsed.n, 1);
    assert.equal(parsed.size, undefined);
    assert.equal(parsed.aspectRatio, undefined);
    assert.equal(parsed.imageSize, undefined);
    assert.equal(parsed.clientOperationId, undefined);
});

test("seed / negativePrompt parsing follows the channel matrix: carried for generic channels, integer-validated, stripped for the platform", () => {
    const parsed = parseImageGenerateRequest({ baseUrl: "https://api.example.com/v1", apiKey: "good-key", model: "m", prompt: "p", seed: 42, negativePrompt: " 模糊 " });
    assert.equal(parsed.seed, 42);
    assert.equal(parsed.negativePrompt, "模糊");
    const parsedEdit = parseImageEditRequest({ baseUrl: "https://api.example.com/v1", apiKey: "good-key", model: "m", prompt: "p", seed: "7", negativePrompt: "低质量", images: [PNG_DATA_URL] });
    assert.equal(parsedEdit.seed, 7);
    assert.equal(parsedEdit.negativePrompt, "低质量");
    // seed 非整数明确报错，不静默丢弃。
    assert.throws(() => parseImageGenerateRequest({ baseUrl: "https://api.example.com/v1", apiKey: "k", model: "m", prompt: "p", seed: 1.5 }), /seed 必须为整数/);
    assert.throws(() => parseImageGenerateRequest({ baseUrl: "https://api.example.com/v1", apiKey: "k", model: "m", prompt: "p", seed: "abc" }), /seed 必须为整数/);
    // 平台渠道解析即剥离：平台请求面没有这两个字段，带过去会被参数门 400。
    const platformParsed = parseImageGenerateRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "m", prompt: "p", seed: 42, negativePrompt: "模糊" });
    assert.equal(platformParsed.seed, undefined);
    assert.equal(platformParsed.negativePrompt, undefined);
    const platformEdit = parseImageEditRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "m", prompt: "p", seed: 42, negativePrompt: "模糊", images: [PNG_DATA_URL] });
    assert.equal(platformEdit.seed, undefined);
    assert.equal(platformEdit.negativePrompt, undefined);
});

test("proxyImageGenerate forwards seed + negative_prompt to the upstream in the direct version's field names", async () => {
    let seenBody: Record<string, unknown> = {};
    const upstream = await startUpstream(async (req, res) => {
        seenBody = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }));
    });
    try {
        await proxyImageGenerate(parseImageGenerateRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "m", prompt: "p", seed: 42, negativePrompt: "模糊" }));
        assert.equal(seenBody.seed, 42);
        assert.equal(seenBody.negative_prompt, "模糊");
    } finally {
        upstream.close();
    }
});

test("proxyImageGenerate never sends seed / negative_prompt to the platform, even for hand-assembled input that bypasses parsing", async () => {
    const { seen, fetchFn } = captureFetch();
    await proxyImageGenerate({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "nano-banana-2", prompt: "一只猫", n: 1, seed: 42, negativePrompt: "模糊" }, { fetchFn });
    assert.ok(seen.body);
    assert.equal("seed" in seen.body, false);
    assert.equal("negative_prompt" in seen.body, false);
});

test("proxyImageEdit carries seed + negative_prompt as multipart fields for non-platform channels", async () => {
    let raw = "";
    const upstream = await startUpstream(async (req, res) => {
        raw = (await readBody(req)).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }));
    });
    try {
        await proxyImageEdit(parseImageEditRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "m", prompt: "p", seed: 7, negativePrompt: "低质量", images: [PNG_DATA_URL] }));
        assert.match(raw, /name="seed"\r\n\r\n7/);
        assert.match(raw, /name="negative_prompt"\r\n\r\n低质量/);
    } finally {
        upstream.close();
    }
});

test("proxyImageEdit platform reroute omits seed / negative_prompt from the generations body", async () => {
    const { seen, fetchFn } = captureFetch();
    await proxyImageEdit(parseImageEditRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "nano-banana-2", prompt: "换背景", seed: 42, negativePrompt: "模糊", images: [PNG_DATA_URL] }), { fetchFn });
    assert.equal(seen.url, "https://ai.xhcyai.org/v1/images/generations");
    assert.ok(seen.body);
    assert.equal("seed" in seen.body, false);
    assert.equal("negative_prompt" in seen.body, false);
});
