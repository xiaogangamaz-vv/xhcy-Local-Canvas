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

test("quality / background / outputFormat parsing follows the same matrix: carried for generic channels, declaration-gated for the platform", () => {
    const parsed = parseImageGenerateRequest({ baseUrl: "https://api.example.com/v1", apiKey: "good-key", model: "m", prompt: "p", quality: " high ", background: "transparent", outputFormat: "png" });
    assert.equal(parsed.quality, "high");
    assert.equal(parsed.background, "transparent");
    assert.equal(parsed.outputFormat, "png");
    const parsedEdit = parseImageEditRequest({ baseUrl: "https://api.example.com/v1", apiKey: "good-key", model: "m", prompt: "p", quality: "low", outputFormat: "jpeg", images: [PNG_DATA_URL] });
    assert.equal(parsedEdit.quality, "low");
    assert.equal(parsedEdit.outputFormat, "jpeg");
    // 平台渠道未登记模型（如 "m"）：解析即剥离，与声明表外模型同一口径。
    const platformParsed = parseImageGenerateRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "m", prompt: "p", quality: "high", background: "transparent", outputFormat: "png" });
    assert.equal(platformParsed.quality, undefined);
    assert.equal(platformParsed.background, undefined);
    assert.equal(platformParsed.outputFormat, undefined);
    const platformEdit = parseImageEditRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "m", prompt: "p", quality: "high", outputFormat: "png", images: [PNG_DATA_URL] });
    assert.equal(platformEdit.quality, undefined);
    assert.equal(platformEdit.outputFormat, undefined);
});

test("platform parsing releases declared params within their value sets, strips undeclared ones and rejects out-of-domain values", () => {
    // 声明了且在域内：保留（平台真实流量全走代理，代理不放行等于放行触达不了用户）。
    const released = parseImageGenerateRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "gpt-image-2.5", prompt: "p", quality: "high", background: "transparent", outputFormat: "webp" });
    assert.equal(released.quality, "high");
    assert.equal(released.background, "transparent");
    assert.equal(released.outputFormat, "webp");
    const releasedEdit = parseImageEditRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "gpt-image-2.6-flare", prompt: "p", quality: "xhigh", images: [PNG_DATA_URL] });
    assert.equal(releasedEdit.quality, "xhigh");
    // seedream-v5.5 的半放行：quality 未声明 → 剥离；background / output_format 已声明 → 保留。
    const seedream = parseImageGenerateRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "seedream-v5.5", prompt: "p", quality: "high", background: "transparent", outputFormat: "jpeg" });
    assert.equal(seedream.quality, undefined);
    assert.equal(seedream.background, "transparent");
    assert.equal(seedream.outputFormat, "jpeg");
    // 已声明但值越界：明确报错，文案点名模型与字段取值，与 web 预检逐字一致（路由回 400）。
    assert.throws(
        () => parseImageGenerateRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "gpt-image-2.5", prompt: "p", quality: "xhigh" }),
        (error: unknown) => error instanceof ImageProxyValidationError && error.message === "平台 gpt-image-2.5 模型不支持 quality=xhigh，请改用其他取值或模型",
    );
    assert.throws(
        () => parseImageGenerateRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "seedream-v5.5", prompt: "p", outputFormat: "webp" }),
        /平台 seedream-v5\.5 模型不支持 output_format=webp/,
    );
    assert.throws(
        () => parseImageEditRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", model: "gpt-image-2", prompt: "p", background: "blur", images: [PNG_DATA_URL] }),
        /平台 gpt-image-2 模型不支持 background=blur/,
    );
});

test("proxyImageGenerate forwards quality + background + output_format to the upstream for generic channels", async () => {
    let seenBody: Record<string, unknown> = {};
    const upstream = await startUpstream(async (req, res) => {
        seenBody = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }));
    });
    try {
        await proxyImageGenerate(parseImageGenerateRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "m", prompt: "p", quality: "high", background: "transparent", outputFormat: "png" }));
        assert.equal(seenBody.quality, "high");
        assert.equal(seenBody.background, "transparent");
        assert.equal(seenBody.output_format, "png");
    } finally {
        upstream.close();
    }
});

