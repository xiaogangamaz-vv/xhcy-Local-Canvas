import type { NativeMessage, StructuredStateKind } from "./native-history.js";

/**
 * 结构化状态的压缩豁免登记点（AG-3 WP3.3）：计划（plan）、保真清单（fidelity-checklist）、
 * 未决确认（pending-confirmation）这三类消息是「状态不是聊天」——历史降级/摘要化时必须原文保留，
 * 不许被摘要模型改写或吞掉。后续批次（AG-1 计划卡、AG-4 保真清单）产生这类状态时，
 * 只需在写入历史前用 markStructuredState 打标，压缩路径自动豁免；本批不造任何计划/清单数据结构。
 */
export const STRUCTURED_STATE_KINDS: readonly StructuredStateKind[] = ["plan", "fidelity-checklist", "pending-confirmation"];

/** 给一条消息打结构化状态标记（返回新对象，不改原消息）；标记只活在存储层，发给模型前由 toModelContextMessages 剔除。 */
export function markStructuredState<T extends NativeMessage>(message: T, kind: StructuredStateKind): T {
    return { ...message, structuredState: kind };
}

/** 读一条消息的结构化状态类别；未打标或标记值不在登记表内时返回 null（文件里的未知标记按未打标处理，不炸加载）。 */
export function structuredStateKind(message: NativeMessage): StructuredStateKind | null {
    if (message.role !== "user" && message.role !== "assistant") return null;
    const kind = (message as { structuredState?: unknown }).structuredState;
    return typeof kind === "string" && (STRUCTURED_STATE_KINDS as readonly string[]).includes(kind) ? (kind as StructuredStateKind) : null;
}

/** 这条消息是否豁免于摘要压缩。 */
export function isCompactionExempt(message: NativeMessage): boolean {
    return structuredStateKind(message) !== null;
}

/**
 * 把待压缩消息切成「豁免（原文保留）」与「其余（进摘要）」两份，各自保持原相对顺序。
 * 工具往返不可拆：被豁免的 assistant 消息若带 tool_calls，其紧随的对应 tool 结果一并豁免，
 * 否则保留下来的 assistant 会带着没有结果的 tool_calls 进上下文、被上游拒绝；
 * 反过来，单独的 tool 结果从不独立豁免（它的归属 assistant 若进了摘要，结果留在豁免份里就是孤儿）。
 */
export function partitionCompactionExempt(messages: NativeMessage[]): { exempt: NativeMessage[]; rest: NativeMessage[] } {
    const exempt: NativeMessage[] = [];
    const rest: NativeMessage[] = [];
    let pendingToolIds: Set<string> | null = null;
    for (const message of messages) {
        if (pendingToolIds && message.role === "tool" && pendingToolIds.has(message.tool_call_id)) {
            exempt.push(message);
            pendingToolIds.delete(message.tool_call_id);
            if (!pendingToolIds.size) pendingToolIds = null;
            continue;
        }
        pendingToolIds = null;
        if (message.role !== "tool" && isCompactionExempt(message)) {
            exempt.push(message);
            if (message.role === "assistant" && message.tool_calls?.length) pendingToolIds = new Set(message.tool_calls.map((call) => call.id));
            continue;
        }
        rest.push(message);
    }
    return { exempt, rest };
}
