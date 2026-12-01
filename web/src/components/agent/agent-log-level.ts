/** 运行日志的等级判定（纯函数，与视图组件解耦以便单测）。 */

export type AgentLogLevel = "error" | "warning" | "info";

/** 条目自带 level 字段时的声明等级（Codex 等结构化日志）。 */
export function declaredLogLevel(value: unknown): AgentLogLevel | "" {
    if (!value || typeof value !== "object" || Array.isArray(value)) return "";
    const level = String((value as Record<string, unknown>).level || "").toLowerCase();
    if (["error", "fatal"].includes(level)) return "error";
    if (["warn", "warning"].includes(level)) return "warning";
    if (["info", "debug", "trace"].includes(level)) return "info";
    return "";
}

/**
 * 工具回执的等级：回执 JSON 恒带 "failed": [] 字段，成功回执也会被关键词正则里的 \bfailed\b 误命中，
 * 所以带 failed 数组 / ok 字段的结构化回执按字段本身判定，不走关键词扫描。
 * 返回 "" 表示不是回执形态，交给后续判定。
 */
export function receiptLogLevel(value: unknown): AgentLogLevel | "" {
    if (!value || typeof value !== "object" || Array.isArray(value)) return "";
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.failed)) return record.failed.length > 0 ? "error" : "info";
    if (typeof record.ok === "boolean") return record.ok ? "info" : "error";
    return "";
}

/**
 * 等级判定顺序：mcp.startup 的 status → 条目自声明 level → 工具回执字段 → 关键词正则兜底。
 * fallbackText 是标题 + 正文 + 原文拼成的扫描文本（仅关键词兜底时用）。
 */
export function resolveLogLevel(entries: unknown[], fallbackText: string): AgentLogLevel {
    const structured = entries.find((value) => value && typeof value === "object" && !Array.isArray(value)) as Record<string, unknown> | undefined;
    if (structured?.type === "mcp.startup") {
        if (structured.status === "failed") return "error";
        if (structured.status === "cancelled") return "warning";
        return "info";
    }
    const declared = entries.map(declaredLogLevel).filter(Boolean);
    if (declared.includes("error")) return "error";
    if (declared.includes("warning")) return "warning";
    if (declared.includes("info")) return "info";
    const receipt = entries.map(receiptLogLevel).find(Boolean);
    if (receipt) return receipt;
    if (/错误|失败|异常|中断|断开|拒绝|\berror\b|\bfailed\b|\bfatal\b|exception/i.test(fallbackText)) return "error";
    if (/警告|重试|未找到|不可用|\bwarn(?:ing)?\b|deprecated|missing|unavailable/i.test(fallbackText)) return "warning";
    return "info";
}
