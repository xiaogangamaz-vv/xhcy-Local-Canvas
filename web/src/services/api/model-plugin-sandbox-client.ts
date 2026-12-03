import { PLUGIN_API_KEY_PLACEHOLDER, type PluginHttp, type RunPluginArgs } from "./model-plugin";
import type { SandboxFormDataData, SandboxRpcCall } from "./model-plugin-sandbox";
import type { SandboxWorkerRunPayload } from "./model-plugin-worker";

/**
 * Main-thread client for the model-plugin QuickJS sandbox (plugin security line,
 * batch 2). Spawns the sandbox worker, forwards the script run, executes the
 * script's http/request RPCs through the caller's egress helpers (deps — in
 * practice createPluginEgress from model-plugin.ts, so placeholder substitution
 * and same-origin gating apply exactly as in the page-realm runner), forwards
 * onDelta, and terminates the worker on abort.
 *
 * Failure contract: if the Worker cannot be constructed or loaded, this throws
 * an error stating the sandbox is unavailable — it NEVER falls back to running
 * the script in the page realm.
 */

export type SandboxClientDeps = {
    http: PluginHttp;
    request: (config: Record<string, unknown> & { url: string }) => Promise<unknown>;
    /** normalizeLocalProxyUrl(proxyUrl) when the local proxy is enabled, else null/undefined. Forwarded to the worker's URL resolver. */
    localProxyBase?: string | null;
};

type WorkerOutgoing =
    | { type: "rpc"; id: string; rpcId: string; call: SandboxRpcCall }
    | { type: "delta"; id: string; text: string }
    | { type: "result"; id: string; value: unknown }
    | { type: "error"; id: string; name: string; message: string };

function isFormDataData(value: unknown): value is SandboxFormDataData {
    return typeof value === "object" && value !== null && (value as SandboxFormDataData).__xhcyFormData === true;
}

/** Rebuild real host values from sandbox wire data: FormData descriptors become real FormData (Blob/File entries are already real values by then). */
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

function abortError(): DOMException {
    return new DOMException("Aborted", "AbortError");
}

export async function runModelPluginInSandbox<T = unknown>(args: RunPluginArgs, deps: SandboxClientDeps): Promise<T> {
    if (args.signal?.aborted) throw abortError();

    let worker: Worker;
    try {
        worker = new Worker(new URL("./model-plugin-worker.ts", import.meta.url), { type: "module" });
    } catch (error) {
        throw new Error(`模型调用脚本沙箱不可用：无法创建沙箱 Worker（${error instanceof Error ? error.message : String(error)}）`);
    }

    const { config } = args;
    const payload: SandboxWorkerRunPayload = {
        script: args.script,
        prompt: args.prompt,
        images: args.images,
        videos: args.videos,
        audios: args.audios,
        messages: args.messages,
        params: args.params,
        model: config.model,
        baseUrl: config.baseUrl,
        apiKey: PLUGIN_API_KEY_PLACEHOLDER,
        systemPrompt: config.systemPrompt,
        reasoningEffort: config.reasoningEffort,
        localProxyBase: deps.localProxyBase ?? null,
    };

    return await new Promise<T>((resolve, reject) => {
        let settled = false;
        const finish = (settle: () => void) => {
            if (settled) return;
            settled = true;
            args.signal?.removeEventListener("abort", onAbort);
            worker.terminate();
            settle();
        };
        const onAbort = () => {
            try {
                worker.postMessage({ type: "abort" });
            } catch {
                // Worker may already be gone; terminate below is the real stop.
            }
            finish(() => reject(abortError()));
        };
        args.signal?.addEventListener("abort", onAbort, { once: true });

        worker.onerror = (event) => {
            finish(() => reject(new Error(`模型调用脚本沙箱不可用：沙箱 Worker 加载或运行失败（${event.message || "unknown error"}）`)));
        };
        worker.onmessage = (event: MessageEvent<WorkerOutgoing>) => {
            const message = event.data;
            if (message.type === "delta") {
                args.onDelta?.(message.text);
                return;
            }
            if (message.type === "result") {
                finish(() => resolve(message.value as T));
                return;
            }
            if (message.type === "error") {
                finish(() => {
                    if (message.name === "AbortError") {
                        reject(abortError());
                        return;
                    }
                    const error = new Error(message.message);
                    error.name = message.name || "Error";
                    reject(error);
                });
                return;
            }
            if (message.type === "rpc") {
                void executeRpc(message.rpcId, message.call);
            }
        };

        const executeRpc = async (rpcId: string, call: SandboxRpcCall) => {
            try {
                let value: unknown;
                if (call.kind === "http") {
                    value =
                        call.method === "post"
                            ? await deps.http.post(call.path, rehydrate(call.body), call.options)
                            : await deps.http.get(call.path, call.options);
                } else {
                    const configRecord = rehydrate(call.config) as Record<string, unknown> & { url: string };
                    value = await deps.request(configRecord);
                }
                if (!settled) worker.postMessage({ type: "rpc-result", rpcId, ok: true, value });
            } catch (error) {
                if (settled) return;
                const record = error as { name?: unknown };
                worker.postMessage({
                    type: "rpc-result",
                    rpcId,
                    ok: false,
                    error: {
                        name: typeof record?.name === "string" ? record.name : "Error",
                        message: error instanceof Error ? error.message : String(error),
                    },
                });
            }
        };

        try {
            worker.postMessage({ type: "run", id: "run-1", payload });
        } catch (error) {
            finish(() => reject(new Error(`模型调用脚本沙箱不可用：无法向沙箱 Worker 投递脚本（${error instanceof Error ? error.message : String(error)}）`)));
        }
    });
}
