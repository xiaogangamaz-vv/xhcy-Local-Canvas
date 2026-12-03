import { createPluginUrlResolver, runScriptInQuickJS, type SandboxRpcCall } from "./model-plugin-sandbox";

/**
 * Worker entry for the model-plugin QuickJS sandbox (plugin security line, batch 2).
 * Loaded as a Vite module worker by model-plugin-sandbox-client.ts. Protocol:
 *
 *   in   { type: "run", id, payload: SandboxWorkerRunPayload }
 *   in   { type: "rpc-result", rpcId, ok: true, value } | { type: "rpc-result", rpcId, ok: false, error: { name, message } }
 *   in   { type: "abort" }                       — advisory; the client terminates the worker right after
 *   out  { type: "rpc", id, rpcId, call }        — http/request RPC for the host to execute via the egress gate
 *   out  { type: "delta", id, text }             — onDelta forwarding
 *   out  { type: "result", id, value }           — final script result (blob refs already resolved to real Blob/File)
 *   out  { type: "error", id, name, message }    — script/host failure, original error text preserved
 *
 * The worker itself is trusted host code, but the channel API key never enters
 * it: the payload carries only the placeholder, and every request the script
 * makes leaves as an RPC description for the main thread's egress helpers.
 */

export type SandboxWorkerRunPayload = {
    script: string;
    prompt?: string;
    images?: string[];
    videos?: unknown[];
    audios?: unknown[];
    messages?: unknown[];
    params?: Record<string, unknown>;
    model: string;
    baseUrl: string;
    apiKey: string;
    systemPrompt?: string;
    reasoningEffort?: string;
    /** normalizeLocalProxyUrl(proxyUrl) when the local proxy is enabled, else null — see createPluginUrlResolver. */
    localProxyBase?: string | null;
};

type RunMessage = { type: "run"; id: string; payload: SandboxWorkerRunPayload };
type RpcResultMessage = { type: "rpc-result"; rpcId: string; ok: boolean; value?: unknown; error?: { name?: string; message?: string } };
type AbortMessage = { type: "abort" };
type IncomingMessage = RunMessage | RpcResultMessage | AbortMessage;

// Minimal worker-scope typing kept local so this file adds no lib requirements
// beyond the project's DOM lib (the tsconfig has no "webworker" lib).
type WorkerScope = {
    onmessage: ((event: { data: IncomingMessage }) => void) | null;
    postMessage: (message: unknown) => void;
};
const scope = self as unknown as WorkerScope;

let aborted = false;
const pendingRpc = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
let rpcSequence = 0;

scope.onmessage = (event) => {
    const message = event.data;
    if (message.type === "abort") {
        aborted = true;
        return;
    }
    if (message.type === "rpc-result") {
        const pending = pendingRpc.get(message.rpcId);
        if (!pending) return;
        pendingRpc.delete(message.rpcId);
        if (message.ok) {
            pending.resolve(message.value);
        } else {
            const error = new Error(message.error?.message || "plugin RPC failed");
            if (message.error?.name) error.name = message.error.name;
            pending.reject(error);
        }
        return;
    }
    if (message.type === "run") {
        void runOne(message.id, message.payload);
    }
};

async function runOne(id: string, payload: SandboxWorkerRunPayload) {
    aborted = false;
    try {
        const value = await runScriptInQuickJS(payload, {
            resolveUrl: createPluginUrlResolver(payload.baseUrl, payload.localProxyBase),
            isAborted: () => aborted,
            onDelta: (text) => scope.postMessage({ type: "delta", id, text }),
            rpc: (call: SandboxRpcCall) => {
                const rpcId = `rpc-${++rpcSequence}`;
                return new Promise<unknown>((resolve, reject) => {
                    pendingRpc.set(rpcId, { resolve, reject });
                    scope.postMessage({ type: "rpc", id, rpcId, call });
                });
            },
        });
        scope.postMessage({ type: "result", id, value });
    } catch (error) {
        const record = error as { name?: unknown; message?: unknown };
        scope.postMessage({
            type: "error",
            id,
            name: typeof record?.name === "string" ? record.name : "Error",
            message: error instanceof Error ? error.message : String(error),
        });
    }
}
