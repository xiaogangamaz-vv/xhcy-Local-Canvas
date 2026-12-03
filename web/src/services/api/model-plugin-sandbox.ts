import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSHandle, type QuickJSWASMModule } from "quickjs-emscripten";
import { RELEASE_SYNC } from "quickjs-emscripten/variants";

import type { PluginHttpOptions } from "./model-plugin";

/**
 * QuickJS sandbox core for model-plugin scripts (plugin security line, batch 2).
 *
 * Scripts that used to run as a `new Function` body in the page realm (see
 * runModelPlugin in model-plugin.ts) run here inside a QuickJS-Wasm VM hosted by
 * a Web Worker. The VM has no XMLHttpRequest/window/document/localStorage/
 * IndexedDB (QuickJS simply does not provide them); the only way out is the host
 * bridge: http/request are RPC stubs whose request descriptions leave the VM and
 * are executed by trusted host code (the egress gate in model-plugin.ts), and the
 * `apiKey` local is the host placeholder, never the real channel key. `fetch` and
 * `FileReader` exist only as narrow shims over data the script already holds —
 * fetch accepts data: URLs (and blob descriptors) and nothing else, FileReader
 * reads blob descriptors — so neither can become a network side channel.
 *
 * This module is environment-agnostic: it never touches window/postMessage, so it
 * runs identically inside the worker (model-plugin-worker.ts) and under bun test.
 * Values that cannot be cloned into the VM (Blob/File results, FormData bodies)
 * cross the boundary as descriptors, documented at SandboxBlobRef /
 * SandboxFormDataData below.
 */

/** 64 MiB — same value as the Toonflow sandbox tool's active-bytes cap (audited benchmark). */
export const PLUGIN_SANDBOX_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
/** 512 KiB of VM stack; built-in templates recurse only a few frames (gcd), this is headroom, not a script budget. */
export const PLUGIN_SANDBOX_MAX_STACK_BYTES = 512 * 1024;

const DEFAULT_POLL_TIMEOUT_MESSAGE = "插件轮询超时，请检查调用脚本或稍后重试";

/**
 * A Blob/File that lives on the host side of the VM boundary. Inside the VM the
 * script sees this plain descriptor object; when it flows back out (RPC body,
 * FormData entry, final result) the core swaps it back for the real Blob/File.
 */
export type SandboxBlobRef = { __xhcyBlobRef: string; name?: string; type?: string; size?: number };

/**
 * Wire form of a FormData body. The VM has no real FormData, so the sandbox
 * injects a minimal FormData class (append/set/get/getAll/has/delete/entries)
 * that only collects entries; on the way out it becomes this descriptor and the
 * main-thread client rebuilds a real FormData from it (FormData itself is not
 * structured-cloneable, so it can never cross postMessage directly).
 */
export type SandboxFormDataData = { __xhcyFormData: true; entries: [string, unknown][] };

export type SandboxRpcCall =
    | { kind: "http"; method: "get" | "post"; path: string; body?: unknown; options?: PluginHttpOptions }
    | { kind: "request"; config: Record<string, unknown> };

export type SandboxBridge = {
    /** Execute one http/request RPC outside the VM. Bodies arrive with blob refs already resolved to real Blob/File values; FormData stays in SandboxFormDataData form. */
    rpc: (call: SandboxRpcCall) => Promise<unknown>;
    /** Synchronous resolver behind http.url(path); must mirror pluginUrl in model-plugin.ts. */
    resolveUrl: (path: string) => string;
    onDelta?: (text: string) => void;
    /** Polled by the VM interrupt handler; return true to abort a runaway script (dead loops). */
    shouldInterrupt?: () => boolean;
    /** Backs the `signal.aborted` getter inside the VM. */
    isAborted?: () => boolean;
    pollTimeoutMessage?: string;
};

