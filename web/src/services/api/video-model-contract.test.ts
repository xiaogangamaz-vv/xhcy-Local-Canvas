// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildContractVideoBody, resolveContractResolution, videoModelCapability, VIDEO_MODEL_CAPABILITIES, type VideoContractInput } from "./video-model-contract";

// 泳道 D 契约证据：组装结果即服务层 POST /video/generations 的请求体（假端点口径），
// 契约出处 GET /api/video/models（2026-12-18 只读核查）。拦截用例断言发送前失败（不产生请求体）。

const IMG = "data:image/png;base64,AAA";
const VID = "data:video/mp4;base64,BBB";
const AUD = "data:audio/mpeg;base64,CCC";

function input(patch: Partial<VideoContractInput>): VideoContractInput {
    return {
        model: "pixverse-video",
        prompt: "一只猫在草地上跑",
        imageUrls: [],
        videoUrls: [],
        audioUrls: [],
        duration: 6,
        vquality: "720",
        ratio: "16:9",
        videoMode: "frames",
        generateAudio: true,
        ...patch,
    };
}

function okBody(patch: Partial<VideoContractInput>) {
    const result = buildContractVideoBody(input(patch));
    if (!result.ok) throw new Error(`expected ok, got ${result.error.key}: ${result.error.default}`);
    return result;
}

function errKey(patch: Partial<VideoContractInput>) {
    const result = buildContractVideoBody(input(patch));
    if (result.ok) throw new Error(`expected error, got body ${JSON.stringify(result.body)}`);
    return result.error.key;
}

describe("capability table", () => {
    test("all 11 pixverse models registered contract-verified, 9 wired + 2 agent gated", () => {
        const pixverse = Object.values(VIDEO_MODEL_CAPABILITIES).filter((item) => item.family === "pixverse");
        expect(pixverse).toHaveLength(11);
        expect(pixverse.every((item) => item.contractVerified)).toBe(true);
        expect(pixverse.filter((item) => item.entryWired).map((item) => item.id).sort()).toEqual([
            "pixverse-image-avatar",
            "pixverse-lipsync",
            "pixverse-motion-control",
            "pixverse-multi-transition",
            "pixverse-sound-effect",
            "pixverse-subject-swap",
            "pixverse-video",
            "pixverse-video-restyle",
            "pixverse-video-upscale",
        ]);
        expect(pixverse.filter((item) => !item.entryWired).map((item) => item.id).sort()).toEqual(["pixverse-real-estate-agent", "pixverse-vibemv-agent"]);
    });

    test("kling three models registered specs, generic assembly (no contract fields for audio/watermark)", () => {
        // 登记口径（/api/video/models，2026-12-18）：参数面按登记规格，组装仍通用、真调用未验收。
        const expected: Record<string, { resolutions: string[]; maxDuration: number; imageMax: number }> = {
            "kling-4.5-preview": { resolutions: ["480P", "1080P"], maxDuration: 45, imageMax: 2 },
            "kling-video-4.0": { resolutions: ["720P", "1080P", "4K"], maxDuration: 30, imageMax: 10 },
            "kling-video-4.0-flash": { resolutions: ["720P"], maxDuration: 20, imageMax: 2 },
        };
        for (const [id, spec] of Object.entries(expected)) {
            const capability = videoModelCapability(id);
            expect(capability?.contractVerified).toBe(false);
            expect(capability?.minDuration).toBe(3);
            expect(capability?.maxDuration).toBe(spec.maxDuration);
            expect(capability?.resolutions).toEqual(spec.resolutions);
            expect(capability?.imageInput.max).toBe(spec.imageMax);
            expect(capability?.generateAudio).toBe(false);
            expect(capability?.watermark).toBe(false);
            expect(capability?.hintDefault).toContain("规格已在平台公开规格接口登记");
        }
        // 登记档位换算不静默升档：preview 选 720 落 480P，4.0 选 4K 保持 4K，flash 恒 720P。
        expect(resolveContractResolution(videoModelCapability("kling-4.5-preview")!, "720")).toBe("480P");
        expect(resolveContractResolution(videoModelCapability("kling-video-4.0")!, "4K")).toBe("4K");
        expect(resolveContractResolution(videoModelCapability("kling-video-4.0-flash")!, "1080")).toBe("720P");
        expect(videoModelCapability("grok-imagine-video")).toBeUndefined();
        expect(videoModelCapability(" PixVerse-Video ")?.id).toBe("pixverse-video");
    });

    test("resolution mapping never silently upgrades a tier", () => {
        const video = videoModelCapability("pixverse-video")!;
        expect(resolveContractResolution(video, "720")).toBe("720P");
        expect(resolveContractResolution(video, "480")).toBe("360P");
        expect(resolveContractResolution(video, "1080")).toBe("1080P");
        expect(resolveContractResolution(video, "2K")).toBe("1080P");
        expect(resolveContractResolution(video, "360P")).toBe("360P");
        const upscale = videoModelCapability("pixverse-video-upscale")!;
        expect(resolveContractResolution(upscale, "720")).toBe("4K");
        const motion = videoModelCapability("pixverse-motion-control")!;
        expect(resolveContractResolution(motion, "1080")).toBe("720P");
    });
});

