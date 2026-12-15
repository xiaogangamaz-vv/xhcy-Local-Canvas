// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { initialRecordState, pickRecordMimeType, recordTransition, validateRecordSave, RECORD_MAX_SEC } from "./record-voice";

describe("record voice state machine", () => {
    test("happy path idle→requesting→recording→recorded→saving→idle", () => {
        let state = recordTransition(initialRecordState, { type: "start" });
        expect(state.phase).toBe("requesting");
        state = recordTransition(state, { type: "granted" });
        expect(state.phase).toBe("recording");
        state = recordTransition(state, { type: "tick", elapsedSec: 12.5 });
        expect(state.elapsedSec).toBe(12.5);
        state = recordTransition(state, { type: "stop" });
        expect(state.phase).toBe("recorded");
        expect(state.elapsedSec).toBe(12.5);
        state = recordTransition(state, { type: "save" });
        expect(state.phase).toBe("saving");
        state = recordTransition(state, { type: "saved" });
        expect(state).toEqual({ phase: "idle", elapsedSec: 0 });
    });

    test("permission denial surfaces error verbatim and can retry", () => {
        let state = recordTransition(initialRecordState, { type: "start" });
        state = recordTransition(state, { type: "denied", error: "NotAllowedError: Permission denied" });
        expect(state.phase).toBe("error");
        expect(state.error).toContain("NotAllowedError");
        expect(recordTransition(state, { type: "start" }).phase).toBe("requesting");
        expect(recordTransition(state, { type: "rerecord" }).phase).toBe("idle");
    });

    test("tick at cap auto-stops and discloses", () => {
        let state = recordTransition(recordTransition(initialRecordState, { type: "start" }), { type: "granted" });
        state = recordTransition(state, { type: "tick", elapsedSec: RECORD_MAX_SEC + 5 });
        expect(state.phase).toBe("recorded");
        expect(state.elapsedSec).toBe(RECORD_MAX_SEC);
        expect(state.autoStopped).toBe(true);
    });

    test("save failure returns to recorded keeping duration and error", () => {
        let state = recordTransition(recordTransition(recordTransition(initialRecordState, { type: "start" }), { type: "granted" }), { type: "tick", elapsedSec: 8 });
        state = recordTransition(recordTransition(state, { type: "stop" }), { type: "save" });
        state = recordTransition(state, { type: "saveFailed", error: "storage full" });
        expect(state.phase).toBe("recorded");
        expect(state.elapsedSec).toBe(8);
        expect(state.error).toBe("storage full");
    });

    test("illegal transitions are no-ops (same reference)", () => {
        expect(recordTransition(initialRecordState, { type: "stop" })).toBe(initialRecordState);
        expect(recordTransition(initialRecordState, { type: "save" })).toBe(initialRecordState);
        expect(recordTransition(initialRecordState, { type: "tick", elapsedSec: 3 })).toBe(initialRecordState);
    });
});

describe("record save validation and mime pick", () => {
    test("name and minimum duration gates", () => {
        expect(validateRecordSave({ name: "  ", durationSec: 10 })).toEqual({ ok: false, reason: "nameEmpty" });
        expect(validateRecordSave({ name: "我的声音", durationSec: 0.5 })).toEqual({ ok: false, reason: "tooShort" });
        expect(validateRecordSave({ name: " 我的声音 ", durationSec: 10 })).toEqual({ ok: true, name: "我的声音" });
    });

    test("mime candidates probed in order, throwing probe skipped", () => {
        expect(pickRecordMimeType((mime) => mime === "audio/mp4")).toBe("audio/mp4");
        expect(pickRecordMimeType(() => false)).toBeUndefined();
        expect(
            pickRecordMimeType((mime) => {
                if (mime.includes("opus")) throw new Error("boom");
                return mime === "audio/webm";
            }),
        ).toBe("audio/webm");
    });
});
