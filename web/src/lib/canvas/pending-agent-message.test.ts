// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { PENDING_AGENT_MESSAGE_MAX_LENGTH, peekPendingAgentMessage, pendingAgentMessageKey, setPendingAgentMessage, takePendingAgentMessage } from "./pending-agent-message";

/** 内存存储桩：与 localForageStorage 同形（getItem/setItem/removeItem）。 */
function memoryStorage() {
    const data = new Map<string, string>();
    return {
        data,
        getItem: async (name: string) => data.get(name) ?? null,
        setItem: async (name: string, value: string) => void data.set(name, value),
        removeItem: async (name: string) => void data.delete(name),
    };
}

describe("pending-agent-message", () => {
    test("key 按项目拼装", () => {
        expect(pendingAgentMessageKey("p1")).toBe("xhcy-canvas:pending_agent_message:p1");
    });

    test("存后可 peek 与 take，peek 不消费", async () => {
        const storage = memoryStorage();
        await setPendingAgentMessage("p1", "搭一个江南古镇", storage);
        expect(await peekPendingAgentMessage("p1", storage)).toBe("搭一个江南古镇");
        expect(await peekPendingAgentMessage("p1", storage)).toBe("搭一个江南古镇");
        expect(await takePendingAgentMessage("p1", storage)).toBe("搭一个江南古镇");
    });

    test("take 只消费一次，第二次取为 null", async () => {
        const storage = memoryStorage();
        await setPendingAgentMessage("p1", "你好", storage);
        expect(await takePendingAgentMessage("p1", storage)).toBe("你好");
        expect(await takePendingAgentMessage("p1", storage)).toBeNull();
        expect(await peekPendingAgentMessage("p1", storage)).toBeNull();
    });

    test("不同项目互不串扰", async () => {
        const storage = memoryStorage();
        await setPendingAgentMessage("p1", "给 p1 的话", storage);
        expect(await peekPendingAgentMessage("p2", storage)).toBeNull();
        expect(await takePendingAgentMessage("p1", storage)).toBe("给 p1 的话");
    });

    test("空文本与纯空白不存，空 projectId 不存", async () => {
        const storage = memoryStorage();
        await setPendingAgentMessage("p1", "", storage);
        await setPendingAgentMessage("p1", "   ", storage);
        await setPendingAgentMessage("", "有内容", storage);
        expect(storage.data.size).toBe(0);
        expect(await peekPendingAgentMessage("p1", storage)).toBeNull();
        expect(await peekPendingAgentMessage("", storage)).toBeNull();
    });

    test("存入时 trim，超长截断到上限", async () => {
        const storage = memoryStorage();
        await setPendingAgentMessage("p1", "  前后空白  ", storage);
        expect(await peekPendingAgentMessage("p1", storage)).toBe("前后空白");
        await setPendingAgentMessage("p2", "长".repeat(PENDING_AGENT_MESSAGE_MAX_LENGTH + 100), storage);
        const value = await peekPendingAgentMessage("p2", storage);
        expect(value?.length).toBe(PENDING_AGENT_MESSAGE_MAX_LENGTH);
    });
});
