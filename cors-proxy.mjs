// 极简本地转发代理（零依赖），给画布绕开上游站点的 Origin 防盗链。
// 协议与画布内置代理一致：
//   GET  /                      -> 身份信息（画布用它做连通性检测）
//   ANY  /https://host/path     -> 转发到该地址，并补上 CORS 头
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const PORT = Number(process.env.PORT || 23210);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 300000);

const CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "*",
    "access-control-expose-headers": "*",
    "access-control-max-age": "86400",
};

const DROP_REQUEST_HEADERS = new Set(["host", "origin", "referer", "connection", "content-length", "accept-encoding"]);

const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
        res.writeHead(204, CORS);
        res.end();
        return;
    }

    const path = req.url || "/";
    if (path === "/" || path === "/health" || path === "/index.json") {
        res.writeHead(200, { "content-type": "application/json", ...CORS });
        res.end(JSON.stringify({ proxy: "local-cors-proxy", version: "1.0.0", ok: true, port: PORT }));
        return;
    }

    let target = decodeURIComponent(path.replace(/^\//, ""));
    // 容错：如果画布同时开了「本地代理」开关、又把渠道地址写成代理地址，会出现二次前缀，这里拆开
    const nested = target.match(/^https?:\/\/127\.0\.0\.1:(\d+)\/(.+)$/);
    if (nested && Number(nested[1]) === PORT) target = nested[2];
    if (!/^https?:\/\//i.test(target)) {
        res.writeHead(400, { "content-type": "application/json", ...CORS });
        res.end(JSON.stringify({ error: "path must be /http(s)://host/..." }));
        return;
    }
    console.log(`${new Date().toLocaleTimeString()} ${req.method} ${target}`);

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;

    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
        if (DROP_REQUEST_HEADERS.has(key.toLowerCase())) continue;
        if (typeof value === "string") headers[key] = value;
    }
    // 有些中转会按 UA 判定；给一个正常的客户端标识
    if (!headers["user-agent"]) headers["user-agent"] = "local-cors-proxy/1.0";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
        const upstream = await fetch(target, {
            method: req.method,
            headers,
            body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
            signal: controller.signal,
            redirect: "follow",
        });

        const outHeaders = { ...CORS };
        upstream.headers.forEach((value, key) => {
            if (key === "content-encoding" || key === "content-length" || key === "transfer-encoding") return;
            if (key.startsWith("access-control-")) return;
            outHeaders[key] = value;
        });

        const buf = Buffer.from(await upstream.arrayBuffer());
        console.log(`  -> ${upstream.status} ${buf.length}B`);
        res.writeHead(upstream.status, outHeaders);
        res.end(buf);
    } catch (error) {
        const aborted = error?.name === "AbortError";
        res.writeHead(aborted ? 504 : 502, { "content-type": "application/json", ...CORS });
        res.end(JSON.stringify({ error: aborted ? "upstream timeout" : String(error?.message || error) }));
    } finally {
        clearTimeout(timer);
    }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.listen(PORT, "127.0.0.1", () => {
    console.log(`[proxy] listening http://127.0.0.1:${PORT}`);
    console.log(`[proxy] usage: http://127.0.0.1:${PORT}/https://your.upstream/v1/models`);
});

void delay;