export type SandboxRunArgs = {
    script: string;
    prompt?: string;
    images?: string[];
    /** File/Blob values (or anything else) — Blob/File entries enter the VM as SandboxBlobRef descriptors. */
    videos?: unknown[];
    audios?: unknown[];
    messages?: unknown[];
    params?: Record<string, unknown>;
    model: string;
    baseUrl: string;
    /** The placeholder constant from model-plugin.ts, never the real key. */
    apiKey: string;
    systemPrompt?: string;
    reasoningEffort?: string;
};

/**
 * Rebuilds the URL resolution of pluginUrl/buildApiUrl/withLocalProxy from
 * model-plugin.ts + use-config-store as pure data: the worker cannot import the
 * config store (it reads localStorage), so the client passes the local-proxy
 * base (normalizeLocalProxyUrl(proxyUrl) when the proxy is enabled, else null)
 * and this resolver reproduces the same rewriting.
 */
export function createPluginUrlResolver(baseUrl: string, localProxyBase?: string | null): (path: string) => string {
    const proxy = (url: string) => {
        if (!localProxyBase || !/^https?:\/\//i.test(url)) return url;
        if (url.startsWith(`${localProxyBase}/`)) return url;
        return `${localProxyBase}/${url}`;
    };
    return (path: string) => {
        if (/^https?:/i.test(path)) return proxy(path);
        const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
        const apiBaseUrl = normalizedBaseUrl.toLowerCase().endsWith("/v1") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`;
        return proxy(`${apiBaseUrl}${path.startsWith("/") ? path : `/${path}`}`);
    };
}

let modulePromise: Promise<QuickJSWASMModule> | null = null;

function loadQuickJSModule(): Promise<QuickJSWASMModule> {
    if (!modulePromise) {
        modulePromise = newQuickJSWASMModuleFromVariant(RELEASE_SYNC).catch((error) => {
            modulePromise = null;
            throw error;
        });
    }
    return modulePromise;
}

function isBlobLike(value: unknown): value is Blob {
    return typeof Blob !== "undefined" && value instanceof Blob;
}

function isFormDataLike(value: unknown): value is FormData {
    return typeof FormData !== "undefined" && value instanceof FormData;
}

type BlobRegistry = Map<string, unknown>;

function registerBlob(registry: BlobRegistry, value: Blob): SandboxBlobRef {
    const id = `blob-${registry.size + 1}-${Math.random().toString(36).slice(2, 10)}`;
    registry.set(id, value);
    const file = value as File;
    return { __xhcyBlobRef: id, name: typeof file.name === "string" ? file.name : undefined, type: value.type || undefined, size: value.size };
}

function isBlobRef(value: unknown): value is SandboxBlobRef {
    return typeof value === "object" && value !== null && typeof (value as SandboxBlobRef).__xhcyBlobRef === "string";
}

function isFormDataData(value: unknown): value is SandboxFormDataData {
    return typeof value === "object" && value !== null && (value as SandboxFormDataData).__xhcyFormData === true;
}

/** Host value -> plain data tree that can be rebuilt inside the VM (Blob/File and FormData become descriptors). */
function toVmData(value: unknown, registry: BlobRegistry): unknown {
    if (isBlobLike(value)) return registerBlob(registry, value);
    if (isFormDataLike(value)) {
        const entries: [string, unknown][] = [];
        value.forEach((entryValue, name) => entries.push([name, toVmData(entryValue, registry)]));
        return { __xhcyFormData: true, entries } satisfies SandboxFormDataData;
    }
    if (Array.isArray(value)) return value.map((item) => toVmData(item, registry));
    if (typeof value === "object" && value !== null) {
        const proto = Object.getPrototypeOf(value) as unknown;
        if (proto !== Object.prototype && proto !== null) return value; // non-plain objects pass through; the handle builder degrades them to undefined fields it cannot read
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) out[key] = toVmData(entry, registry);
        return out;
    }
    return value;
}

/** Plain data tree -> QuickJS handle. Every intermediate handle is disposed after being attached to its parent. */
function dataToHandle(context: QuickJSContext, value: unknown): QuickJSHandle {
    if (value === undefined) return context.undefined;
    if (value === null) return context.null;
    if (typeof value === "string") return context.newString(value);
    if (typeof value === "number") return context.newNumber(value);
    if (typeof value === "boolean") return value ? context.true : context.false;
    if (Array.isArray(value)) {
        const array = context.newArray();
        value.forEach((item, index) => {
            const itemHandle = dataToHandle(context, item);
            context.setProp(array, index, itemHandle);
            itemHandle.dispose();
        });
        return array;
    }
    if (typeof value === "object") {
        const object = context.newObject();
        for (const [key, entry] of Object.entries(value)) {
            const entryHandle = dataToHandle(context, entry);
            context.setProp(object, key, entryHandle);
            entryHandle.dispose();
        }
        return object;
    }
    return context.undefined; // functions/symbols/bigints in host data are dropped, matching JSON-ish data semantics
}

const UNDEFINED_MARKER = "__xhcyUndefined";

/** Parsed VM serializer output -> host value: undefined markers restored, blob refs swapped for the real Blob/File. FormData descriptors stay descriptors (wire form). */
function fromVmData(value: unknown, registry: BlobRegistry): unknown {
    if (typeof value === "object" && value !== null) {
        const record = value as Record<string, unknown>;
        if (record[UNDEFINED_MARKER] === true) return undefined;
        if (isBlobRef(record)) {
            if (!registry.has(record.__xhcyBlobRef)) throw new Error(`sandbox returned an unknown blob reference: ${record.__xhcyBlobRef}`);
            return registry.get(record.__xhcyBlobRef);
        }
        if (isFormDataData(record)) {
            return { __xhcyFormData: true, entries: record.entries.map(([name, entry]) => [name, fromVmData(entry, registry)] as [string, unknown]) } satisfies SandboxFormDataData;
        }
        if (Array.isArray(value)) return value.map((item) => fromVmData(item, registry));
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(record)) out[key] = fromVmData(entry, registry);
        return out;
    }
    return value;
}

/**
 * Prelude evaluated inside the VM before the script: the serializer the host uses
 * to pull values out, a collecting FormData class, and the script-facing helpers
 * (http/request/poll/sleep/onDelta) built on the __xhcy* host functions.
 */
const SANDBOX_PRELUDE = `
globalThis.__xhcySerialize = (function () {
    function walk(value, seen) {
        if (value === undefined || typeof value === "function" || typeof value === "symbol") return { ${UNDEFINED_MARKER}: true };
        if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
        if (typeof value === "bigint") return String(value);
        if (value.__xhcyFormDataInstance === true) {
            return { __xhcyFormData: true, entries: value.__entries.map(function (pair) { return [pair[0], walk(pair[1], seen)]; }) };
        }
        if (seen.has(value)) throw new Error("sandbox value is not serializable (circular reference)");
        seen.add(value);
        var out;
        if (Array.isArray(value)) {
            out = value.map(function (item) { return walk(item, seen); });
        } else {
            out = {};
            Object.keys(value).forEach(function (key) { out[key] = walk(value[key], seen); });
        }
        seen.delete(value);
        return out;
    }
    return function (value) { return JSON.stringify(walk(value, new Set())); };
})();

globalThis.FormData = class FormData {
    constructor() {
        this.__xhcyFormDataInstance = true;
        this.__entries = [];
    }
    append(name, value) { this.__entries.push([String(name), value]); }
    set(name, value) {
        var key = String(name);
        this.__entries = this.__entries.filter(function (pair) { return pair[0] !== key; });
        this.__entries.push([key, value]);
    }
    get(name) {
        var key = String(name);
        for (var i = 0; i < this.__entries.length; i++) if (this.__entries[i][0] === key) return this.__entries[i][1];
        return null;
    }
    getAll(name) {
        var key = String(name);
        return this.__entries.filter(function (pair) { return pair[0] === key; }).map(function (pair) { return pair[1]; });
    }
    has(name) {
        var key = String(name);
        return this.__entries.some(function (pair) { return pair[0] === key; });
    }
    delete(name) {
        var key = String(name);
        this.__entries = this.__entries.filter(function (pair) { return pair[0] !== key; });
    }
    entries() { return this.__entries[Symbol.iterator](); }
};

globalThis.http = {
    url: function (path) { return __xhcyResolveUrl(path); },
    post: function (path, body, options) { return __xhcyHttp("post", path, body, options); },
    get: function (path, options) { return __xhcyHttp("get", path, undefined, options); },
};
globalThis.request = function (config) { return __xhcyRequest(config); };
globalThis.sleep = function (ms) { return __xhcySleep(ms); };
globalThis.onDelta = function (text) { __xhcyOnDelta(text == null ? "" : String(text)); };
globalThis.poll = async function (requestFn, extract, options) {
    var intervalMs = (options && options.intervalMs) != null ? options.intervalMs : 2500;
    var timeoutMs = (options && options.timeoutMs) != null ? options.timeoutMs : 300000;
    var deadline = Date.now() + timeoutMs;
    for (;;) {
        if (__xhcyIsAborted()) {
            var aborted = new Error("Aborted");
            aborted.name = "AbortError";
            throw aborted;
        }
        var result = extract(await requestFn());
        if (result !== null && result !== undefined && result !== false) return result;
        if (Date.now() >= deadline) throw new Error(__xhcyPollTimeoutMessage);
        await sleep(intervalMs);
    }
};

// --- fetch / FileReader shims -------------------------------------------------
// Built-in templates use exactly two host-only APIs: fetch(dataUrl).blob() to
// turn reference-image data URLs into FormData file parts, and FileReader
// readAsDataURL to inline Blob/File inputs. Both shims operate only on data the
// script already holds (data: URL strings, blob descriptors); any other URL
// scheme is rejected — network egress stays exclusively with http/request.

globalThis.__xhcyBase64ToBytes = function (base64) {
    var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var lookup = {};
    for (var i = 0; i < chars.length; i++) lookup[chars[i]] = i;
    var clean = String(base64).replace(/[^A-Za-z0-9+/=]/g, "");
    var padding = clean.slice(-2) === "==" ? 2 : clean.slice(-1) === "=" ? 1 : 0;
    var bytes = new Uint8Array(Math.floor((clean.length * 3) / 4) - padding);
    var p = 0;
    for (var j = 0; j < clean.length; j += 4) {
        var n = ((lookup[clean[j]] || 0) << 18) | ((lookup[clean[j + 1]] || 0) << 12) | ((lookup[clean[j + 2]] || 0) << 6) | (lookup[clean[j + 3]] || 0);
        if (p < bytes.length) bytes[p++] = (n >> 16) & 255;
        if (p < bytes.length) bytes[p++] = (n >> 8) & 255;
        if (p < bytes.length) bytes[p++] = n & 255;
    }
    return bytes;
};

function __xhcyMakeResponse(ref) {
    return {
        ok: true,
        status: 200,
        statusText: "OK",
        blob: function () { return Promise.resolve(ref); },
        arrayBuffer: async function () {
            var data = await __xhcyReadBlob(ref);
            return __xhcyBase64ToBytes(data.base64).buffer;
        },
    };
}

globalThis.fetch = function (input) {
    if (input && typeof input === "object" && typeof input.__xhcyBlobRef === "string") {
        return Promise.resolve(__xhcyMakeResponse(input));
    }
    var url = String(input);
    if (!/^data:/i.test(url)) {
        return Promise.reject(new Error("sandbox fetch only supports data: URLs; network requests must go through the http/request helpers (got: " + url.slice(0, 80) + ")"));
    }
    return __xhcyFetchDataUrl(url).then(function (ref) { return __xhcyMakeResponse(ref); });
};

globalThis.FileReader = class FileReader {
    constructor() {
        this.result = null;
        this.error = null;
        this.readyState = 0;
        this.onload = null;
        this.onerror = null;
        this.onloadend = null;
    }
    readAsDataURL(blob) { this.__xhcyRead(blob, true); }
    readAsArrayBuffer(blob) { this.__xhcyRead(blob, false); }
    __xhcyRead(blob, asDataUrl) {
        var self = this;
        self.readyState = 1;
        __xhcyReadBlob(blob).then(function (data) {
            self.result = asDataUrl
                ? "data:" + (data.type || "application/octet-stream") + ";base64," + data.base64
                : __xhcyBase64ToBytes(data.base64).buffer;
            self.readyState = 2;
            if (typeof self.onload === "function") self.onload({ type: "load", target: self });
            if (typeof self.onloadend === "function") self.onloadend({ type: "loadend", target: self });
        }, function (error) {
            self.error = error;
            self.readyState = 2;
            if (typeof self.onerror === "function") self.onerror({ type: "error", target: self });
            if (typeof self.onloadend === "function") self.onloadend({ type: "loadend", target: self });
        });
    }
};
globalThis.FileReader.EMPTY = 0;
globalThis.FileReader.LOADING = 1;
globalThis.FileReader.DONE = 2;
`;

/** Error text shared by the prelude fetch shim and the host decoder below — one wording, enforced host-side. */
export function sandboxFetchSchemeError(url: string): Error {
    return new Error(`sandbox fetch only supports data: URLs; network requests must go through the http/request helpers (got: ${url.slice(0, 80)})`);
}

/**
 * Decode a data: URL into a real Blob, in the sandbox host process (worker or
 * test runtime) where Blob/atob exist. Anything that is not a well-formed data:
 * URL throws the scheme error — this is the enforcement point behind the fetch
 * shim, so the shim can never be used as a network side channel.
 */
export function dataUrlToBlob(url: string): Blob {
    const match = /^data:([^,]*),([\s\S]*)$/.exec(url);
    if (!match) throw sandboxFetchSchemeError(url);
    const [, metadata, payload] = match;
    const type = metadata.split(";")[0] || "text/plain";
    let bytes: Uint8Array;
    if (/;base64/i.test(metadata)) {
        let binary: string;
        try {
            binary = atob(payload.replace(/\s/g, ""));
        } catch {
            throw new Error("sandbox fetch: malformed base64 payload in data: URL");
        }
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    } else {
        bytes = new TextEncoder().encode(decodeURIComponent(payload));
    }
    return new Blob([bytes as BlobPart], { type });
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = "";
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    return btoa(binary);
}

function errorFromDump(dumped: unknown): Error {
    if (typeof dumped === "object" && dumped !== null) {
        const record = dumped as { name?: unknown; message?: unknown };
        const error = new Error(typeof record.message === "string" ? record.message : String(dumped));
        if (typeof record.name === "string" && record.name) error.name = record.name;
        return error;
    }
    return new Error(String(dumped));
}

/**
 * Run one model-plugin script inside a fresh QuickJS runtime.
 * Resolves with the script's return value (blob refs already swapped back to the
 * real Blob/File values, undefined stays undefined). Rejects with an Error whose
 * name/message carry the script's original error text — nothing is swallowed.
 */
export async function runScriptInQuickJS(args: SandboxRunArgs, bridge: SandboxBridge): Promise<unknown> {
    const QuickJS = await loadQuickJSModule();
    const runtime = QuickJS.newRuntime();
    runtime.setMemoryLimit(PLUGIN_SANDBOX_MEMORY_LIMIT_BYTES);
    runtime.setMaxStackSize(PLUGIN_SANDBOX_MAX_STACK_BYTES);
    runtime.setInterruptHandler(() => bridge.shouldInterrupt?.() === true);
    const context = runtime.newContext();
    const registry: BlobRegistry = new Map();

    const serializeOut = (handle: QuickJSHandle): unknown => {
        const serializer = context.getProp(context.global, "__xhcySerialize");
        try {
            const jsonHandle = context.callFunction(serializer, context.undefined, handle);
            if ("error" in jsonHandle) throw errorFromDump(jsonHandle.error ? context.dump(jsonHandle.error) : "sandbox serialization failed");
            try {
                return fromVmData(JSON.parse(context.getString(jsonHandle.value)), registry);
            } finally {
                jsonHandle.value.dispose();
            }
        } finally {
            serializer.dispose();
        }
    };

    let vmDisposed = false;
    const newAsyncHostFunction = (fn: (callArgs: QuickJSHandle[]) => Promise<unknown>) => {
        return context.newFunction("__xhcyAsyncHost", (...callArgs: QuickJSHandle[]) => {
            const deferred = context.newPromise();
            fn(callArgs).then(
                (value) => {
                    if (vmDisposed) return; // late RPC reply after teardown (e.g. fire-and-forget call): nowhere to deliver it
                    const handle = dataToHandle(context, toVmData(value, registry));
                    deferred.resolve(handle);
                    handle.dispose();
                },
                (error: unknown) => {
                    if (vmDisposed) return;
                    const errorHandle = context.newError(error instanceof Error ? error.message : String(error));
                    deferred.reject(errorHandle);
                    errorHandle.dispose();
                },
            );
            deferred.settled.then(() => {
                try {
                    runtime.executePendingJobs();
                } catch {
                    // A failed job surfaces through the script promise state instead.
                }
            });
            return deferred.handle;
        });
    };

    const setGlobalFunction = (name: string, handle: QuickJSHandle) => {
        context.setProp(context.global, name, handle);
        handle.dispose();
    };

    try {
        setGlobalFunction(
            "__xhcyHttp",
            newAsyncHostFunction(async ([methodHandle, pathHandle, bodyHandle, optionsHandle]) => {
                const method = context.getString(methodHandle) as "get" | "post";
                const path = context.getString(pathHandle);
                const body = context.typeof(bodyHandle) === "undefined" ? undefined : serializeOut(bodyHandle);
                const options = context.typeof(optionsHandle) === "undefined" ? undefined : (serializeOut(optionsHandle) as PluginHttpOptions);
                return bridge.rpc({ kind: "http", method, path, body, options });
            }),
        );
        setGlobalFunction(
            "__xhcyRequest",
            newAsyncHostFunction(async ([configHandle]) => {
                const config = serializeOut(configHandle) as Record<string, unknown>;
                return bridge.rpc({ kind: "request", config });
            }),
        );
        setGlobalFunction(
            "__xhcySleep",
            newAsyncHostFunction(async ([msHandle]) => {
                const ms = Math.max(0, context.getNumber(msHandle) || 0);
                await new Promise((resolve) => setTimeout(resolve, ms));
                return undefined;
            }),
        );
        setGlobalFunction(
            "__xhcyFetchDataUrl",
            newAsyncHostFunction(async ([urlHandle]) => dataUrlToBlob(context.getString(urlHandle))),
        );
        setGlobalFunction(
            "__xhcyReadBlob",
            newAsyncHostFunction(async ([blobHandle]) => {
                // serializeOut resolves a blob descriptor back to the real Blob/File.
                const value = serializeOut(blobHandle);
                if (!isBlobLike(value)) throw new Error("sandbox FileReader/fetch expected a Blob or File value");
                const bytes = new Uint8Array(await value.arrayBuffer());
                return { type: value.type || "", base64: bytesToBase64(bytes) };
            }),
        );
        setGlobalFunction(
            "__xhcyOnDelta",
            context.newFunction("__xhcyOnDelta", (textHandle) => {
                bridge.onDelta?.(context.typeof(textHandle) === "string" ? context.getString(textHandle) : String(context.dump(textHandle) ?? ""));
                return context.undefined;
            }),
        );
        setGlobalFunction(
            "__xhcyResolveUrl",
            context.newFunction("__xhcyResolveUrl", (pathHandle) => context.newString(bridge.resolveUrl(context.getString(pathHandle)))),
        );
        setGlobalFunction(
            "__xhcyIsAborted",
            context.newFunction("__xhcyIsAborted", () => (bridge.isAborted?.() ? context.true : context.false)),
        );
        const pollTimeoutHandle = context.newString(bridge.pollTimeoutMessage ?? DEFAULT_POLL_TIMEOUT_MESSAGE);
        context.setProp(context.global, "__xhcyPollTimeoutMessage", pollTimeoutHandle);
        pollTimeoutHandle.dispose();

        const prelude = context.evalCode(SANDBOX_PRELUDE, "model-plugin-sandbox-prelude.js");
        if ("error" in prelude) throw errorFromDump(prelude.error ? context.dump(prelude.error) : "sandbox prelude failed");
        prelude.value.dispose();

        // Data locals — same names and defaults as runModelPlugin's parameters.
        const locals: Record<string, unknown> = {
            prompt: args.prompt || "",
            images: args.images || [],
            videos: args.videos || [],
            audios: args.audios || [],
            messages: args.messages || [],
            params: args.params || {},
            model: args.model,
            baseUrl: args.baseUrl,
            apiKey: args.apiKey,
            systemPrompt: args.systemPrompt || "",
            reasoningEffort: args.reasoningEffort,
        };
        for (const [name, value] of Object.entries(locals)) {
            const handle = dataToHandle(context, toVmData(value, registry));
            context.setProp(context.global, name, handle);
            handle.dispose();
        }
        // `signal` mirrors the page-realm shape; aborts are enforced by the client
        // terminating the worker, so inside the VM this is a read-only view.
        const signalObject = context.newObject();
        context.setProp(signalObject, "aborted", bridge.isAborted?.() ? context.true : context.false);
        const noop = context.newFunction("__xhcyNoop", () => context.undefined);
        context.setProp(signalObject, "addEventListener", noop);
        context.setProp(signalObject, "removeEventListener", noop);
        noop.dispose();
        context.setProp(context.global, "signal", signalObject);
        signalObject.dispose();

        const evaluated = context.evalCode(`(async () => {\n${args.script}\n})()`, "model-plugin-script.js");
        if ("error" in evaluated) throw errorFromDump(evaluated.error ? context.dump(evaluated.error) : "sandbox evaluation failed");
        const promiseHandle = evaluated.value;
        try {
            let state = context.getPromiseState(promiseHandle);
            while (state.type === "pending") {
                const jobs = runtime.executePendingJobs();
                if ("error" in jobs && jobs.error) throw errorFromDump(context.dump(jobs.error));
                await new Promise((resolve) => setTimeout(resolve, 0));
                state = context.getPromiseState(promiseHandle);
            }
            if (state.type === "rejected") {
                const dumped = context.dump(state.error);
                state.error.dispose();
                throw errorFromDump(dumped);
            }
            const resultHandle = state.value;
            try {
                return context.typeof(resultHandle) === "undefined" ? undefined : serializeOut(resultHandle);
            } finally {
                resultHandle.dispose();
            }
        } finally {
            promiseHandle.dispose();
        }
    } finally {
        vmDisposed = true;
        // Teardown must never mask the run's own result or error: this WASM build
        // aborts on JS_FreeRuntime if a rejected run left GC objects behind, and
        // that abort is a disposal artifact, not a script failure.
        try {
            context.dispose();
            runtime.dispose();
        } catch {
            // Disposal failure only — the run outcome above already decided.
        }
    }
}