test("proxyImageGenerate assembly applies the declaration table to hand-assembled platform input too", async () => {
    // 已声明且在域内（gpt-image-2.5）：手工组装入参同样按表放行。
    const declared = captureFetch();
    await proxyImageGenerate({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "gpt-image-2.5", prompt: "海报", n: 1, quality: "high", background: "transparent", outputFormat: "png" }, { fetchFn: declared.fetchFn });
    assert.equal(declared.seen.body?.quality, "high");
    assert.equal(declared.seen.body?.background, "transparent");
    assert.equal(declared.seen.body?.output_format, "png");
    // 未声明模型（nano-banana-2）：三项全剥。
    const undeclared = captureFetch();
    await proxyImageGenerate({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "nano-banana-2", prompt: "一只猫", n: 1, quality: "high", background: "transparent", outputFormat: "png" }, { fetchFn: undeclared.fetchFn });
    assert.ok(undeclared.seen.body);
    assert.equal("quality" in undeclared.seen.body, false);
    assert.equal("background" in undeclared.seen.body, false);
    assert.equal("output_format" in undeclared.seen.body, false);
    // 已声明但值越界：组装处再判一次，明确报错且不发请求。
    const outOfDomain = captureFetch();
    await assert.rejects(
        () => proxyImageGenerate({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "gpt-image-2.5", prompt: "海报", n: 1, quality: "xhigh" }, { fetchFn: outOfDomain.fetchFn }),
        /平台 gpt-image-2\.5 模型不支持 quality=xhigh，请改用其他取值或模型/,
    );
    assert.equal(outOfDomain.seen.body, undefined);
});

test("proxyImageEdit carries aspect fields and the extra params as multipart fields for non-platform channels (D8)", async () => {
    let raw = "";
    const upstream = await startUpstream(async (req, res) => {
        raw = (await readBody(req)).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }));
    });
    try {
        await proxyImageEdit(parseImageEditRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "m", prompt: "p", size: "1360x2048", aspectRatio: "2:3", imageSize: "2K", quality: "high", background: "transparent", outputFormat: "png", images: [PNG_DATA_URL] }));
        // 与 generate 路径同一组装：aspect 形式在场时只发 aspect_ratio / image_size，像素 size 不再出现。
        assert.match(raw, /name="aspect_ratio"\r\n\r\n2:3/);
        assert.match(raw, /name="image_size"\r\n\r\n2K/);
        assert.doesNotMatch(raw, /name="size"\r\n/);
        assert.match(raw, /name="quality"\r\n\r\nhigh/);
        assert.match(raw, /name="background"\r\n\r\ntransparent/);
        assert.match(raw, /name="output_format"\r\n\r\npng/);
    } finally {
        upstream.close();
    }
});

