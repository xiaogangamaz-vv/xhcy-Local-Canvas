export type ComfyHealthResult = {
    ok: boolean;
    message: string;
    hasEcommerceSkill?: boolean;
    hasXhcyai?: boolean;
    corsBlocked?: boolean;
};

export type ComfyExecutionEvent = {
    type: "status" | "executing" | "progress" | "done" | "error";
    nodeId?: string;
    message: string;
    progress?: number;
};

export type ComfyPromptResult = {
    promptId: string;
    outputs: Record<string, Record<string, unknown>>;
};

function normalizeBaseUrl(url: string): string {
    return (url || "http://127.0.0.1:8198").trim().replace(/\/+$/, "");
}

function toWsUrl(baseUrl: string, clientId: string): string {
    const clean = normalizeBaseUrl(baseUrl);
    const wsBase = clean.replace(/^http:\/\//i, "ws://").replace(/^https:\/\//i, "wss://");
    return `${wsBase}/ws?clientId=${encodeURIComponent(clientId)}`;
}

export function buildViewImageUrl(baseUrl: string, filename: string, subfolder = "", type = "output"): string {
    const clean = normalizeBaseUrl(baseUrl);
    const params = new URLSearchParams({ filename, subfolder, type });
    return `${clean}/view?${params.toString()}`;
}

// 跨域被拦时浏览器只会抛一个笼统的网络错误，用它再确认一次"机器是活着的"：
// no-cors 请求拿不到响应内容，但能成功返回就说明端口通了、只是没允许跨域。
async function probeReachable(baseUrl: string): Promise<boolean> {
    try {
        await fetch(`${baseUrl}/system_stats`, { mode: "no-cors", cache: "no-store" });
        return true;
    } catch {
        return false;
    }
}

// 本机常见情况是同时开着两套 ComfyUI（例如 8188 桌面版 / 8198 绘世版）。
// 当前这套缺节点时顺手探一下 8198，直接把"该用哪个端口"说清楚，省得来回猜。
async function suggestAlternativePort(baseUrl: string, alternativePort = "8198"): Promise<string> {
    if (baseUrl.includes(`:${alternativePort}`)) return "";
    const alt = baseUrl.replace(/:\d+$/, `:${alternativePort}`);
    if (alt === baseUrl) return "";
    try {
        const res = await fetch(`${alt}/object_info/EcommerceMainImagePlanPrepare`, { cache: "no-store" });
        if (!res.ok) return "";
        const json = (await res.json()) as Record<string, unknown>;
        return json?.EcommerceMainImagePlanPrepare ? `。检测到 ${alt} 那套有电商技能，把地址改成它` : "";
    } catch {
        return "";
    }
}

export async function checkComfyHealth(baseUrl: string): Promise<ComfyHealthResult> {
    const clean = normalizeBaseUrl(baseUrl);
    try {
        const res = await fetch(`${clean}/system_stats`, { cache: "no-store" });
        if (!res.ok) {
            return { ok: false, message: `ComfyUI 返回状态 ${res.status}` };
        }
        // Check if EcommerceSkill and xhcyai nodes are loaded
        let hasEcommerceSkill = false;
        let hasXhcyai = false;
        try {
            const infoRes = await fetch(`${clean}/object_info/EcommerceMainImagePlanPrepare`, { cache: "no-store" });
            if (infoRes.ok) {
                const infoJson = (await infoRes.json()) as Record<string, unknown>;
                hasEcommerceSkill = Boolean(infoJson?.EcommerceMainImagePlanPrepare);
            }
            const xhcyRes = await fetch(`${clean}/object_info/xhcy_chat`, { cache: "no-store" });
            if (xhcyRes.ok) {
                const xhcyJson = (await xhcyRes.json()) as Record<string, unknown>;
                hasXhcyai = Boolean(xhcyJson?.xhcy_chat);
            }
        } catch {
            // ignore object_info errors
        }
        const missing: string[] = [];
        if (!hasEcommerceSkill) missing.push("缺 ComfyUI-EcommerceSkill（策划/审阅节点不在）");
        if (!hasXhcyai) missing.push("缺 comfyui-xhcyai（对话/出图节点不在）");
        let hint = "";
        // 常见情况：本机同时开着两套 ComfyUI，电商技能装在另一套上。
        if (missing.length) hint = await suggestAlternativePort(clean);
        return {
            ok: true,
            message: missing.length ? `已连上，但这套 ComfyUI ${missing.join("；")}${hint}` : "ComfyUI 已连接，电商技能节点齐全",
            hasEcommerceSkill,
            hasXhcyai,
        };
    } catch (err) {
        if (await probeReachable(clean)) {
            return {
                ok: false,
                corsBlocked: true,
                message: `ComfyUI 在线，但没允许网页跨域访问（${clean}）。请给 ComfyUI 启动参数加 --enable-cors-header * 后重启。`,
            };
        }
        return {
            ok: false,
            message: `连不上 ComfyUI（${clean}）。请确认这套服务已启动、端口没写错。详情: ${err instanceof Error ? err.message : String(err)}`,
        };
    }
}

export async function uploadDataUrlToComfy(baseUrl: string, dataUrl: string, filename = "upload.png"): Promise<string> {
    const clean = normalizeBaseUrl(baseUrl);
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const formData = new FormData();
    formData.append("image", blob, filename);
    formData.append("overwrite", "true");

    const uploadRes = await fetch(`${clean}/upload/image`, {
        method: "POST",
        body: formData,
    });
    if (!uploadRes.ok) {
        throw new Error(`上传图片到 ComfyUI 失败 (${uploadRes.status})`);
    }
    const data = (await uploadRes.json()) as { name?: string };
    if (!data?.name) {
        throw new Error("ComfyUI 未返回上传文件名");
    }
    return data.name;
}

export async function executeComfyPrompt(
    baseUrl: string,
    promptGraph: Record<string, unknown>,
    onEvent?: (evt: ComfyExecutionEvent) => void,
    signal?: AbortSignal,
): Promise<ComfyPromptResult> {
    const clean = normalizeBaseUrl(baseUrl);
    const clientId = `ic-ecom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    return new Promise<ComfyPromptResult>((resolve, reject) => {
        let settled = false;
        let promptId = "";
        let ws: WebSocket | null = null;

        const cleanup = () => {
            if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
                try {
                    ws.close();
                } catch {
                    // ignore
                }
            }
        };

        if (signal) {
            signal.addEventListener("abort", () => {
                if (!settled) {
                    settled = true;
                    cleanup();
                    reject(new Error("用户取消执行"));
                }
            });
        }

        const finishFromHistory = async (pid: string) => {
            try {
                const histRes = await fetch(`${clean}/history/${encodeURIComponent(pid)}`, { cache: "no-store" });
                if (!histRes.ok) {
                    throw new Error(`获取执行历史失败 (${histRes.status})`);
                }
                const histJson = (await histRes.json()) as Record<string, { outputs?: Record<string, Record<string, unknown>> }>;
                const entry = histJson?.[pid];
                if (!settled) {
                    settled = true;
                    cleanup();
                    onEvent?.({ type: "done", message: "执行完成", progress: 100 });
                    resolve({ promptId: pid, outputs: entry?.outputs || {} });
                }
            } catch (err) {
                if (!settled) {
                    settled = true;
                    cleanup();
                    reject(err instanceof Error ? err : new Error(String(err)));
                }
            }
        };

        try {
            ws = new WebSocket(toWsUrl(clean, clientId));
        } catch (err) {
            reject(new Error(`WebSocket 连接失败: ${err instanceof Error ? err.message : String(err)}`));
            return;
        }

        ws.onopen = async () => {
            onEvent?.({ type: "status", message: "已连接 ComfyUI，正在提交队列...", progress: 5 });
            try {
                const res = await fetch(`${clean}/prompt`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ client_id: clientId, prompt: promptGraph }),
                });
                const payload = (await res.json().catch(() => ({}))) as {
                    prompt_id?: string;
                    error?: { message?: string; details?: string };
                    node_errors?: Record<string, unknown>;
                };
                if (!res.ok || !payload?.prompt_id) {
                    const errDetail = payload?.error?.message || JSON.stringify(payload?.node_errors || payload);
                    throw new Error(`ComfyUI 拒绝执行: ${errDetail}`);
                }
                promptId = payload.prompt_id;
                onEvent?.({ type: "status", message: `任务已排队 (${promptId.slice(0, 8)})`, progress: 10 });
            } catch (err) {
                if (!settled) {
                    settled = true;
                    cleanup();
                    reject(err instanceof Error ? err : new Error(String(err)));
                }
            }
        };

        ws.onmessage = (event) => {
            if (settled || typeof event.data !== "string") return;
            try {
                const msg = JSON.parse(event.data) as {
                    type: string;
                    data?: {
                        prompt_id?: string;
                        node?: string | null;
                        value?: number;
                        max?: number;
                        exception_message?: string;
                        node_type?: string;
                    };
                };
                const d = msg.data || {};
                if (d.prompt_id && promptId && d.prompt_id !== promptId) return;

                if (msg.type === "executing") {
                    if (d.node === null) {
                        // Graph finished!
                        if (promptId) void finishFromHistory(promptId);
                    } else {
                        onEvent?.({
                            type: "executing",
                            nodeId: d.node || undefined,
                            message: `正在执行节点 #${d.node}...`,
                        });
                    }
                } else if (msg.type === "progress" && typeof d.value === "number" && typeof d.max === "number" && d.max > 0) {
                    const pct = Math.round((d.value / d.max) * 100);
                    onEvent?.({
                        type: "progress",
                        progress: pct,
                        message: `采样进度 ${pct}% (${d.value}/${d.max})`,
                    });
                } else if (msg.type === "execution_error") {
                    const errMsg = d.exception_message || "节点执行出错";
                    settled = true;
                    cleanup();
                    onEvent?.({ type: "error", message: errMsg });
                    reject(new Error(`[节点 ${d.node_type || d.node || ""}] ${errMsg}`));
                }
            } catch {
                // ignore non-json frames
            }
        };

        ws.onerror = () => {
            if (!settled) {
                settled = true;
                cleanup();
                reject(new Error("ComfyUI WebSocket 连接异常中断"));
            }
        };
    });
}
