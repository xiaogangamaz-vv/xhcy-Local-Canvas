// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { appendAgentErrorMessage, scopeChatItem } from "../src/components/agent/agent-event-formatters";
import type { AgentChatItem } from "../src/stores/use-agent-store";

const THREAD = "thread-abc";
const item = (partial: Partial<AgentChatItem> & { role: AgentChatItem["role"]; text: string }) => ({ id: "raw", ...partial }) as AgentChatItem;

// 复刻 showAgentError 的错误条构造：事件无 turn 作用域时（内置回合），错误条 id 恒为 <thread>:pending:synthetic:error。
function errorItem(text: string) {
    return scopeChatItem(item({ id: "synthetic:error", role: "error", title: "任务失败", text }), THREAD, "");
}

describe("appendAgentErrorMessage", () => {
    test("first failure: the note lands at the end of the failed turn", () => {
        const user = scopeChatItem(item({ id: "u1", itemId: "synthetic:user", role: "user", text: "做一套电商图" }), THREAD, "");
        const tool = scopeChatItem(item({ id: "call-1", role: "tool", text: "已调用工具：canvas_get_state" }), THREAD, "");
        const messages = appendAgentErrorMessage([user, tool], errorItem("模型服务连续 90 秒没有任何响应，已中断本次请求"));
        expect(messages.map((message) => message.role)).toEqual(["user", "tool", "error"]);
        expect(messages.at(-1)?.text).toContain("90 秒");
    });

    test("second failure: still one note, moved to the end with the new text", () => {
        const user = scopeChatItem(item({ id: "u1", itemId: "synthetic:user", role: "user", text: "做一套电商图" }), THREAD, "");
        const firstError = errorItem("upstream provider authentication failed");
        const tool = scopeChatItem(item({ id: "call-2", role: "tool", text: "已调用工具：canvas_get_state" }), THREAD, "");
        const assistant = scopeChatItem(item({ id: "a1", role: "assistant", text: "好的，继续" }), THREAD, "");
        const messages = appendAgentErrorMessage([user, firstError, tool, assistant], errorItem("模型服务连续 90 秒没有任何响应"));
        const errors = messages.filter((message) => message.role === "error");
        expect(errors).toHaveLength(1);
        expect(messages.at(-1)?.role).toBe("error");
        expect(errors[0].text).toContain("90 秒");
        expect(messages.map((message) => message.role)).toEqual(["user", "tool", "assistant", "error"]);
    });

    test("unrelated messages keep their order and content", () => {
        const user = scopeChatItem(item({ id: "u1", itemId: "synthetic:user", role: "user", text: "你好" }), THREAD, "");
        const assistant = scopeChatItem(item({ id: "a1", role: "assistant", text: "你好，有什么可以帮你" }), THREAD, "");
        const messages = appendAgentErrorMessage([user, assistant], errorItem("已被用户停止"));
        expect(messages.slice(0, 2)).toEqual([user, assistant]);
        expect(messages.at(-1)?.text).toBe("已被用户停止");
    });
});
