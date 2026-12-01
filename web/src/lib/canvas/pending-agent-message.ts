import { localForageStorage } from "@/lib/localforage-storage";

/**
 * 一句话入口的待发消息：首页建项目时把用户那句话按项目暂存，项目页打开后
 * Agent 面板消费一次、作为首条用户消息自动发出（接入点在 local-agent-panel.tsx）。
 * 存储走 localForageStorage（与 subject-library 等 lib 同例：localforage + localStorage 回退）。
 */

/** 待发消息长度上限：2000 字。超长在写入时截断——一句话入口的输入本就短，截断只防极端粘贴。 */
export const PENDING_AGENT_MESSAGE_MAX_LENGTH = 2000;

export function pendingAgentMessageKey(projectId: string): string {
    return `xhcy-canvas:pending_agent_message:${projectId}`;
}

type PendingMessageStorage = Pick<typeof localForageStorage, "getItem" | "setItem" | "removeItem">;

/** 暂存一句话；空文本（或纯空白）不存，超长截断到上限。 */
export async function setPendingAgentMessage(projectId: string, text: string, storage: PendingMessageStorage = localForageStorage): Promise<void> {
    const trimmed = text.trim();
    if (!projectId || !trimmed) return;
    await storage.setItem(pendingAgentMessageKey(projectId), trimmed.slice(0, PENDING_AGENT_MESSAGE_MAX_LENGTH));
}

/** 只读不消费：面板在确认当前可发送之前先 peek，可发送才 take，避免忙时取走丢失。 */
export async function peekPendingAgentMessage(projectId: string, storage: PendingMessageStorage = localForageStorage): Promise<string | null> {
    if (!projectId) return null;
    const value = await storage.getItem(pendingAgentMessageKey(projectId));
    return value && value.trim() ? value : null;
}

/** 读并立即清除：同一条待发消息只会被消费一次，刷新页面不会重发。 */
export async function takePendingAgentMessage(projectId: string, storage: PendingMessageStorage = localForageStorage): Promise<string | null> {
    const value = await peekPendingAgentMessage(projectId, storage);
    if (value) await storage.removeItem(pendingAgentMessageKey(projectId));
    return value;
}
