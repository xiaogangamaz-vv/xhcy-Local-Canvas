import axios from "axios";

import i18n from "@/i18n";

export type ApiParams = Record<string, string | string[] | number | number[] | undefined>;

const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

/**
 * 从上游响应体里读人类可读的错误原文（image/audio/video 三条生成路径共用一份，不许再各写一份）：
 * msg → message → error（字符串或 {message}）→ detail；字符串体支持序列化 JSON 与 HTML 错误页识别，
 * 空对象视为无可用原文。
 */
export function readApiErrorMessage(value: unknown): string {
    if (!value) return "";
    if (typeof value === "string") {
        // The value may be serialized JSON, such as error.message, or a plain-text error.
        try {
            const parsed = JSON.parse(value);
            const inner = readApiErrorMessage(parsed) || value;
            // Treat an empty parsed object such as "{}" as having no useful message.
            if (inner === value && typeof parsed === "object" && Object.keys(parsed).length === 0) return "";
            return inner;
        } catch {
            // Detect HTML error pages.
            if (/<[a-z][\s\S]*>/i.test(value)) return apiText("htmlError", { preview: `${value.slice(0, 80)}...` });
            return value;
        }
    }
    if (typeof value !== "object") return "";
    const payload = value as { msg?: unknown; message?: unknown; error?: unknown; detail?: unknown };
    // error may be a string or an object containing a message.
    const errorMsg =
        typeof payload.error === "string"
            ? payload.error
            : (payload.error as { message?: unknown })?.message;
    return (
        readApiErrorMessage(payload.msg) ||
        readApiErrorMessage(payload.message) ||
        readApiErrorMessage(errorMsg) ||
        readApiErrorMessage(payload.detail) ||
        ""
    );
}

/** 正文没有可用原文时，按 HTTP 状态映射统一文案。 */
export function readStatusError(status: number | undefined, fallback: string) {
    if (status === 401 || status === 403) return apiText("authenticationFailed");
    if (status === 429) return apiText("rateLimited");
    if (status === 404) return apiText("notFound");
    if (status === 502) return apiText("badGateway");
    if (status === 503) return apiText("serviceBusy");
    return status ? apiText("httpFailed", { status }) : fallback;
}

/**
 * 把一次请求失败归一成给用户看的文案（节点生成与 Agent 路径同口径）：
 * 取消 → requestCanceled；axios 超时且调用方声明了 timeoutMessageKey → 对应超时文案；
 * 网络层失败（axios ERR_NETWORK、fetch TypeError——与 image-platform-compat 的
 * isNetworkLayerFailure 同口径）→ networkUnreachable；其余优先上游正文原文，
 * 再按状态映射，最后回退调用方兜底或 Error 自身 message。
 */
export function readAxiosError(error: unknown, fallback: string, options?: { timeoutMessageKey?: string }) {
    if (axios.isCancel(error)) return apiText("requestCanceled");
    if (axios.isAxiosError(error)) {
        if (options?.timeoutMessageKey && (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT")) return apiText(options.timeoutMessageKey);
        if (!error.response && error.code === "ERR_NETWORK") return apiText("networkUnreachable");
        const responseData = error.response?.data;
        // Prefer the API error from the response body.
        const apiMsg = readApiErrorMessage(responseData);
        if (apiMsg) return apiMsg;
        // Infer the error from the HTTP status when the response body has no usable message.
        const statusMsg = readStatusError(error.response?.status, fallback);
        if (statusMsg) return statusMsg;
        // Fall back to Axios's own error message.
        return error.message || fallback;
    }
    if (error instanceof DOMException && error.name === "AbortError") return apiText("requestCanceled");
    // fetch 的网络层失败统一是 TypeError（Failed to fetch / Load failed），不许把英文原文漏给用户。
    if (error instanceof TypeError) return apiText("networkUnreachable");
    return error instanceof Error ? readApiErrorMessage(error.message) || error.message : fallback;
}

export function compactApiParams(params: ApiParams) {
    return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== "" && value !== undefined && (!Array.isArray(value) || value.length > 0))) as ApiParams;
}

export function serializeApiParams(params?: ApiParams) {
    const queryParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params || {})) {
        if (value === undefined) continue;
        if (Array.isArray(value)) value.forEach((item) => queryParams.append(key, String(item)));
        else queryParams.set(key, String(value));
    }
    return queryParams;
}