describe("pixverse-video modes", () => {
    test("text mode: ratio required and sent, generate_audio on v6, no top-level prompt/size", () => {
        const { body, mode } = okBody({});
        expect(mode).toBe("text");
        expect(body).toMatchObject({ model: "pixverse-video", mode: "text", model_version: "v6", duration: 6, resolution: "720P", ratio: "16:9", generate_audio: true });
        expect("prompt" in body).toBe(false);
        expect("size" in body).toBe(false);
        expect(body.content).toEqual([{ type: "text", text: "一只猫在草地上跑" }]);
    });

    test("text mode without ratio is blocked pre-send", () => {
        expect(errKey({ ratio: "auto" })).toBe("videoContractRatio");
    });

    test("img mode: one image, ratio rejected by contract so not sent", () => {
        const { body, mode } = okBody({ imageUrls: [IMG] });
        expect(mode).toBe("img");
        expect("ratio" in body).toBe(false);
        expect(body.content).toEqual([
            { type: "text", text: "一只猫在草地上跑" },
            { type: "image_url", image_url: { url: IMG } },
        ]);
    });

    test("two images in frames mode infer transition; reference mode infers fusion", () => {
        expect(okBody({ imageUrls: [IMG, IMG] }).mode).toBe("transition");
        expect(okBody({ imageUrls: [IMG, IMG], videoMode: "reference" }).mode).toBe("fusion");
        expect(okBody({ imageUrls: [IMG, IMG, IMG] }).mode).toBe("fusion");
    });

    test("video-only input infers extend; expand rejects prompt and needs ratio", () => {
        const extend = okBody({ videoUrls: [VID] });
        expect(extend.mode).toBe("extend");
        expect("generate_audio" in extend.body).toBe(false);
        const expand = okBody({ subMode: "expand", imageUrls: [IMG] });
        expect(expand.mode).toBe("expand");
        expect(expand.body.ratio).toBe("16:9");
        expect(expand.body.content).toEqual([{ type: "image_url", image_url: { url: IMG } }]);
    });

    test("legacy version fixed durations and audio version gate", () => {
        expect(errKey({ modelVersion: "v5", duration: 6 })).toBe("videoContractFixedDuration");
        const legacy = okBody({ modelVersion: "v5.5", duration: 10 });
        expect(legacy.body.generate_audio).toBe(true);
        const oldAudio = okBody({ modelVersion: "v5", duration: 5 });
        expect("generate_audio" in oldAudio.body).toBe(false);
        expect(errKey({ modelVersion: "v9" })).toBe("videoContractModelVersion");
    });

    test("audio input and empty prompt are blocked pre-send", () => {
        expect(errKey({ audioUrls: [AUD] })).toBe("videoContractAudioRejected");
        expect(errKey({ prompt: "  " })).toBe("videoContractPromptRequired");
        expect(errKey({ duration: 16 })).toBe("videoContractDuration");
    });
});

