// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    defaultVideoQuickToolIds,
    moveVideoQuickToolId,
    normalizeVideoQuickToolIds,
    readVideoQuickToolsConfig,
    resetVideoQuickToolsConfig,
    setVideoQuickToolVisible,
    sortByVideoQuickToolOrder,
    videoToolDefinitions,
    videoToolDisabledReasonKey,
    type VideoToolState,
} from "./video-toolbar-tools";

const withAudio: VideoToolState = { hasContent: true, audio: "has", durationSec: 30 };

describe("videoToolDisabledReasonKey", () => {
    test("有内容有音轨时全可用", () => {
        for (const tool of videoToolDefinitions) expect(videoToolDisabledReasonKey(tool.id, withAudio)).toBeNull();
    });
    test("无内容时媒体工具禁用并给原因，信息/删除/编辑/上传仍可用", () => {
        const empty: VideoToolState = { hasContent: false, audio: "unknown", durationSec: null };
        expect(videoToolDisabledReasonKey("splitAudio", empty)).toBe("canvas.videoTools.disabledNoContent");
        expect(videoToolDisabledReasonKey("captureFrame", empty)).toBe("canvas.videoTools.disabledNoContent");
        expect(videoToolDisabledReasonKey("info", empty)).toBeNull();
        expect(videoToolDisabledReasonKey("uploadVideo", empty)).toBeNull();
        expect(videoToolDisabledReasonKey("edit", empty)).toBeNull();
    });
    test("无音轨时拆音轨与去音轨分别给原因", () => {
        const silent: VideoToolState = { hasContent: true, audio: "none", durationSec: 30 };
        expect(videoToolDisabledReasonKey("splitAudio", silent)).toBe("canvas.videoTools.disabledNoAudio");
        expect(videoToolDisabledReasonKey("muteVideo", silent)).toBe("canvas.videoTools.disabledAlreadySilent");
        expect(videoToolDisabledReasonKey("cropVideo", silent)).toBeNull();
    });
    test("超实时分离上限只禁用拆/去音轨，裁剪不禁用；音轨未知不误禁用", () => {
        const long: VideoToolState = { hasContent: true, audio: "unknown", durationSec: 900 };
        expect(videoToolDisabledReasonKey("splitAudio", long)).toBe("canvas.videoTools.disabledTooLong");
        expect(videoToolDisabledReasonKey("muteVideo", long)).toBe("canvas.videoTools.disabledTooLong");
        expect(videoToolDisabledReasonKey("cropVideo", long)).toBeNull();
        expect(videoToolDisabledReasonKey("splitAudio", { hasContent: true, audio: "unknown", durationSec: 30 })).toBeNull();
    });
});

describe("工具栏自定义纯函数", () => {
    test("默认集含拆音轨/去音轨且与定义序一致", () => {
        expect(defaultVideoQuickToolIds).toContain("splitAudio");
        expect(defaultVideoQuickToolIds).toContain("muteVideo");
        expect(resetVideoQuickToolsConfig()).toEqual({ ids: defaultVideoQuickToolIds, showLabels: true });
    });
    test("normalize 保序去重滤未知", () => {
        expect(normalizeVideoQuickToolIds(["download", "download", "junk", "info", 42])).toEqual(["download", "info"]);
    });
    test("move 越界原样返回，正常交换", () => {
        const ids = [...defaultVideoQuickToolIds];
        expect(moveVideoQuickToolId(ids, ids[0], -1)).toBe(ids);
        expect(moveVideoQuickToolId(ids, ids[0], 1).slice(0, 2)).toEqual([ids[1], ids[0]]);
    });
    test("显隐切换保序", () => {
        const hidden = setVideoQuickToolVisible(defaultVideoQuickToolIds, "splitAudio", false);
        expect(hidden).not.toContain("splitAudio");
        expect(setVideoQuickToolVisible(hidden, "splitAudio", true).at(-1)).toBe("splitAudio");
        expect(setVideoQuickToolVisible(hidden, "splitAudio", false)).toBe(hidden);
    });
    test("按已选序排序，未选排末尾", () => {
        const tools = [{ id: "info" }, { id: "download" }, { id: "edit" }];
        expect(sortByVideoQuickToolOrder(tools, ["edit", "info"]).map((tool) => tool.id)).toEqual(["edit", "info", "download"]);
    });
    test("读存量配置：数组/对象/坏值", () => {
        expect(readVideoQuickToolsConfig(["info", "junk"])).toEqual({ ids: ["info"], showLabels: true });
        expect(readVideoQuickToolsConfig({ ids: ["edit"], showLabels: false })).toEqual({ ids: ["edit"], showLabels: false });
        expect(readVideoQuickToolsConfig(null).ids).toEqual(defaultVideoQuickToolIds);
    });
});
