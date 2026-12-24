// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { buildContractVideoBody, resolveContractResolution, validateSpecVideoInput, videoModelCapability, VIDEO_MODEL_CAPABILITIES, type VideoContractInput } from "./video-model-contract";

// 泳道 D 契约证据：组装结果即服务层 POST /video/generations 的请求体（假端点口径），
// 契约出处 GET /api/video/models（2026-12-18 只读核查）。拦截用例断言发送前失败（不产生请求体）。

const IMG = "data:image/png;base64,AAA";
// 参考视频/音频 13 模型只收公网 URL：正常组装用例用公网 URL，本地 dataURL 用例单独断言拦截。
const VID = "https://example.com/ref.mp4";
const AUD = "https://example.com/ref.mp3";
const VID_LOCAL = "data:video/mp4;base64,BBB";
const AUD_LOCAL = "data:audio/mpeg;base64,CCC";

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

    test("kling three models: registered specs, assembly per registered fields (flash ref images 10, adaptive, prompt 2500)", () => {
        // 登记口径（/api/video/models，2026-12-21 实查）：规格已登记、组装按登记字段，付费实测未做。
        const expected: Record<string, { resolutions: string[]; maxDuration: number; imageMax: number; videoMax: number }> = {
            "kling-4.5-preview": { resolutions: ["480P", "1080P"], maxDuration: 45, imageMax: 2, videoMax: 0 },
            "kling-video-4.0": { resolutions: ["720P", "1080P", "4K"], maxDuration: 30, imageMax: 10, videoMax: 5 },
            "kling-video-4.0-flash": { resolutions: ["720P"], maxDuration: 20, imageMax: 10, videoMax: 5 },
        };
        for (const [id, spec] of Object.entries(expected)) {
            const capability = videoModelCapability(id);
            expect(capability?.contractVerified).toBe(true);
            expect(capability?.entryWired).toBe(true);
            expect(capability?.minDuration).toBe(3);
            expect(capability?.maxDuration).toBe(spec.maxDuration);
            expect(capability?.resolutions).toEqual(spec.resolutions);
            expect(capability?.imageInput.max).toBe(spec.imageMax);
            expect(capability?.videoInput.max).toBe(spec.videoMax);
            expect(capability?.audioInput.max).toBe(0);
            expect(capability?.ratios).toContain("adaptive");
            expect(capability?.promptMax).toBe(2500);
            expect(capability?.generateAudio).toBe(false);
            expect(capability?.watermark).toBe(true);
            expect(capability?.seed).toBe(false);
            expect(capability?.hintDefault).toContain("规格已登记、组装按登记字段（付费实测未做）");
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
        const extend = okBody({ videoUrls: [VID], generateAudio: false });
        expect(extend.mode).toBe("extend");
        expect("generate_audio" in extend.body).toBe(false);
        // expand 平台要源视频不是图片：源视频+目标画幅，提示词不发送。
        const expand = okBody({ subMode: "expand", videoUrls: [VID], generateAudio: false });
        expect(expand.mode).toBe("expand");
        expect(expand.body.ratio).toBe("16:9");
        expect(expand.body.content).toEqual([{ type: "video_url", video_url: { url: VID } }]);
        expect(errKey({ subMode: "expand", imageUrls: [IMG], generateAudio: false })).toBe("videoContractModeImages");
        expect(errKey({ subMode: "expand", generateAudio: false })).toBe("videoContractExpandVideo");
    });

    test("legacy version fixed durations and audio version gate", () => {
        expect(errKey({ modelVersion: "v5", duration: 6 })).toBe("videoContractFixedDuration");
        const legacy = okBody({ modelVersion: "v5.5", duration: 10 });
        expect(legacy.body.generate_audio).toBe(true);
        // 版本×模式音频门禁明示：老版本开音频发送前拦截，不再静默丢弃开关。
        expect(errKey({ modelVersion: "v5", duration: 5 })).toBe("videoContractAudioVersionMode");
        const oldAudio = okBody({ modelVersion: "v5", duration: 5, generateAudio: false });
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

    test("subject swap: empty mask ids auto-detect; paired ids sent; mask without keyframe blocked", () => {
        const auto = okBody({ model: "pixverse-subject-swap", imageUrls: [IMG], videoUrls: [VID] });
        expect("mask_id" in auto.body).toBe(false);
        expect("keyframe_id" in auto.body).toBe(false);
        expect(auto.body.content).toHaveLength(2);
        const specified = okBody({ model: "pixverse-subject-swap", imageUrls: [IMG], videoUrls: [VID], keyframeId: "kf-1", maskId: "mask-2" });
        expect(specified.body.keyframe_id).toBe("kf-1");
        expect(specified.body.mask_id).toBe("mask-2");
        expect(errKey({ model: "pixverse-subject-swap", imageUrls: [IMG], videoUrls: [VID], maskId: "mask-2" })).toBe("videoContractMaskRequiresKeyframe");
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
        expect(errKey({ model: "grok-imagine-video" })).toBe("videoContractUnknownModel");
    });
});

describe("kling assembly per registered contract fields", () => {
    test("preview text mode: adaptive ratio sent, no top-level prompt/size/seed/generate_audio", () => {
        const { body, mode } = okBody({ model: "kling-4.5-preview", ratio: "adaptive", duration: 10, vquality: "1080", seed: 7 });
        expect(mode).toBe("text");
        expect(body).toMatchObject({ model: "kling-4.5-preview", resolution: "1080P", duration: 10, ratio: "adaptive" });
        expect("prompt" in body).toBe(false);
        expect("size" in body).toBe(false);
        expect("seed" in body).toBe(false);
        expect("generate_audio" in body).toBe(false);
        expect(body.content).toEqual([{ type: "text", text: "一只猫在草地上跑" }]);
    });

    test("preview frames: first/last roles, prompt optional; reference images and videos blocked", () => {
        const frames = okBody({ model: "kling-4.5-preview", prompt: "", imageUrls: [IMG, IMG], ratio: "auto" });
        expect(frames.mode).toBe("frames");
        expect("ratio" in frames.body).toBe(false);
        expect(frames.body.content).toEqual([
            { type: "image_url", image_url: { url: IMG }, role: "first_frame" },
            { type: "image_url", image_url: { url: IMG }, role: "last_frame" },
        ]);
        expect(errKey({ model: "kling-4.5-preview", imageUrls: [IMG], videoMode: "reference" })).toBe("videoContractReferenceImagesRejected");
        expect(errKey({ model: "kling-4.5-preview", videoUrls: [VID] })).toBe("videoContractInputCount");
        expect(errKey({ model: "kling-4.5-preview", prompt: "" })).toBe("videoContractPromptRequired");
    });

    test("kling 4.0 reference: 10 images + 5 videos ok, 11th image / 6th video blocked; watermark opt-in", () => {
        const many = Array.from({ length: 10 }, () => IMG);
        const videos = Array.from({ length: 5 }, () => VID);
        const { body, mode } = okBody({ model: "kling-video-4.0", imageUrls: many, videoUrls: videos, videoMode: "reference", ratio: "adaptive", watermark: true });
        expect(mode).toBe("reference");
        expect(body.watermark).toBe(true);
        expect((body.content as unknown[]).length).toBe(16);
        expect((body.content as Array<Record<string, unknown>>)[1]).toMatchObject({ role: "reference_image" });
        expect(errKey({ model: "kling-video-4.0", imageUrls: [...many, IMG], videoMode: "reference" })).toBe("videoContractInputCount");
        expect(errKey({ model: "kling-video-4.0", videoUrls: [...videos, VID], videoMode: "reference" })).toBe("videoContractInputCount");
        expect(errKey({ model: "kling-video-4.0", imageUrls: [IMG, IMG, IMG] })).toBe("videoContractFrameImagesTooMany");
        const noWatermark = okBody({ model: "kling-video-4.0" });
        expect("watermark" in noWatermark.body).toBe(false);
    });

    test("flash: 10 reference images (drift fix), lone first frame ok, last frame blocked, prompt cap 2500", () => {
        const many = Array.from({ length: 10 }, () => IMG);
        expect(okBody({ model: "kling-video-4.0-flash", imageUrls: many, videoMode: "reference" }).mode).toBe("reference");
        const first = okBody({ model: "kling-video-4.0-flash", prompt: "", imageUrls: [IMG] });
        expect(first.body.content).toEqual([{ type: "image_url", image_url: { url: IMG }, role: "first_frame" }]);
        expect(errKey({ model: "kling-video-4.0-flash", imageUrls: [IMG, IMG] })).toBe("videoContractLastFrameRejected");
        expect(errKey({ model: "kling-video-4.0-flash", prompt: "x".repeat(2501) })).toBe("videoContractPromptTooLong");
        expect(okBody({ model: "kling-video-4.0-flash", prompt: "x".repeat(2500) }).mode).toBe("text");
        expect(errKey({ model: "kling-video-4.0-flash", duration: 21 })).toBe("videoContractDuration");
        expect(errKey({ model: "kling-video-4.0-flash", audioUrls: [AUD] })).toBe("videoContractInputCount");
    });
});

describe("happywan / wan capability + assembly", () => {
    test("capability declarations match registered specs", () => {
        for (const id of ["happywan", "happywan-prime"]) {
            const capability = videoModelCapability(id);
            expect(capability?.contractVerified).toBe(true);
            expect(capability?.smartDuration).toBe(true);
            expect(capability?.resolutions).toEqual(["480P", "720P", "1080P"]);
            expect(capability?.minDuration).toBe(2);
            expect(capability?.maxDuration).toBe(45);
            expect(capability?.ratios).toContain("adaptive");
            expect(capability?.promptMax).toBe(25000);
            expect(capability?.imageInput.max).toBe(50);
            expect(capability?.videoInput.max).toBe(10);
            expect(capability?.audioInput.max).toBe(10);
            expect(capability?.generateAudio).toBe(true);
            expect(capability?.seed).toBe(false);
            expect(capability?.hintDefault).toContain("付费实测未做");
        }
        for (const id of ["wan3.0-video", "wan3.0-video-prime"]) {
            const capability = videoModelCapability(id);
            expect(capability?.contractVerified).toBe(true);
            // wan3.0 defaults duration=5、规格未登记智能时长 -1（happywan defaults -1 已登记保留）。
            expect(capability?.smartDuration).toBeUndefined();
            expect(capability?.hintDefault).toContain("智能时长 -1 未登记，不提供");
            expect(capability?.resolutions).toEqual(["480P", "720P", "1080P"]);
            expect(capability?.minDuration).toBe(2);
            expect(capability?.maxDuration).toBe(30);
            expect(capability?.ratios).toContain("adaptive");
            expect(capability?.ratios).not.toContain("21:9");
            expect(capability?.promptMax).toBe(20000);
            expect(capability?.imageInput.max).toBe(10);
            expect(capability?.videoInput.max).toBe(5);
            expect(capability?.audioInput.max).toBe(5);
            expect(capability?.generateAudio).toBe(true);
            expect(capability?.seed).toBe(true);
        }
    });

    test("happywan reference assembly: roles, generate_audio explicit, smart duration -1", () => {
        const { body, mode } = okBody({
            model: "happywan", prompt: "", imageUrls: [IMG], videoUrls: [VID], audioUrls: [AUD],
            videoMode: "reference", ratio: "adaptive", duration: -1, generateAudio: false,
        });
        expect(mode).toBe("reference");
        expect(body).toMatchObject({ model: "happywan", duration: -1, ratio: "adaptive", generate_audio: false, resolution: "720P" });
        expect(body.content).toEqual([
            { type: "image_url", image_url: { url: IMG }, role: "reference_image" },
            { type: "video_url", video_url: { url: VID } },
            { type: "audio_url", audio_url: { url: AUD } },
        ]);
        expect(errKey({ model: "happywan", prompt: "" })).toBe("videoContractPromptOrMediaRequired");
        expect(errKey({ model: "happywan", imageUrls: [IMG], videoUrls: [VID] })).toBe("videoContractFramesMixedReference");
        expect(errKey({ model: "happywan-prime", duration: 46 })).toBe("videoContractDuration");
        expect(errKey({ model: "happywan", prompt: "x".repeat(25001) })).toBe("videoContractPromptTooLong");
    });

    test("wan assembly: seed range, 21:9 blocked, frames roles, reference caps", () => {
        const frames = okBody({ model: "wan3.0-video", prompt: "", imageUrls: [IMG, IMG], seed: -1, ratio: "16:9" });
        expect(frames.body.seed).toBe(-1);
        expect(frames.body.generate_audio).toBe(true);
        expect((frames.body.content as Array<Record<string, unknown>>).map((item) => item.role)).toEqual(["first_frame", "last_frame"]);
        expect(errKey({ model: "wan3.0-video", seed: -2 })).toBe("videoContractWanSeedRange");
        expect(errKey({ model: "wan3.0-video-prime", ratio: "21:9" })).toBe("videoContractRatioUnsupported");
        expect(errKey({ model: "wan3.0-video", imageUrls: Array.from({ length: 11 }, () => IMG), videoMode: "reference" })).toBe("videoContractInputCount");
        expect(errKey({ model: "wan3.0-video", prompt: "x".repeat(20001) })).toBe("videoContractPromptTooLong");
        expect(errKey({ model: "wan3.0-video-prime", duration: -1 })).toBe("videoContractDuration");
        expect(errKey({ model: "wan3.0-video", duration: -1 })).toBe("videoContractDuration");
    });
});

describe("magi-2 / MiniMax H3 家族规格声明（无 contract）", () => {
    test("verification 三档机器可读区分", () => {
        expect(videoModelCapability("pixverse-video")?.verification).toBe("contract");
        for (const id of ["kling-4.5-preview", "happywan", "wan3.0-video"]) {
            expect(videoModelCapability(id)?.verification).toBe("registered-unpaid");
            expect(videoModelCapability(id)?.contractVerified).toBe(true);
        }
        for (const id of ["magi-2", "MiniMax-H3", "MiniMax-H3-Lite", "MiniMax-H3-Manju"]) {
            expect(videoModelCapability(id)?.verification).toBe("spec-generic-unpaid");
            expect(videoModelCapability(id)?.contractVerified).toBe(false);
            expect(videoModelCapability(id)?.hintDefault).toContain("规格已登记、组装通用口径、付费未验");
        }
    });

    test("magi-2 声明与登记规格逐项一致", () => {
        const capability = videoModelCapability("magi-2")!;
        expect(capability.resolutions).toEqual(["1080P"]);
        expect([capability.minDuration, capability.maxDuration]).toEqual([4, 30]);
        expect(capability.ratios).toEqual(["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]);
        expect(capability.promptMax).toBe(15000);
        expect(capability.imageInput.max).toBe(10);
        expect(capability.videoInput.max).toBe(5);
        expect(capability.audioInput.max).toBe(5);
        expect(capability.nativeAudio).toBe(true);
        expect(capability.generateAudio).toBe(false);
        expect(capability.watermark).toBe(false);
        expect(capability.seed).toBe(false);
    });

    test("H3 家族声明与登记规格逐项一致", () => {
        const h3 = videoModelCapability("MiniMax-H3")!;
        expect(h3.id).toBe("MiniMax-H3");
        expect(h3.resolutions).toEqual(["480P", "768P", "1080P", "2K"]);
        expect([h3.minDuration, h3.maxDuration]).toEqual([4, 30]);
        expect(h3.ratios).toEqual(["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]);
        expect(h3.promptMax).toBe(7000);
        expect([h3.imageInput.max, h3.videoInput.max, h3.audioInput.max, h3.mixedMediaMax]).toEqual([9, 3, 3, 12]);
        expect(h3.unavailableModes).toEqual(["regeneration_768p_to_2k", "context_ir"]);
        const lite = videoModelCapability("minimax-h3-lite")!;
        expect([lite.minDuration, lite.maxDuration]).toEqual([1, 15]);
        expect(lite.ratios).toEqual(["adaptive", "16:9", "9:16", "1:1"]);
        expect([lite.imageInput.max, lite.videoInput.max, lite.audioInput.max]).toEqual([9, 0, 3]);
        expect(lite.audioRequiresImage).toBe(true);
        const manju = videoModelCapability("MiniMax-H3-Manju")!;
        expect([manju.minDuration, manju.maxDuration]).toEqual([1, 15]);
        expect(manju.ratios).toEqual(["9:16", "16:9"]);
        expect(manju.imageInput).toEqual({ min: 1, max: 9 });
        expect(manju.audioInput.max).toBe(0);
        expect(manju.hintDefault).toContain("音频口径冲突");
        expect(manju.hintDefault).toContain("保守口径 0");
    });

    test("无 contract 模型不走契约组装", () => {
        expect(errKey({ model: "magi-2" })).toBe("videoContractUnknownModel");
        expect(errKey({ model: "MiniMax-H3" })).toBe("videoContractUnknownModel");
    });
});

describe("validateSpecVideoInput 发送前校验", () => {
    const specErr = (patch: Partial<VideoContractInput>) => validateSpecVideoInput(input(patch))?.key ?? null;

    test("magi-2 时长/画幅/参考数/prompt 越界拦截，规格内通过", () => {
        expect(specErr({ model: "magi-2", duration: 3 })).toBe("videoContractDuration");
        expect(specErr({ model: "magi-2", duration: 31 })).toBe("videoContractDuration");
        expect(specErr({ model: "magi-2", ratio: "adaptive" })).toBe("videoContractRatioUnsupported");
        expect(specErr({ model: "magi-2", imageUrls: Array.from({ length: 11 }, () => IMG), videoMode: "reference" })).toBe("videoContractInputCount");
        expect(specErr({ model: "magi-2", videoUrls: Array.from({ length: 6 }, () => VID) })).toBe("videoContractInputCount");
        expect(specErr({ model: "magi-2", audioUrls: Array.from({ length: 6 }, () => AUD) })).toBe("videoContractInputCount");
        expect(specErr({ model: "magi-2", prompt: "x".repeat(15001) })).toBe("videoContractPromptTooLong");
        expect(specErr({ model: "magi-2", imageUrls: [IMG, IMG, IMG] })).toBe("videoContractFrameImagesTooMany");
        expect(specErr({ model: "magi-2", duration: 30, ratio: "21:9", imageUrls: [IMG, IMG], prompt: "x".repeat(15000) })).toBeNull();
    });

    test("H3 混合上限与不可用模式不进校验放行面", () => {
        const images = Array.from({ length: 9 }, () => IMG);
        const videos = Array.from({ length: 3 }, () => VID);
        expect(specErr({ model: "MiniMax-H3", imageUrls: images, videoUrls: videos, videoMode: "reference", ratio: "adaptive" })).toBeNull();
        expect(specErr({ model: "MiniMax-H3", imageUrls: images, videoUrls: videos, audioUrls: [AUD], videoMode: "reference" })).toBe("videoSpecMixedMediaTooMany");
        expect(specErr({ model: "MiniMax-H3", duration: 3 })).toBe("videoContractDuration");
        expect(specErr({ model: "MiniMax-H3", prompt: "x".repeat(7001) })).toBe("videoContractPromptTooLong");
    });

    test("Lite 时长下限 1 秒、音频须带图、不收参考视频", () => {
        expect(specErr({ model: "MiniMax-H3-Lite", duration: 1, ratio: "adaptive" })).toBeNull();
        expect(specErr({ model: "MiniMax-H3-Lite", duration: 16 })).toBe("videoContractDuration");
        expect(specErr({ model: "MiniMax-H3-Lite", audioUrls: [AUD] })).toBe("videoSpecAudioRequiresImage");
        expect(specErr({ model: "MiniMax-H3-Lite", imageUrls: [IMG], audioUrls: [AUD], videoMode: "reference" })).toBeNull();
        expect(specErr({ model: "MiniMax-H3-Lite", videoUrls: [VID] })).toBe("videoContractInputCount");
        expect(specErr({ model: "MiniMax-H3-Lite", ratio: "21:9" })).toBe("videoContractRatioUnsupported");
    });

    test("Manju 参考图必填、仅两画幅、音频保守 0 拦截", () => {
        expect(specErr({ model: "MiniMax-H3-Manju", duration: 1, ratio: "9:16" })).toBe("videoContractInputCount");
        expect(specErr({ model: "MiniMax-H3-Manju", imageUrls: [IMG], ratio: "1:1" })).toBe("videoContractRatioUnsupported");
        expect(specErr({ model: "MiniMax-H3-Manju", imageUrls: [IMG], audioUrls: [AUD], ratio: "16:9", videoMode: "reference" })).toBe("videoContractInputCount");
        expect(specErr({ model: "MiniMax-H3-Manju", imageUrls: Array.from({ length: 9 }, () => IMG), ratio: "9:16", videoMode: "reference" })).toBeNull();
    });

    test("contract/未登记模型不在此校验", () => {
        expect(specErr({ model: "pixverse-video", duration: 99 })).toBeNull();
        expect(specErr({ model: "grok-imagine-video", duration: 99 })).toBeNull();
    });
});

describe("P0/P1 预检补齐（2026-12-24 泳道B）", () => {
    test("publicMediaUrlOnly 恰好 13 模型，MiniMax/HappyWan 不在名单", () => {
        const gated = Object.values(VIDEO_MODEL_CAPABILITIES).filter((item) => item.publicMediaUrlOnly).map((item) => item.id).sort();
        expect(gated).toEqual([
            "kling-video-4.0", "kling-video-4.0-flash", "magi-2",
            "pixverse-image-avatar", "pixverse-lipsync", "pixverse-motion-control",
            "pixverse-sound-effect", "pixverse-subject-swap", "pixverse-video",
            "pixverse-video-restyle", "pixverse-video-upscale",
            "wan3.0-video", "wan3.0-video-prime",
        ]);
    });

    test("本地 dataURL 参考视频/音频发送前拦截，公网 URL 放行，图片 dataURL 不受影响", () => {
        expect(errKey({ model: "pixverse-lipsync", videoUrls: [VID_LOCAL], audioUrls: [AUD] })).toBe("videoContractPublicMediaUrlOnly");
        expect(errKey({ model: "pixverse-image-avatar", imageUrls: [IMG], audioUrls: [AUD_LOCAL] })).toBe("videoContractPublicMediaUrlOnly");
        expect(errKey({ model: "kling-video-4.0", videoUrls: [VID_LOCAL], videoMode: "reference" })).toBe("videoContractPublicMediaUrlOnly");
        expect(errKey({ model: "wan3.0-video", audioUrls: [AUD_LOCAL], videoMode: "reference" })).toBe("videoContractPublicMediaUrlOnly");
        expect(validateSpecVideoInput(input({ model: "magi-2", videoUrls: [VID_LOCAL] }))?.key).toBe("videoContractPublicMediaUrlOnly");
        // 公网 URL + 图片 dataURL 正常组装；HappyWan 本地素材不拦（不在 13 名单）。
        expect(okBody({ model: "pixverse-motion-control", imageUrls: [IMG], videoUrls: [VID] }).body.content).toHaveLength(2);
        expect(okBody({ model: "happywan", videoUrls: [VID_LOCAL], videoMode: "reference", prompt: "" }).mode).toBe("reference");
        const blocked = buildContractVideoBody(input({ model: "pixverse-video-upscale", videoUrls: [VID_LOCAL] }));
        if (blocked.ok) throw new Error("expected blocked");
        expect(blocked.error.params.model).toBe("pixverse-video-upscale");
        expect(blocked.error.default).toContain("公网");
        expect(blocked.error.default).toContain("MiniMax H3");
    });

    test("pixverse img prompt 2048 上限，文生仍 5000", () => {
        expect(errKey({ imageUrls: [IMG], prompt: "x".repeat(2049) })).toBe("videoContractImgPromptTooLong");
        expect(okBody({ imageUrls: [IMG], prompt: "x".repeat(2048) }).mode).toBe("img");
        expect(okBody({ prompt: "x".repeat(5000) }).mode).toBe("text");
    });

    test("kling 4.0/flash adaptive 仅全能参考合法", () => {
        expect(errKey({ model: "kling-video-4.0", ratio: "adaptive" })).toBe("videoContractKlingAdaptiveReferenceOnly");
        expect(errKey({ model: "kling-video-4.0", ratio: "adaptive", imageUrls: [IMG] })).toBe("videoContractKlingAdaptiveReferenceOnly");
        expect(errKey({ model: "kling-video-4.0-flash", ratio: "adaptive", imageUrls: [IMG] })).toBe("videoContractKlingAdaptiveReferenceOnly");
        expect(okBody({ model: "kling-video-4.0-flash", ratio: "adaptive", imageUrls: [IMG], videoMode: "reference" }).body.ratio).toBe("adaptive");
        // preview 不在该门禁内（文生 adaptive 仍合法）。
        expect(okBody({ model: "kling-4.5-preview", ratio: "adaptive" }).body.ratio).toBe("adaptive");
    });

    test("magi-2 ratio 必填，auto/未选拦截不补默认", () => {
        const specErr = (patch: Partial<VideoContractInput>) => validateSpecVideoInput(input(patch))?.key ?? null;
        expect(specErr({ model: "magi-2", ratio: "auto" })).toBe("videoContractRatioRequired");
        expect(specErr({ model: "magi-2", ratio: "" })).toBe("videoContractRatioRequired");
        expect(specErr({ model: "magi-2", ratio: "16:9" })).toBeNull();
    });

    test("MiniMax H3 家族空 prompt 拦截、prompt 按 7000 字节预检", () => {
        const specErr = (patch: Partial<VideoContractInput>) => validateSpecVideoInput(input(patch))?.key ?? null;
        for (const model of ["MiniMax-H3", "MiniMax-H3-Lite", "MiniMax-H3-Manju"]) {
            expect(specErr({ model, prompt: "  ", imageUrls: [IMG], ratio: "16:9", videoMode: "reference" })).toBe("videoContractPromptRequiredSpec");
            // 中文 2334 字 = 7002 字节超限；2333 字 = 6999 字节放行。
            expect(specErr({ model, prompt: "猫".repeat(2334), imageUrls: [IMG], ratio: "16:9", videoMode: "reference" })).toBe("videoContractPromptTooLongBytes");
            expect(specErr({ model, prompt: "猫".repeat(2333), imageUrls: [IMG], ratio: "16:9", videoMode: "reference" })).toBeNull();
        }
        expect(videoModelCapability("MiniMax-H3-Manju")?.hintDefault).toContain("style");
        expect(videoModelCapability("MiniMax-H3-Manju")?.hintDefault).toContain("speed");
        expect(videoModelCapability("MiniMax-H3-Manju")?.hintDefault).toContain("真人武打戏");
    });

    test("Seedance 2.0 三模型识别（未声明门控）", async () => {
        const { isSeedance20Model } = await import("./video-model-contract");
        for (const id of ["seedance-2.0", "seedance-2.0-fast", "seedance_2_mini", "Seedance 2.0 Pro"]) {
            expect(isSeedance20Model(id)).toBe(true);
        }
        expect(isSeedance20Model("seedance-1-0")).toBe(false);
        expect(isSeedance20Model("kling-video-4.0")).toBe(false);
    });
});