describe("talking avatar / lipsync", () => {
    test("avatar with portrait + audio", () => {
        const { body } = okBody({ model: "pixverse-image-avatar", imageUrls: [IMG], audioUrls: [AUD], duration: 12 });
        expect(body).toMatchObject({ model: "pixverse-image-avatar", duration: 12, resolution: "720P" });
        expect("ratio" in body).toBe(false);
        expect(body.content).toEqual([
            { type: "text", text: "一只猫在草地上跑" },
            { type: "image_url", image_url: { url: IMG } },
            { type: "audio_url", audio_url: { url: AUD } },
        ]);
    });

    test("avatar TTS path requires speaker + 30-200 chars", () => {
        const tts = "这是一段足够长的台词用来驱动数字人口型表演请注意字数要求达标";
        const { body } = okBody({ model: "pixverse-image-avatar", imageUrls: [IMG], prompt: "", ttsSpeakerId: "1", ttsContent: tts });
        expect(body.lip_sync_tts_speaker_id).toBe("1");
        expect(body.lip_sync_tts_content).toBe(tts);
        expect(errKey({ model: "pixverse-image-avatar", imageUrls: [IMG], prompt: "", ttsSpeakerId: "1", ttsContent: "太短" })).toBe("videoContractTtsRequired");
        expect(errKey({ model: "pixverse-image-avatar", imageUrls: [IMG], prompt: "" })).toBe("videoContractTtsRequired");
        expect(errKey({ model: "pixverse-image-avatar", imageUrls: [IMG, IMG], audioUrls: [AUD] })).toBe("videoContractInputCount");
    });

    test("lipsync video + audio at fixed 720P, prompt never sent", () => {
        const { body } = okBody({ model: "pixverse-lipsync", videoUrls: [VID], audioUrls: [AUD], vquality: "1080" });
        expect(body.resolution).toBe("720P");
        expect(body.content).toEqual([
            { type: "video_url", video_url: { url: VID } },
            { type: "audio_url", audio_url: { url: AUD } },
        ]);
        expect(errKey({ model: "pixverse-lipsync", audioUrls: [AUD] })).toBe("videoContractInputCount");
    });
});

describe("multi-transition keyframes", () => {
    test("ordered keyframes split total duration, prompt on first segment only", () => {
        const { body, mode } = okBody({ model: "pixverse-multi-transition", imageUrls: [IMG, IMG, IMG], duration: 10, motionMode: "fast" });
        expect(mode).toBe("multi_transition");
        expect(body).toMatchObject({ model_version: "v5", motion_mode: "fast", resolution: "720P" });
        expect("duration" in body).toBe(false);
        expect("content" in body).toBe(false);
        expect(body.multi_transition).toEqual([
            { image_url: IMG, duration: 4, prompt: "一只猫在草地上跑" },
            { image_url: IMG, duration: 3 },
            { image_url: IMG, duration: 3 },
        ]);
    });

    test("fewer than 2 keyframes / too-short total blocked", () => {
        expect(errKey({ model: "pixverse-multi-transition", imageUrls: [IMG] })).toBe("videoContractInputCount");
        expect(errKey({ model: "pixverse-multi-transition", imageUrls: [IMG, IMG, IMG], duration: 2 })).toBe("videoContractSegmentDuration");
        expect(errKey({ model: "pixverse-multi-transition", imageUrls: [IMG, IMG], modelVersion: "v6" })).toBe("videoContractModelVersion");
    });
});

