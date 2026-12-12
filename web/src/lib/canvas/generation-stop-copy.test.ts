// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { generationCanceledNoteKey, generationStopCopyKeys, resolveGenerationStopPhase } from "./generation-stop-copy";

describe("generationStopCopyKeys", () => {
    test("queued phase selects the queued description with shared title/buttons", () => {
        expect(generationStopCopyKeys({ phase: "queued" })).toEqual({
            title: "canvas.projectPage.stopTitle",
            description: "canvas.projectPage.stopQueuedDescription",
            ok: "canvas.projectPage.stop",
            cancel: "canvas.projectPage.continue",
        });
    });

    test("running phase selects the running description", () => {
        expect(generationStopCopyKeys({ phase: "running" }).description).toBe("canvas.projectPage.stopRunningDescription");
    });

    test("unknown or missing phase falls back to the running description, never the no-charge queued copy", () => {
        for (const phase of [undefined, null, "", "cancelled", "failed", "submission_unknown"]) {
            expect(generationStopCopyKeys({ phase }).description).toBe("canvas.projectPage.stopRunningDescription");
        }
        expect(generationStopCopyKeys({}).description).toBe("canvas.projectPage.stopRunningDescription");
    });

    test("kind does not change the selected keys in either phase", () => {
        for (const kind of ["image", "video", "audio", "text", undefined, null]) {
            expect(generationStopCopyKeys({ phase: "queued", kind })).toEqual(generationStopCopyKeys({ phase: "queued" }));
            expect(generationStopCopyKeys({ phase: "running", kind })).toEqual(generationStopCopyKeys({ phase: "running" }));
        }
    });
});

describe("resolveGenerationStopPhase", () => {
    test("only queued tasks resolve to queued", () => {
        expect(resolveGenerationStopPhase(["queued"])).toBe("queued");
        expect(resolveGenerationStopPhase(["queued", "queued"])).toBe("queued");
    });

    test("any running task makes the stop a running stop", () => {
        expect(resolveGenerationStopPhase(["running"])).toBe("running");
        expect(resolveGenerationStopPhase(["queued", "running"])).toBe("running");
        expect(resolveGenerationStopPhase(["running", "queued"])).toBe("running");
    });

    test("no recognizable active task falls back to running", () => {
        expect(resolveGenerationStopPhase([])).toBe("running");
        expect(resolveGenerationStopPhase([undefined, null])).toBe("running");
        expect(resolveGenerationStopPhase(["cancelled", "failed"])).toBe("running");
    });

    test("queued alongside terminal statuses still resolves to queued", () => {
        expect(resolveGenerationStopPhase(["cancelled", "queued"])).toBe("queued");
    });
});

describe("generationCanceledNoteKey", () => {
    test("queued tasks get the no-charge queued note regardless of kind", () => {
        for (const kind of ["image", "video", "audio", "text", undefined]) {
            expect(generationCanceledNoteKey({ status: "queued", kind })).toBe("canvas.generation.canceledQueuedNote");
        }
    });

    test("running non-video tasks get the upstream-may-charge note", () => {
        for (const kind of ["image", "audio", "text", undefined, null]) {
            expect(generationCanceledNoteKey({ status: "running", kind })).toBe("canvas.generation.canceledUpstreamNote");
        }
    });

    test("running video tasks record no billing note", () => {
        expect(generationCanceledNoteKey({ status: "running", kind: "video" })).toBeNull();
    });

    test("terminal or unknown statuses record no note", () => {
        for (const status of ["cancelled", "failed", "succeeded", undefined, null, ""]) {
            expect(generationCanceledNoteKey({ status, kind: "image" })).toBeNull();
        }
    });
});
