// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { executeDirectorCapture, hasDirectorCaptureHandler, registerDirectorCaptureHandler } from "./capture-registry";

describe("director capture registry", () => {
    test("no handler reports unavailable with manual alternative, never fakes success", async () => {
        const result = await executeDirectorCapture("missing-node", { activeCameraName: "机位1" });
        expect(result.available).toBe(false);
        expect(result.imageNodeId).toBeUndefined();
        expect(result.cameraName).toBe("机位1");
        expect(result.reason).toContain("截图到画布");
    });

    test("registered handler captures and lands image node id in receipt", async () => {
        const unregister = registerDirectorCaptureHandler("d1", {
            capture: async (cameraId) => ({ imageNodeId: `img-${cameraId ?? "active"}`, cameraName: "特写" }),
            capturePass: async (pass) => ({ imageNodeId: `img-${pass}`, cameraName: "特写" }),
        });
        try {
            expect(hasDirectorCaptureHandler("d1")).toBe(true);
            const shot = await executeDirectorCapture("d1", { cameraId: "cam2" });
            expect(shot.available).toBe(true);
            expect(shot.imageNodeId).toBe("img-cam2");
            const pass = await executeDirectorCapture("d1", { pass: "depth" });
            expect(pass.available).toBe(true);
            expect(pass.imageNodeId).toBe("img-depth");
            expect(pass.pass).toBe("depth");
        } finally {
            unregister();
        }
        expect(hasDirectorCaptureHandler("d1")).toBe(false);
    });

    test("handler failure surfaces original error instead of silent skip", async () => {
        const unregister = registerDirectorCaptureHandler("d2", {
            capture: async () => {
                throw new Error("视口未就绪");
            },
            capturePass: async () => {
                throw new Error("通道渲染失败原文");
            },
        });
        try {
            const shot = await executeDirectorCapture("d2");
            expect(shot.available).toBe(false);
            expect(shot.reason).toContain("视口未就绪");
            const pass = await executeDirectorCapture("d2", { pass: "line" });
            expect(pass.available).toBe(false);
            expect(pass.reason).toContain("通道渲染失败原文");
        } finally {
            unregister();
        }
    });

    test("stale unregister does not remove a newer handler for the same node", async () => {
        const first = registerDirectorCaptureHandler("d3", {
            capture: async () => ({ imageNodeId: "old", cameraName: null }),
            capturePass: async () => ({ imageNodeId: "old", cameraName: null }),
        });
        const second = registerDirectorCaptureHandler("d3", {
            capture: async () => ({ imageNodeId: "new", cameraName: null }),
            capturePass: async () => ({ imageNodeId: "new", cameraName: null }),
        });
        first();
        expect(hasDirectorCaptureHandler("d3")).toBe(true);
        expect((await executeDirectorCapture("d3")).imageNodeId).toBe("new");
        second();
        expect(hasDirectorCaptureHandler("d3")).toBe(false);
    });
});