describe("motion control / subject swap / restyle / upscale / sound effect", () => {
    test("motion control: target image + reference video, no strength/prompt fields", () => {
        const { body } = okBody({ model: "pixverse-motion-control", imageUrls: [IMG], videoUrls: [VID], vquality: "1080" });
        expect(body.resolution).toBe("720P");
        expect(body.content).toEqual([
            { type: "image_url", image_url: { url: IMG } },
            { type: "video_url", video_url: { url: VID } },
        ]);
        expect(errKey({ model: "pixverse-motion-control", imageUrls: [IMG] })).toBe("videoContractInputCount");
        expect(
            errKey({ model: "pixverse-motion-control", imageUrls: [IMG], videoUrls: [VID], sourceVideos: [{ bytes: 101 * 1024 * 1024 }] }),
        ).toBe("videoContractSourceTooLarge");
        expect(errKey({ model: "pixverse-motion-control", imageUrls: [IMG], videoUrls: [VID], sourceVideos: [{ width: 2560, height: 1440 }] })).toBe(
            "videoContractSourceTooWide",
        );
    });

    test("subject swap: auto-detect only, no mask fields invented", () => {
        const { body } = okBody({ model: "pixverse-subject-swap", imageUrls: [IMG], videoUrls: [VID] });
        expect("mask_id" in body).toBe(false);
        expect("keyframe_id" in body).toBe(false);
        expect(body.content).toHaveLength(2);
    });

    test("restyle: preset xor text, 16s cap, seed range", () => {
        const preset = okBody({ model: "pixverse-video-restyle", videoUrls: [VID], restyleId: "322672481023040", duration: 16 });
        expect(preset.body.restyle_id).toBe(322672481023040);
        expect(preset.body.content).toEqual([{ type: "video_url", video_url: { url: VID } }]);
        const text = okBody({ model: "pixverse-video-restyle", videoUrls: [VID], prompt: "水墨风格", seed: 42 });
        expect(text.body.seed).toBe(42);
        expect(text.body.content).toEqual([
            { type: "text", text: "水墨风格" },
            { type: "video_url", video_url: { url: VID } },
        ]);
        expect(errKey({ model: "pixverse-video-restyle", videoUrls: [VID], prompt: "", duration: 6 })).toBe("videoContractRestyleRequired");
        expect(errKey({ model: "pixverse-video-restyle", videoUrls: [VID], duration: 17 })).toBe("videoContractDuration");
        expect(errKey({ model: "pixverse-video-restyle", videoUrls: [VID], seed: -1 })).toBe("videoContractSeedRange");
    });

    test("upscale fixed 4K; sound effect original-sound switch opt-in", () => {
        const upscale = okBody({ model: "pixverse-video-upscale", videoUrls: [VID], vquality: "720" });
        expect(upscale.body.resolution).toBe("4K");
        expect(upscale.body.content).toEqual([{ type: "video_url", video_url: { url: VID } }]);
        const sound = okBody({ model: "pixverse-sound-effect", videoUrls: [VID], prompt: "", originalSound: true });
        expect(sound.body.original_sound_switch).toBe(true);
        expect(sound.body.content).toEqual([{ type: "video_url", video_url: { url: VID } }]);
        const soundDefault = okBody({ model: "pixverse-sound-effect", videoUrls: [VID], prompt: "雨声" });
        expect("original_sound_switch" in soundDefault.body).toBe(false);
    });

    test("agent models gated with explicit reason, unknown model refused", () => {
        expect(errKey({ model: "pixverse-vibemv-agent", audioUrls: [AUD], duration: 30 })).toBe("videoContractEntryGated");
        expect(errKey({ model: "pixverse-real-estate-agent", imageUrls: [IMG, IMG, IMG, IMG, IMG] })).toBe("videoContractEntryGated");
        expect(errKey({ model: "kling-4.5-preview" })).toBe("videoContractUnknownModel");
    });
});