test("proxyImageEdit platform reroute releases declared params and omits them for undeclared models", async () => {
    const declared = captureFetch();
    await proxyImageEdit(parseImageEditRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "gpt-image-2.5", prompt: "改图", quality: "high", background: "transparent", outputFormat: "png", images: [PNG_DATA_URL] }), { fetchFn: declared.fetchFn });
    assert.equal(declared.seen.url, "https://ai.xhcyai.org/v1/images/generations");
    assert.equal(declared.seen.body?.quality, "high");
    assert.equal(declared.seen.body?.background, "transparent");
    assert.equal(declared.seen.body?.output_format, "png");
    const undeclared = captureFetch();
    await proxyImageEdit(parseImageEditRequest({ baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", model: "nano-banana-2", prompt: "改图", quality: "high", background: "transparent", outputFormat: "png", images: [PNG_DATA_URL] }), { fetchFn: undeclared.fetchFn });
    assert.equal(undeclared.seen.url, "https://ai.xhcyai.org/v1/images/generations");
    assert.ok(undeclared.seen.body);
    assert.equal("quality" in undeclared.seen.body, false);
    assert.equal("background" in undeclared.seen.body, false);
    assert.equal("output_format" in undeclared.seen.body, false);
});

test("platform extra param declarations reconciliation fixture （双份必对账）", () => {
    // 双份必对账：本 fixture 与 web/src/services/api/image-platform-compat.test.ts 内的同名 fixture 逐项
    // 一致，内容以 web 侧声明表（PLATFORM_EXTRA_PARAM_DECLARATIONS）为准抄录；任一侧声明表改动而另一侧
    // 没跟，对应侧的对账测试即红。web 侧同一 fixture 验的是直连整形行为，本侧验代理解析行为。
    const PLATFORM_EXTRA_PARAM_FIXTURE: Record<string, { quality?: string[]; background?: string[]; outputFormats?: string[] }> = {
        "gpt-image-2": { quality: ["auto", "low", "medium", "high"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "gpt-image-2.5": { quality: ["auto", "low", "medium", "high"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "gpt-image-2.5-flare": { quality: ["auto", "low", "medium", "high"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "grok-imagine-image-2.0": { quality: ["auto", "low", "medium", "high"] },
        "gpt-image-2.5-sunburst": { quality: ["auto", "low", "medium", "high", "xhigh", "max"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "gpt-image-2.6-flare": { quality: ["auto", "low", "medium", "high", "xhigh", "max"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "gpt-image-2.6-sunburst": { quality: ["auto", "low", "medium", "high", "xhigh", "max"], background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg", "webp"] },
        "seedream-v5.5": { background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg"] },
        "gemini-nano-banana-3": { background: ["auto", "opaque", "transparent"], outputFormats: ["png", "jpeg"] },
    };
    const QUALITY_UNION = ["auto", "low", "medium", "high", "xhigh", "max"];
    const BACKGROUND_UNION = ["auto", "opaque", "transparent"];
    const FORMAT_UNION = ["png", "jpeg", "webp"];
    const base = { baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k", prompt: "p" };
    for (const [model, declared] of Object.entries(PLATFORM_EXTRA_PARAM_FIXTURE)) {
        const fields = [
            { key: "quality" as const, errorField: "quality", union: QUALITY_UNION, domain: declared.quality },
            { key: "background" as const, errorField: "background", union: BACKGROUND_UNION, domain: declared.background },
            { key: "outputFormat" as const, errorField: "output_format", union: FORMAT_UNION, domain: declared.outputFormats },
        ];
        for (const field of fields) {
            for (const value of field.domain || []) {
                const parsed = parseImageGenerateRequest({ ...base, model, [field.key]: value });
                assert.equal(parsed[field.key], value, `${model} ${field.key}=${value} 应放行`);
            }
            for (const value of field.union.filter((item) => !(field.domain || []).includes(item))) {
                if (field.domain) {
                    assert.throws(
                        () => parseImageGenerateRequest({ ...base, model, [field.key]: value }),
                        new RegExp(`平台 ${model.replace(/\./g, "\\.")} 模型不支持 ${field.errorField}=${value}`),
                        `${model} ${field.key}=${value} 应报错`,
                    );
                } else {
                    const parsed = parseImageGenerateRequest({ ...base, model, [field.key]: value });
                    assert.equal(parsed[field.key], undefined, `${model} ${field.key}=${value} 应剥离`);
                }
            }
        }
    }
    for (const model of ["nano-banana-2", "nano-banana-pro", "nano-banana-fast", "gpt-image-2-vip", "seedream-v5-flash", "seedream-v5-pro", "unknown-model"]) {
        assert.equal(PLATFORM_EXTRA_PARAM_FIXTURE[model], undefined);
        const parsed = parseImageGenerateRequest({ ...base, model, quality: "high", background: "transparent", outputFormat: "png" });
        assert.equal(parsed.quality, undefined);
        assert.equal(parsed.background, undefined);
        assert.equal(parsed.outputFormat, undefined);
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

test("platform n splitting: generate/edit chunk by model cap and merge (P0, fake upstream)", async () => {
    // 双份必对账：n 上限 fixture 与 web image-platform-compat.test.ts 同名 fixture 逐项一致。
    const PLATFORM_IMAGE_N_MAX_FIXTURE: Record<string, number> = {
        "grok-imagine-image-2.0": 10,
        "seedream-v5-pro": 10,
        "seedream-v5-flash": 10,
        "ali-stable-diffusion-xl": 4,
        "ali-stable-diffusion-v1.5": 4,
        "wanx-v1": 4,
    };
    const bodies: Record<string, unknown>[] = [];
    const keys: (string | undefined)[] = [];
    const fetchFn = (async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        keys.push((init?.headers as Record<string, string>)["Idempotency-Key"]);
        const count = Number(body.n) || 1;
        return new Response(JSON.stringify({ data: Array.from({ length: count }, () => ({ b64_json: Buffer.from("ok").toString("base64") })) }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const base = { baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", prompt: "海报" };

    // 上限 1 主力模型 count=3 → 三次 n=1，合并 3 张，幂等键带序号。
    let images = await proxyImageGenerate(parseImageGenerateRequest({ ...base, model: "gpt-image-2.5", n: 3, clientOperationId: "op-7" }), { fetchFn });
    assert.equal(images.length, 3);
    assert.deepEqual(bodies.map((body) => body.n), [1, 1, 1]);
    assert.deepEqual(keys, ["op-7:0", "op-7:1", "op-7:2"]);

    // 编辑路径 count>1 不再静默只出 1 张。
    bodies.length = 0;
    images = await proxyImageEdit(parseImageEditRequest({ ...base, model: "nano-banana-2", n: 3, images: [PNG_DATA_URL] }), { fetchFn });
    assert.equal(images.length, 3);
    assert.deepEqual(bodies.map((body) => body.n), [1, 1, 1]);

    // 上限 10/4 只拆超段：15 → [10, 5]，6 → [4, 2]。
    for (const [model, total] of [["grok-imagine-image-2.0", 15], ["ali-stable-diffusion-xl", 6]] as const) {
        bodies.length = 0;
        images = await proxyImageGenerate(parseImageGenerateRequest({ ...base, model, n: total }), { fetchFn });
        assert.equal(images.length, total);
        const max = PLATFORM_IMAGE_N_MAX_FIXTURE[model];
        assert.ok(bodies.every((body) => Number(body.n) <= max), `${model} 单次 n 不得超过 ${max}`);
        assert.equal(bodies.reduce((sum, body) => sum + Number(body.n), 0), total);
    }
    bodies.length = 0;
    await proxyImageGenerate(parseImageGenerateRequest({ ...base, model: "grok-imagine-image-2.0", n: 15 }), { fetchFn });
    assert.deepEqual(bodies.map((body) => body.n), [10, 5]);

    // 非平台渠道整单 n 透传（multipart 编辑同口径）。
    let raw = "";
    const upstream = await startUpstream(async (req, res) => {
        raw = (await readBody(req)).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }));
    });
    try {
        await proxyImageEdit(parseImageEditRequest({ baseUrl: upstream.baseUrl, apiKey: "good-key", model: "m", prompt: "p", n: 3, images: [PNG_DATA_URL] }));
        assert.match(raw, /name="n"\r\n\r\n3/);
    } finally {
        upstream.close();
    }
});

test("fixed-frame models: prompt over 4000 UTF-8 bytes is rejected at parse with the reason", () => {
    const base = { baseUrl: "https://ai.xhcyai.org/v1", apiKey: "k" };
    for (const model of ["ali-stable-diffusion-xl", "ali-stable-diffusion-v1.5", "wanx-v1", "step-1x-medium"]) {
        assert.equal(parseImageGenerateRequest({ ...base, model, prompt: "a".repeat(4000) }).model, model);
        assert.throws(() => parseImageGenerateRequest({ ...base, model, prompt: "a".repeat(4001) }), /提示词过长.*4,001 字节.*上限 4,000 字节/);
        assert.throws(() => parseImageEditRequest({ ...base, model, prompt: "猫".repeat(1334), images: [PNG_DATA_URL] }), /提示词过长/);
    }
    // 非平台渠道 / 非固定框模型不套此上限。
    assert.equal(parseImageGenerateRequest({ baseUrl: "https://api.example.com/v1", apiKey: "k", model: "wanx-v1", prompt: "a".repeat(4001) }).model, "wanx-v1");
    assert.equal(parseImageGenerateRequest({ ...base, model: "gpt-image-2", prompt: "a".repeat(9000) }).model, "gpt-image-2");
});

test("gpt-image-2-vip sends none of quality/background/output_format; NB3 releases background/output_format", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchFn = (async (_url: string | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const base = { baseUrl: "https://ai.xhcyai.org/v1", apiKey: "good-key", prompt: "海报", quality: "high", background: "transparent", outputFormat: "png" };
    await proxyImageGenerate(parseImageGenerateRequest({ ...base, model: "gpt-image-2-vip" }), { fetchFn });
    assert.equal("quality" in bodies[0], false);
    assert.equal("background" in bodies[0], false);
    assert.equal("output_format" in bodies[0], false);
    await proxyImageGenerate(parseImageGenerateRequest({ ...base, model: "gemini-nano-banana-3", aspectRatio: "1:1" }), { fetchFn });
    assert.equal(bodies[1].background, "transparent");
    assert.equal(bodies[1].output_format, "png");
    assert.equal("quality" in bodies[1], false);
});
