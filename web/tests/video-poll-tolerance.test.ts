// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { isVideoTaskFailed, isVideoTaskLost, waitForVideoPoll, type VideoGenerationTaskState } from "../src/services/api/video";

/** 与 poll 层的具名错误契约一致：404 在 poll 出口被标记成 name === "VideoTaskNotFound"。 */
function notFoundError() {
    const error = new Error("视频任务查询失败（404）");
    error.name = "VideoTaskNotFound";
    return error;
}

function transientError(message = "网络抖动") {
    return new Error(message);
}

const completed: VideoGenerationTaskState = { status: "completed", result: { url: "https://example.com/out.mp4", mimeType: "video/mp4" } };
const pending: VideoGenerationTaskState = { status: "pending" };
const noSleep = async () => {};

/** 按脚本依次返回/抛出的 poll 替身，并记录调用次数。 */
function scriptedPoll(steps: Array<VideoGenerationTaskState | Error>) {
    let calls = 0;
    const poll = async (): Promise<VideoGenerationTaskState> => {
        const step = steps[Math.min(calls, steps.length - 1)];
        calls += 1;
        if (step instanceof Error) throw step;
        return step;
    };
    return { poll, calls: () => calls };
}

describe("waitForVideoPoll 容错", () => {
    test("miss×2 后 completed 正常返回（任务刚提交还没落库的窗口不判死）", async () => {
        const { poll, calls } = scriptedPoll([notFoundError(), notFoundError(), completed]);
        const result = await waitForVideoPoll(poll, { sleep: noSleep });
        expect(result.url).toBe("https://example.com/out.mp4");
        expect(calls()).toBe(3);
    });

    test("miss×3 抛 VideoTaskLost", async () => {
        const { poll, calls } = scriptedPoll([notFoundError(), notFoundError(), notFoundError(), completed]);
        const error = await waitForVideoPoll(poll, { sleep: noSleep }).catch((caught) => caught);
        expect(isVideoTaskLost(error)).toBe(true);
        expect(isVideoTaskFailed(error)).toBe(false);
        expect(calls()).toBe(3);
    });

    test("transient×2→pending→transient×4→completed 正常返回（成功 poll 清零计数）", async () => {
        const { poll, calls } = scriptedPoll([transientError(), transientError(), pending, transientError(), transientError(), transientError(), transientError(), completed]);
        const result = await waitForVideoPoll(poll, { sleep: noSleep });
        expect(result.url).toBe("https://example.com/out.mp4");
        expect(calls()).toBe(8);
    });

    test("transient×5 抛原错误（不包装成丢失/失败）", async () => {
        const boom = transientError("上游 500");
        const { poll, calls } = scriptedPoll([boom, boom, boom, boom, boom, completed]);
        const error = await waitForVideoPoll(poll, { sleep: noSleep }).catch((caught) => caught);
        expect(error).toBe(boom);
        expect(isVideoTaskLost(error)).toBe(false);
        expect(calls()).toBe(5);
    });

    test("状态 failed 立即抛 VideoTaskFailed，不被容错吞掉", async () => {
        const failed: VideoGenerationTaskState = { status: "failed", error: "上游生成失败" };
        const { poll, calls } = scriptedPoll([failed, completed]);
        const error = await waitForVideoPoll(poll, { sleep: noSleep }).catch((caught) => caught);
        expect(isVideoTaskFailed(error)).toBe(true);
        expect((error as Error).message).toBe("上游生成失败");
        expect(calls()).toBe(1);
    });

    test("miss 后接 failed 状态仍抛 VideoTaskFailed（先前的 miss 不改变失败语义）", async () => {
        const failed: VideoGenerationTaskState = { status: "failed", error: "内容审核未通过" };
        const { poll, calls } = scriptedPoll([notFoundError(), failed, completed]);
        const error = await waitForVideoPoll(poll, { sleep: noSleep }).catch((caught) => caught);
        expect(isVideoTaskFailed(error)).toBe(true);
        expect(isVideoTaskLost(error)).toBe(false);
        expect(calls()).toBe(2);
    });

    test("miss 与 transient 交替出现时互相打断连续性：都未连续达阈值则继续轮询至完成", async () => {
        const { poll, calls } = scriptedPoll([notFoundError(), transientError(), notFoundError(), transientError(), notFoundError(), completed]);
        const result = await waitForVideoPoll(poll, { sleep: noSleep });
        expect(result.url).toBe("https://example.com/out.mp4");
        expect(calls()).toBe(6);
    });
});
