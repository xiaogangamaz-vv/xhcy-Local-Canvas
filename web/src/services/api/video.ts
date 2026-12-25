import axios from "axios";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { readFileAsDataUrl } from "@/lib/image-utils";
import { clampVideoSeconds, computeVideoSize, inferVideoRatio } from "@/lib/media-size";
import { getMediaBlob, resolveMediaUrl, uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { imageToDataUrl } from "@/services/image-storage";
import { boolConfig, buildApiUrl, modelOptionName, resolveModelRequestConfig, resolveModelScript, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import { isAgentMediaProxyConnected, proxyVideoRequest } from "./agent-media-proxy";
import { parseImageSeed } from "./image";
import { isNetworkLayerFailure, isPlatformImageChannel } from "./image-platform-compat";
import { runModelPlugin } from "./model-plugin";
import { readApiErrorMessage, readAxiosError } from "./request";
import { buildContractVideoBody, isPublicMediaUrl, isSeedance20Model, validateSpecVideoInput, videoModelCapability } from "./video-model-contract";
import { isMinimaxVideoModel, resolveMinimaxVideoResolution } from "./video-platform-compat";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";

type VideoResponse = { id?: string; task_id?: string; status?: string; error?: { message?: string }; url?: string; result_url?: string; video_url?: string; content?: { video_url?: string; url?: string } | null };
type ApiVideoResponse = VideoResponse | { code?: number | string; data?: VideoResponse | null; msg?: string; message?: string; error?: { message?: string } };
type ApiEnvelope<T> = T | { code?: number | string; data?: T | null; msg?: string; message?: string; error?: { message?: string } };
type RequestOptions = { signal?: AbortSignal };
type VideoMediaOptions = RequestOptions & { videos?: ReferenceVideo[]; audios?: ReferenceAudio[] };
const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

export type VideoGenerationResult = { blob?: Blob; url?: string; mimeType?: string };
export type VideoGenerationTask = { id: string; provider: "openai" | "gemini" | "plugin"; model: string };
type GeminiInlineData = { bytesBase64Encoded: string; mimeType: string };
type GeminiVideoOperation = {
    name?: string;
    done?: boolean;
    error?: { message?: string };
    response?: { generateVideoResponse?: { generatedSamples?: Array<{ video?: { uri?: string } }> } };
};
export type VideoGenerationTaskState = { status: "pending" } | { status: "completed"; result: VideoGenerationResult } | { status: "failed"; error: string };

/** Results for scripted (plugin) video models, which run their own create+poll in one shot at task creation. */
const pluginVideoResults = new Map<string, VideoGenerationResult>();

function aiApiUrl(config: AiConfig, path: string) {
    return buildApiUrl(config.baseUrl, path);
}

function aiHeaders(config: AiConfig, contentType?: string) {
    return {
        Authorization: `Bearer ${config.apiKey}`,
        ...(contentType ? { "Content-Type": contentType } : {}),
    };
}

export async function requestVideoGeneration(config: AiConfig, prompt: string, references: ReferenceImage[] = [], options?: VideoMediaOptions): Promise<VideoGenerationResult> {
    return waitForVideoGenerationTask(config, await createVideoGenerationTask(config, prompt, references, options), options);
}

export async function waitForVideoGenerationTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationResult> {
    try {
        return await waitForVideoPoll(() => pollVideoGenerationTask(config, task, options), options);
    } catch (error) {
        // 用户点了停止：本地中断 + 通知上游取消，避免任务继续计费
        if (task.provider === "openai" && options?.signal?.aborted) {
            void cancelOpenAIVideoTask(resolveModelRequestConfig(config, task.model), task.id);
        }
        throw error;
    }
}

/** 轮询容错阈值：连续查不到（404）≥3 次判任务丢失；连续其它错误 ≥5 次才放弃并抛原错误。任一正常返回（pending/completed/failed）清零两个计数。 */
export const VIDEO_POLL_MISS_LIMIT = 3;
export const VIDEO_POLL_TRANSIENT_LIMIT = 5;

type VideoPollWaitOptions = RequestOptions & {
    maxAttempts?: number;
    /** 测试注入点：默认按 2.5s 节奏等待。 */
    sleep?: (signal?: AbortSignal) => Promise<void>;
};

/**
 * 反复轮询直到任务完成/失败。单次查询出错不立即判死：任务刚提交时上游可能还没落库（404）、
 * 网络也可能抖动，按上面的阈值容忍连续错误；任务自身报 failed 仍立即抛出，不被容错吞掉。
 * 240 次 × 2.5s = 10 分钟上限；慢视频任务常常超过 5 分钟，改大避免误报超时。
 */
export async function waitForVideoPoll(poll: () => Promise<VideoGenerationTaskState>, options?: VideoPollWaitOptions): Promise<VideoGenerationResult> {
    const maxAttempts = options?.maxAttempts ?? 240;
    const sleep = options?.sleep ?? ((signal?: AbortSignal) => delay(2500, signal));
    let misses = 0;
    let transients = 0;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        let state: VideoGenerationTaskState;
        try {
            state = await poll();
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            if (isVideoTaskNotFound(error)) {
                misses += 1;
                transients = 0;
                if (misses >= VIDEO_POLL_MISS_LIMIT) throw videoTaskLost();
            } else {
                transients += 1;
                misses = 0;
                if (transients >= VIDEO_POLL_TRANSIENT_LIMIT) throw error;
            }
            if (attempt === maxAttempts - 1) break;
            await sleep(options?.signal);
            continue;
        }
        misses = 0;
        transients = 0;
        if (state.status === "completed") return state.result;
        if (state.status === "failed") throw videoTaskFailed(state.error);
        if (attempt === maxAttempts - 1) break;
        await sleep(options?.signal);
    }
    throw new Error(apiText("videoTimeout", { provider: "" }));
}

export function isVideoTaskFailed(error: unknown) {
    return error instanceof Error && error.name === "VideoTaskFailed";
}

export function isVideoTaskLost(error: unknown) {
    return error instanceof Error && error.name === "VideoTaskLost";
}

/**
 * B3 提交结果未知：创建请求可能已送达并计费，但响应没取回（断连/超时/响应无任务 ID）。
 * 与明确参数拒绝（4xx）区分：派发层据此把任务标 submission_unknown 待核实，
 * 不当普通失败。建任务 POST 禁止不确定状态自动重放（防双创建双扣费）：
 * 已知需代理的平台渠道在 Agent 已连接时首次即走代理、只发一次，其余直连
 * 只发一次；查询/下载等只读回退保持原行为。用户在任务中心核实未建上后
 * 手动另开一次。
 */
export function isVideoSubmissionUnknown(error: unknown) {
    return error instanceof Error && error.name === "VideoSubmissionUnknown";
}

function videoSubmissionUnknown(message: string) {
    const error = new Error(message);
    error.name = "VideoSubmissionUnknown";
    return error;
}

function isCreateOutcomeUnknown(error: unknown) {
    if (axios.isCancel(error)) return false;
    if (axios.isAxiosError(error) && error.code === "ERR_CANCELED") return false;
    if (axios.isAxiosError(error)) {
        if (error.response) return false; // 有明确响应：参数/上游拒绝，结果确定
        return true; // 无响应：ERR_NETWORK/超时都可能已送达
    }
    return error instanceof TypeError;
}

function isVideoTaskNotFound(error: unknown) {
    return error instanceof Error && error.name === "VideoTaskNotFound";
}

function videoTaskFailed(message: string) {
    const error = new Error(message);
    error.name = "VideoTaskFailed";
    return error;
}

function videoTaskNotFound(message: string) {
    const error = new Error(message);
    error.name = "VideoTaskNotFound";
    return error;
}

function videoTaskLost() {
    const error = new Error(apiText("videoTaskLost"));
    error.name = "VideoTaskLost";
    return error;
}

export async function createVideoGenerationTask(config: AiConfig, prompt: string, references: ReferenceImage[] = [], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const selectedModel = (config.model || config.videoModel).trim();
    const requestConfig = resolveModelRequestConfig(config, selectedModel);
    const script = resolveModelScript(config, selectedModel);
    if (script) return createPluginVideoTask(requestConfig, selectedModel, script, prompt, references, options);
    assertVideoConfig(requestConfig, requestConfig.model);
    if (requestConfig.apiFormat === "gemini") return createGeminiVideoTask(requestConfig, selectedModel, prompt, references, options);
    return createOpenAIVideoTask(requestConfig, selectedModel, prompt, references, options);
}

export async function pollVideoGenerationTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    if (task.provider === "plugin") {
        const result = pluginVideoResults.get(task.id);
        return result ? { status: "completed", result } : { status: "failed", error: apiText("pluginVideoExpired") };
    }
    const requestConfig = resolveModelRequestConfig(config, task.model);
    assertVideoConfig(requestConfig, requestConfig.model);
    if (task.provider === "gemini") return pollGeminiVideoTask(requestConfig, task, options);
    return pollOpenAIVideoTask(requestConfig, task, options);
}

async function createPluginVideoTask(config: AiConfig, model: string, script: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    const refs = await Promise.all(references.map((image) => imageToDataUrl(image)));
    const videos = await Promise.all((options?.videos || []).map((video) => referenceMediaToFile(video, "ref.mp4", "invalidReferenceVideo", options)));
    const audios = await Promise.all((options?.audios || []).map((audio) => referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options)));
    const result = videoPluginResult(
        await runModelPlugin({
            capability: "video",
            script,
            config,
            prompt,
            images: refs,
            videos,
            audios,
            params: {
                seconds: normalizeVideoSeconds(config.videoSeconds),
                size: normalizeVideoSize(config.size, config.vquality),
                resolution: normalizeVideoResolution(config.vquality),
                ratio: videoAspectRatio(config.size),
                generateAudio: boolConfig(config.videoGenerateAudio, true),
                watermark: boolConfig(config.videoWatermark, false),
                mode: resolveVideoMode(config.videoMode, refs.length),
            },
            signal: options?.signal,
        }),
    );
    const id = nanoid();
    pluginVideoResults.set(id, result);
    return { id, provider: "plugin", model };
}

function videoPluginResult(result: unknown): VideoGenerationResult {
    if (result instanceof Blob) return { blob: result };
    if (typeof result === "string") return { url: result, mimeType: "video/mp4" };
    if (result && typeof result === "object") {
        const record = result as Record<string, unknown>;
        if (record.blob instanceof Blob) return { blob: record.blob };
        const url = [record.url, record.video_url, record.result_url].find((value) => typeof value === "string" && value) as string | undefined;
        if (url) return { url, mimeType: "video/mp4" };
    }
    throw new Error(apiText("scriptNoVideo"));
}

export async function storeGeneratedVideo(result: VideoGenerationResult): Promise<UploadedFile> {
    if (result.blob) return uploadMediaFile(result.blob, "video");
    if (result.url) {
        try {
            return await uploadMediaFile(result.url, "video");
        } catch {
            return { url: result.url, storageKey: "", bytes: 0, mimeType: result.mimeType || "video/mp4" };
        }
    }
    throw new Error(apiText("noPlayableVideo"));
}

// 视频接口路径：默认对齐 xhcy-one-api 的 /v1/video/generations（JSON + content 数组）。
// 若要指向 OpenAI 官方 /videos 风格的渠道，构建时用 VITE_VIDEO_PATH=/videos 覆盖。
const VIDEO_PATH = (import.meta.env.VITE_VIDEO_PATH || "/video/generations").replace(/\/+$/, "");
const videoTaskPath = (id: string) => `${VIDEO_PATH}/${encodeURIComponent(id)}`;

/**
 * 参考视频/音频 URL 解析：素材本身带公网 http(s) URL 且无本地 storageKey 时原样透传
 * （13 模型校验器只收公网 URL，下载再转 dataURL 反而必 400）；本地素材转 dataURL，
 * 由契约层对 publicMediaUrlOnly 模型发送前拦截明示（画布无上传托管换 URL）。
 */
async function resolveReferenceMediaUrl(item: { name: string; type?: string; url?: string; storageKey?: string }, fallbackName: string, errorKey: "invalidReferenceVideo" | "invalidReferenceAudio", options?: RequestOptions): Promise<string> {
    if (!item.storageKey && item.url && isPublicMediaUrl(item.url)) return item.url;
    if (!item.storageKey && item.url?.startsWith("data:")) return item.url;
    return readFileAsDataUrl(await referenceMediaToFile(item, fallbackName, errorKey, options));
}

async function buildOpenAIVideoContent(references: ReferenceImage[], options: VideoMediaOptions | undefined, mode: string) {
    const items: Array<Record<string, unknown>> = [];
    const imageUrls = await Promise.all(references.map((image) => imageToDataUrl(image)));
    if (mode === "frames") {
        if (imageUrls[0]) items.push({ type: "image_url", image_url: { url: imageUrls[0] }, role: "first_frame" });
        if (imageUrls[1]) items.push({ type: "image_url", image_url: { url: imageUrls[1] }, role: "last_frame" });
    } else {
        imageUrls.forEach((url) => items.push({ type: "image_url", image_url: { url }, role: "reference_image" }));
    }
    for (const video of options?.videos || []) {
        items.push({ type: "video_url", video_url: { url: await resolveReferenceMediaUrl(video, "ref.mp4", "invalidReferenceVideo", options) } });
    }
    for (const audio of options?.audios || []) {
        items.push({ type: "audio_url", audio_url: { url: await resolveReferenceMediaUrl(audio, "ref.mp3", "invalidReferenceAudio", options) } });
    }
    return items;
}

/**
 * 组装 OpenAI 格式视频创建请求体。平台渠道 + contractVerified 模型（PixVerse 11 +
 * Kling/HappyWan/Wan 7，见 video-model-contract）按登记 contract 字段组装：契约拒绝的
 * 字段（顶层 prompt/size 等）不发，输入组合不满足登记上限时发送前抛错（未提交、未计费）。
 * 平台渠道 + 无 contract 的规格登记模型（magi-2 / MiniMax H3 家族）先按规格校验拦截，
 * 再走通用组装且不下发未登记字段；其余模型走通用组装。付费真调用均未做（hint 明示）。
 */
async function buildOpenAIVideoBody(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<Record<string, unknown>> {
    const sentModel = modelOptionName(model);
    const capability = isPlatformImageChannel(config.baseUrl) ? videoModelCapability(sentModel) : undefined;
    if (capability?.contractVerified) {
        const [imageUrls, videoUrls, audioUrls] = await Promise.all([
            Promise.all(references.map((image) => imageToDataUrl(image))),
            Promise.all((options?.videos || []).map((video) => resolveReferenceMediaUrl(video, "ref.mp4", "invalidReferenceVideo", options))),
            Promise.all((options?.audios || []).map((audio) => resolveReferenceMediaUrl(audio, "ref.mp3", "invalidReferenceAudio", options))),
        ]);
        const result = buildContractVideoBody({
            model: sentModel,
            prompt,
            imageUrls,
            videoUrls,
            audioUrls,
            sourceVideos: (options?.videos || []).map((video) => ({ bytes: video.bytes, width: video.width, height: video.height })),
            // 契约时长不走通用 4–30 钳制（PixVerse 有 1–3 秒与 16 秒上限等档位，HappyWan/Wan 有智能时长 -1），原值交契约校验，越界发送前明示。
            duration: Math.floor(Number(config.videoSeconds)) || 6,
            vquality: config.vquality,
            // adaptive 是登记画幅枚举值（Kling/HappyWan/Wan），原样透传；其余尺寸串推断比例。
            ratio: (config.size || "").trim() === "adaptive" ? "adaptive" : inferVideoRatio(config.size || "auto"),
            videoMode: config.videoMode,
            seed: parseImageSeed(config.seed),
            generateAudio: boolConfig(config.videoGenerateAudio, true),
            watermark: boolConfig(config.videoWatermark, false),
            keyframeId: config.videoKeyframeId,
            maskId: config.videoMaskId,
            subMode: config.videoSubMode,
            modelVersion: config.videoModelVersion,
            motionMode: config.videoMotionMode,
            ttsSpeakerId: config.videoTtsSpeakerId,
            ttsContent: config.videoTtsContent,
            restyleId: config.videoRestyleId,
            originalSound: boolConfig(config.videoOriginalSound || "", false),
        });
        if (!result.ok) throw new Error(i18n.t(`apiErrors.${result.error.key}`, { ...result.error.params, defaultValue: result.error.default }));
        return result.body;
    }
    // 无 contract 的规格登记模型（magi-2 / MiniMax H3 家族，仅平台渠道）：发送前按登记
    // 规格校验拦截（时长/画幅/参考数/prompt，不静默钳制），组装走通用口径但只下发
    // 已登记面字段——不发像素 size / seed / generate_audio / watermark 等未登记字段。
    // Lite/Manju 登记模式无首尾帧，图片强制参考角色；H3 分辨率保留 720→768P 换算。
    if (capability?.verification === "spec-generic-unpaid") {
        const duration = Math.floor(Number(config.videoSeconds)) || 6;
        const specRatio = (config.size || "").trim() === "adaptive" ? "adaptive" : inferVideoRatio(config.size || "auto");
        const [specVideoUrls, specAudioUrls] = await Promise.all([
            Promise.all((options?.videos || []).map((video) => resolveReferenceMediaUrl(video, "ref.mp4", "invalidReferenceVideo", options))),
            Promise.all((options?.audios || []).map((audio) => resolveReferenceMediaUrl(audio, "ref.mp3", "invalidReferenceAudio", options))),
        ]);
        const specError = validateSpecVideoInput({
            model: sentModel,
            prompt,
            imageUrls: references.map(() => ""),
            videoUrls: specVideoUrls,
            audioUrls: specAudioUrls,
            duration,
            vquality: config.vquality,
            ratio: specRatio,
            videoMode: config.videoMode,
            generateAudio: boolConfig(config.videoGenerateAudio, true),
        });
        if (specError) throw new Error(i18n.t(`apiErrors.${specError.key}`, { ...specError.params, defaultValue: specError.default }));
        const specMode = capability.modes?.includes("first_last_frame") ? resolveVideoMode(config.videoMode, references.length) : "reference";
        const specContent = await buildOpenAIVideoContent(references, options, specMode);
        const specBody: Record<string, unknown> = {
            model: sentModel,
            prompt,
            resolution: capability.family === "minimax" ? resolveVideoResolutionForCreate(config, model) : capability.resolutions[0],
            duration,
        };
        if (specRatio && specRatio !== "auto") specBody.ratio = specRatio;
        if (specContent.length) specBody.content = specContent;
        return specBody;
    }
    // Seedance 2.0 三模型画布未补能力声明：平台渠道发送前明示拦截，不走通用组装撞校验。
    if (isPlatformImageChannel(config.baseUrl) && isSeedance20Model(sentModel)) {
        throw new Error(apiText("videoSeedance20Gated", { model: sentModel, defaultValue: `模型 ${sentModel}（Seedance 2.0）画布尚未补能力声明，当前入口未接线；请改选已声明的视频模型（如 Kling / Wan / MiniMax H3 家族）后再生成（未提交、未计费）。` }));
    }
    const mode = resolveVideoMode(config.videoMode, references.length);
    const ratio = inferVideoRatio(config.size || "16:9");
    const content = await buildOpenAIVideoContent(references, options, mode);
    const body: Record<string, unknown> = {
        model: sentModel,
        prompt,
        resolution: resolveVideoResolutionForCreate(config, model),
        duration: Number(normalizeVideoSeconds(config.videoSeconds)) || 6,
    };
    const size = normalizeVideoSize(config.size, config.vquality);
    if (size) body.size = size;
    if (ratio && ratio !== "auto") body.ratio = ratio;
    if (content.length) body.content = content;
    // seed 与图像同口径（parseImageSeed：整数文本才下发，未设置/非法即缺席）；平台 seed 为 *int64 合法字段，
    // OpenAI 格式路径（含平台）照发；Gemini 路径不发（其 seed 支持未核实）。
    const seed = parseImageSeed(config.seed);
    if (seed !== undefined) body.seed = seed;
    return body;
}

export type PixverseTtsSpeaker = { speakerId: string; name: string; gender?: string };
export type PixverseRestylePreset = { restyleId: number; name: string };

const pixverseLookupCache = new Map<string, unknown>();

/**
 * 拉契约 lookup 表（TTS 说话人 / 转绘预设风格，GET /video/pixverse/*，只读不计费）。
 * 直连网络层失败时回退 Agent 代理（与视频提交/轮询同一口径）；失败抛原文，参数面显形。
 * 结果按渠道缓存，同一会话不重复拉。
 */
async function fetchPixverseLookup<T>(config: AiConfig, path: string, parse: (payload: unknown) => T): Promise<T> {
    const cacheKey = `${config.baseUrl}|${path}`;
    const cached = pixverseLookupCache.get(cacheKey);
    if (cached !== undefined) return cached as T;
    let payload: unknown;
    try {
        payload = (await axios.get(aiApiUrl(config, path), { headers: aiHeaders(config) })).data;
    } catch (error) {
        if (!isNetworkLayerFailure(error)) throw new Error(readAxiosError(error, apiText("videoLookupFailed", { defaultValue: "拉取平台选项表失败" })));
        const proxied = await proxyVideoRequest({ baseUrl: config.baseUrl, apiKey: config.apiKey, method: "GET", path });
        if (!proxied) throw new Error(readAxiosError(error, apiText("videoLookupFailed", { defaultValue: "拉取平台选项表失败" })));
        if (proxied.status < 200 || proxied.status >= 300) throw new Error(readApiErrorMessage(proxied.data) || apiText("videoLookupFailed", { defaultValue: "拉取平台选项表失败" }));
        payload = proxied.data;
    }
    const parsed = parse(payload);
    pixverseLookupCache.set(cacheKey, parsed);
    return parsed;
}

export function fetchPixverseTtsSpeakers(config: AiConfig): Promise<PixverseTtsSpeaker[]> {
    return fetchPixverseLookup(config, "/video/pixverse/tts-speakers", (payload) => {
        const speakers = (payload as { speakers?: Array<{ speaker_id?: string; name?: string; gender?: string }> })?.speakers || [];
        return speakers.filter((item) => item.speaker_id).map((item) => ({ speakerId: String(item.speaker_id), name: item.name || String(item.speaker_id), gender: item.gender }));
    });
}

export function fetchPixverseRestylePresets(config: AiConfig): Promise<PixverseRestylePreset[]> {
    return fetchPixverseLookup(config, "/video/pixverse/restyle-list", (payload) => {
        const presets = (payload as { presets?: Array<{ restyle_id?: number; name?: string }> })?.presets || [];
        return presets.filter((item) => Number(item.restyle_id) >= 1).map((item) => ({ restyleId: Number(item.restyle_id), name: item.name || String(item.restyle_id) }));
    });
}

/**
 * 创建失败按状态码区分重试引导（PR #399 口径）：400 参数/内容/素材拒绝不进成功率
 * 分母，原样重试无用、须改参数；502 上游/传输暂时不可用，可稍后原样重试。
 * 原文保留在引导之后，不吞平台报错。
 */
export function videoCreateErrorGuidance(status: number | undefined, detail: string, model: string): string {
    if (status === 400) {
        return apiText("videoCreateRejected400", { model, detail, defaultValue: `模型 ${model} 的请求被平台拒绝（400 参数/内容/素材不合规，不计入成功率分母）：请按报错改参数/素材后再生成，原样重试不会成功。平台原文：${detail}` });
    }
    if (status === 502) {
        return apiText("videoCreateUpstream502", { model, detail, defaultValue: `模型 ${model} 的上游暂时不可用（502）：参数本身未被拒绝，可稍后原样重试；连续失败再换模型。平台原文：${detail}` });
    }
    return detail;
}

async function createOpenAIVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const body = await buildOpenAIVideoBody(config, model, prompt, references, options);
    // B3：建任务 POST 只发一次，禁止丢响应后换路径自动重放（平台可能建两个任务双扣费）。
    // 平台渠道浏览器直连会被跨域预检拒绝、属已知需代理：Agent 已连接时首次即走代理；
    // 其余情况直连一次。两条路径丢响应都标 submission_unknown 待核实，不自动再发。
    if (isPlatformImageChannel(config.baseUrl) && isAgentMediaProxyConnected()) {
        const proxied = await proxyVideoRequest({ baseUrl: config.baseUrl, apiKey: config.apiKey, method: "POST", path: VIDEO_PATH, body }, options);
        // 代理传输层没取回结果：请求可能已被转发并受理，标未知待核实，不改走直连重发。
        if (!proxied) throw videoSubmissionUnknown(apiText("videoSubmissionUnknownProxy", { defaultValue: "经本地 Agent 提交视频任务后没取回结果：任务可能已受理并计费，也可能未送达。已停止自动重试，请到任务中心核实（填已核实的上游 ID 续查，或确认未建上后手动另开一次）。" }));
        if (proxied.status < 200 || proxied.status >= 300) throw new Error(videoCreateErrorGuidance(proxied.status, readApiErrorMessage(proxied.data) || apiText("videoTaskCreateFailed"), model));
        const created = unwrapVideoResponse(proxied.data as ApiVideoResponse);
        const taskId = readVideoTaskId(created);
        if (!taskId) throw videoSubmissionUnknown(apiText("noVideoTaskId"));
        return { id: taskId, provider: "openai", model };
    }
    try {
        const created = unwrapVideoResponse((await axios.post<ApiVideoResponse>(aiApiUrl(config, VIDEO_PATH), body, { headers: aiHeaders(config, "application/json"), signal: options?.signal })).data);
        const taskId = readVideoTaskId(created);
        if (!taskId) throw videoSubmissionUnknown(apiText("noVideoTaskId"));
        return { id: taskId, provider: "openai", model };
    } catch (error) {
        if (isVideoSubmissionUnknown(error)) throw error;
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        const detail = videoCreateErrorGuidance(status, readAxiosError(error, apiText("videoTaskCreateFailed")), model);
        // 无响应（断连/超时/跨域拦截无法区分是否送达）：可能已受理，标未知待核实，
        // 不冒充确定失败，也不再经代理自动重发；核实入口在任务中心。
        if (isCreateOutcomeUnknown(error)) throw videoSubmissionUnknown(apiText("videoSubmissionUnknownDirect", { detail, defaultValue: `提交视频任务后没取回结果（${detail}）：任务可能已受理并计费，也可能未送达。已停止自动重试，请到任务中心核实后再决定是否手动另开一次；平台渠道请先启动本地 Agent 再生成。` }));
        throw new Error(detail);
    }
}

// 上游完成/失败状态的词表：不同网关给的词不一样（completed / success / succeeded / SUCCESS；failed / timeout / expired / cancelled）。
// 归一化后判定，避免只认 "completed" 导致失败任务一直轮询到超时。
const VIDEO_COMPLETED_STATUS = new Set(["completed", "complete", "succeeded", "success", "done", "finished"]);
const VIDEO_FAILED_STATUS = new Set(["failed", "failure", "error", "cancelled", "canceled", "timeout", "timed_out", "expired"]);

async function pollOpenAIVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const video = unwrapVideoResponse(await fetchOpenAIVideoPayload(config, task, options));
        // 有些网关失败时直接把 error 放在响应里，不一定改 status；先认 error。
        const failure = readApiErrorMessage(video.error?.message);
        if (failure) return { status: "failed", error: failure };
        const url = videoResultUrl(video);
        if (url) {
            // 平台自有成片地址（content.url 指回渠道自身的 …/content 路由）是要鉴权的：无鉴权直下
            // 只会拿到 401 的 JSON 错误体（还会被当成视频存下来，节点黑屏 0:00）。这类地址必须走
            // 带 Key 的取内容通道（直连 → Agent 代理二进制回退），与 status 完成分支同一口径。
            if (isChannelContentUrl(config, url)) return { status: "completed", result: { blob: await fetchOpenAIVideoContent(config, task, options) } };
            return { status: "completed", result: await videoResultFromUrl(url, options) };
        }
        const status = String(video.status || "").trim().toLowerCase();
        if (VIDEO_COMPLETED_STATUS.has(status)) {
            return { status: "completed", result: { blob: await fetchOpenAIVideoContent(config, task, options) } };
        }
        if (VIDEO_FAILED_STATUS.has(status)) return { status: "failed", error: apiText("videoGenerationFailed") };
        return { status: "pending" };
    } catch (error) {
        // 404 在这一层标记：原始 axios 错误的 response.status 到这里还完整，再往外 readAxiosError 会把状态压成文案，
        // 等待层就分不清「任务还没落库/已丢失」和普通瞬时错误了。代理回退里已标记好的同名错误原样透传。
        if (isVideoTaskNotFound(error)) throw error;
        if (axios.isAxiosError(error) && error.response?.status === 404) throw videoTaskNotFound(readAxiosError(error, apiText("videoTaskQueryFailed")));
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
}

/**
 * 取一次任务状态 payload：直连网络层失败时回退 Agent 代理（契约见 /agent/video/request）。
 * 代理回 404 在这里就标记 VideoTaskNotFound（与直连 404 同口径）；代理未连接或传输失败时
 * 抛回原直连错误，等待层的轮询容错照常计数，不在这里编造状态。
 */
async function fetchOpenAIVideoPayload(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<ApiVideoResponse> {
    try {
        return (await axios.get<ApiVideoResponse>(aiApiUrl(config, videoTaskPath(task.id)), { headers: aiHeaders(config), signal: options?.signal })).data;
    } catch (error) {
        if (!isNetworkLayerFailure(error)) throw error;
        const proxied = await proxyVideoRequest({ baseUrl: config.baseUrl, apiKey: config.apiKey, method: "GET", path: videoTaskPath(task.id) }, options);
        if (!proxied) throw error;
        if (proxied.status === 404) throw videoTaskNotFound(readApiErrorMessage(proxied.data) || apiText("videoTaskQueryFailed"));
        if (proxied.status < 200 || proxied.status >= 300) throw new Error(readApiErrorMessage(proxied.data) || apiText("videoTaskQueryFailed"));
        return proxied.data as ApiVideoResponse;
    }
}

/** 下载成片：与状态查询同一回退口径，代理二进制直回 Blob 后照常走 assertVideoBlob 校验。 */
async function fetchOpenAIVideoContent(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<Blob> {
    try {
        const content = await axios.get<Blob>(aiApiUrl(config, `${videoTaskPath(task.id)}/content`), { headers: aiHeaders(config), responseType: "blob", signal: options?.signal });
        await assertVideoBlob(content.data);
        return content.data;
    } catch (error) {
        if (!isNetworkLayerFailure(error)) throw error;
        const proxied = await proxyVideoRequest({ baseUrl: config.baseUrl, apiKey: config.apiKey, method: "GET", path: `${videoTaskPath(task.id)}/content`, binary: true }, options);
        if (!proxied) throw error;
        await assertVideoBlob(proxied);
        return proxied;
    }
}

// 本地中断后通知上游取消，避免已经提交的任务在后台继续跑并计费。尽力而为，失败不影响本地中断。
async function cancelOpenAIVideoTask(config: AiConfig, taskId: string) {
    try {
        await axios.delete(aiApiUrl(config, videoTaskPath(taskId)), { headers: aiHeaders(config) });
    } catch {
        // 直连失败（跨域拦截等）时经 Agent 代理再补一次；仍是尽力而为，全部吞掉。
        try {
            await proxyVideoRequest({ baseUrl: config.baseUrl, apiKey: config.apiKey, method: "DELETE", path: videoTaskPath(taskId) });
        } catch {
            // 上游不支持取消或已结束：忽略
        }
    }
}

async function videoResultFromUrl(url: string, options?: RequestOptions): Promise<VideoGenerationResult> {
    try {
        const response = await axios.get<Blob>(withLocalProxy(url), { responseType: "blob", signal: options?.signal });
        await assertVideoBlob(response.data);
        return { blob: response.data };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        return { url, mimeType: "video/mp4" };
    }
}

async function createGeminiVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const images = await Promise.all(references.map((image) => imageToDataUrl(image)));
    const videos = await Promise.all((options?.videos || []).map((video) => referenceMediaToFile(video, "ref.mp4", "invalidReferenceVideo", options)));
    const audios = await Promise.all((options?.audios || []).map((audio) => referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options)));
    const mode = resolveVideoMode(config.videoMode, images.length);
    const instance: Record<string, unknown> = { prompt };
    if (mode === "frames") {
        if (images[0]) instance.image = parseDataUrlInline(images[0]);
        if (images[1]) instance.lastFrame = parseDataUrlInline(images[1]);
    } else {
        instance.referenceImages = images.map((dataUrl) => ({ image: parseDataUrlInline(dataUrl), referenceType: "asset" }));
    }
    if (videos[0]) instance.video = await fileToGeminiInline(videos[0]);
    if (audios[0]) instance.audio = await fileToGeminiInline(audios[0]);
    try {
        const created = unwrapEnvelope((await axios.post<ApiEnvelope<GeminiVideoOperation>>(geminiVideoUrl(config, model, "predictLongRunning"), {
            instances: [instance],
            parameters: {
                aspectRatio: videoAspectRatio(config.size),
                durationSeconds: Number(normalizeVideoSeconds(config.videoSeconds)) || 6,
                resolution: normalizeVideoResolution(config.vquality),
                generateAudio: boolConfig(config.videoGenerateAudio, true),
                addWatermark: boolConfig(config.videoWatermark, false),
            },
        }, { headers: geminiVideoHeaders(config), signal: options?.signal })).data, apiText("noVideoTask"));
        if (!created.name) throw videoSubmissionUnknown(apiText("noVideoTaskId"));
        return { id: created.name, provider: "gemini", model };
    } catch (error) {
        if (isVideoSubmissionUnknown(error)) throw error;
        const detail = readAxiosError(error, apiText("videoTaskCreateFailed"));
        if (isCreateOutcomeUnknown(error)) throw videoSubmissionUnknown(detail);
        throw new Error(detail);
    }
}

async function pollGeminiVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const state = unwrapEnvelope((await axios.get<ApiEnvelope<GeminiVideoOperation>>(geminiOperationUrl(config, task.id), { headers: geminiVideoHeaders(config), signal: options?.signal })).data, apiText("videoTaskQueryFailed"));
        if (state.error) return { status: "failed", error: readApiErrorMessage(state.error.message) || apiText("videoGenerationFailed") };
        if (!state.done) return { status: "pending" };
        const uri = state.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
        if (!uri) return { status: "failed", error: apiText("noPlayableVideo") };
        const url = uri.includes("key=") ? uri : `${uri}${uri.includes("?") ? "&" : "?"}key=${config.apiKey}`;
        return { status: "completed", result: await videoResultFromUrl(url, options) };
    } catch (error) {
        // 同 pollOpenAIVideoTask：404 在状态最可靠的这一层标记成具名错误，交给等待层计数判丢失。
        if (axios.isAxiosError(error) && error.response?.status === 404) throw videoTaskNotFound(readAxiosError(error, apiText("videoTaskQueryFailed")));
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
}

function assertVideoConfig(config: AiConfig, model: string) {
    if (!model) throw new Error(apiText("videoModelRequired"));
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
}

function geminiVideoBaseUrl(config: Pick<AiConfig, "baseUrl">) {
    const normalizedBaseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    return lowerBaseUrl.endsWith("/v1") || lowerBaseUrl.endsWith("/v1beta") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1beta`;
}

function geminiVideoUrl(config: Pick<AiConfig, "baseUrl">, model: string, action: string) {
    return withLocalProxy(`${geminiVideoBaseUrl(config)}/models/${encodeURIComponent(modelOptionName(model).replace(/^models\//, ""))}:${action}`);
}

function geminiOperationUrl(config: Pick<AiConfig, "baseUrl">, name: string) {
    return withLocalProxy(`${geminiVideoBaseUrl(config)}/${name.replace(/^\//, "")}`);
}

function geminiVideoHeaders(config: Pick<AiConfig, "apiKey">) {
    return { "x-goog-api-key": config.apiKey, "Content-Type": "application/json" };
}

function videoAspectRatio(size: string) {
    const ratio = inferVideoRatio(size);
    return ratio === "auto" ? "16:9" : ratio;
}

function parseDataUrlInline(dataUrl: string, fallbackType = "image/png"): GeminiInlineData {
    const match = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    return { bytesBase64Encoded: match?.[2] || "", mimeType: match?.[1] || fallbackType };
}

async function fileToGeminiInline(file: File): Promise<GeminiInlineData> {
    return parseDataUrlInline(await readFileAsDataUrl(file), file.type || "application/octet-stream");
}

async function referenceMediaToFile(item: { name: string; type?: string; url?: string; storageKey?: string }, fallbackName: string, errorKey: "invalidReferenceVideo" | "invalidReferenceAudio", options?: RequestOptions) {
    let blob = item.storageKey ? await getMediaBlob(item.storageKey) : null;
    if (!blob) {
        const url = item.storageKey ? await resolveMediaUrl(item.storageKey, item.url || "") : item.url || "";
        if (!url) throw new Error(apiText(errorKey));
        try {
            blob = await (await fetch(url, { signal: options?.signal })).blob();
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            throw new Error(apiText(errorKey));
        }
    }
    if (!blob.size) throw new Error(apiText(errorKey));
    return new File([blob], item.name || fallbackName, { type: item.type || blob.type || "application/octet-stream" });
}

function normalizeVideoSeconds(value: string) {
    return clampVideoSeconds(value);
}

function resolveVideoMode(mode: string | undefined, imageCount: number) {
    if (mode === "reference" || imageCount > 2) return "reference";
    return "frames";
}

function normalizeVideoSize(value: string, resolution?: string) {
    if (value === "auto") return null;
    if (/^\d+x\d+$/.test(value || "")) return value;
    const ratio = inferVideoRatio(value || "16:9");
    if (ratio === "auto") return null;
    return computeVideoSize(resolution || "720", ratio);
}

function normalizeVideoResolution(value: string) {
    if (value === "low") return "480p";
    if (value === "auto" || value === "high" || value === "medium") return "720p";
    if (/^[24]k$/i.test(value.trim())) return value.trim().toUpperCase();
    const resolution = value.replace(/p$/i, "") || "720";
    return `${resolution}p`;
}

// 平台 MiniMax 视频模型只认大写四档（480P/768P/1080P/2K），小写 480p 在平台入口即被 400；
// 720p 无独立档，按最接近的 768P 发送（按 768P 计费）；换算不出的值发送前报中文错，不发出去撞 400。
// 只对平台渠道生效，Gemini 路径与脚本路径不动。
function resolveVideoResolutionForCreate(config: AiConfig, model: string) {
    const sentModel = modelOptionName(model);
    if (isPlatformImageChannel(config.baseUrl) && isMinimaxVideoModel(sentModel)) {
        const resolved = resolveMinimaxVideoResolution(config.vquality);
        if (resolved === undefined) throw new Error(apiText("minimaxVideoResolutionUnsupported", { model: sentModel, value: config.vquality || "" }));
        return resolved;
    }
    return normalizeVideoResolution(config.vquality);
}

function unwrapVideoResponse(payload: ApiVideoResponse) {
    return unwrapEnvelope(payload, apiText("noVideoTask"));
}

// 平台自有形态的创建响应只给扁平 task_id，没有 id 字段（videoTaskJSON）；Ark 兼容路由才给 id。
// 两条路都认：id 优先，缺失时读 task_id；都没有才报「没有返回任务 ID」。
function readVideoTaskId(created: VideoResponse): string | undefined {
    return created.id || created.task_id || undefined;
}

function unwrapEnvelope<T>(payload: ApiEnvelope<T>, emptyMessage: string): T {
    if (!payload) throw new Error(emptyMessage);
    if (typeof payload === "object" && "code" in payload && payload.code !== undefined) {
        if (payload.code !== 0 && payload.code !== "0") throw new Error(readApiErrorMessage(payload) || apiText("requestFailed"));
        if (!payload.data) throw new Error(emptyMessage);
        return payload.data;
    }
    return payload as T;
}

function videoResultUrl(payload: VideoResponse) {
    return [payload.video_url, payload.result_url, payload.url, payload.content?.video_url, payload.content?.url].find((url) => typeof url === "string" && (isPublicMediaUrl(url) || /\.mp4(\?|#|$)/i.test(url)));
}

/** 结果 URL 是否指回渠道自身的取内容路由（同源且路径以 /content 结尾）：这类地址要带渠道 Key 才能下到真视频，无鉴权直下只有错误体。 */
function isChannelContentUrl(config: AiConfig, url: string): boolean {
    try {
        const target = new URL(url);
        return target.origin === new URL(config.baseUrl).origin && target.pathname.endsWith("/content");
    } catch {
        return false;
    }
}

// 错误呈现统一走 services/api/request 的共享实现（readApiErrorMessage / readAxiosError），本文件不再自带副本。

async function assertVideoBlob(blob: Blob) {
    if (!blob.type.includes("json")) return;
    let payload: { code?: number; msg?: string; error?: { message?: string } };
    try {
        payload = JSON.parse(await blob.text()) as { code?: number; msg?: string; error?: { message?: string } };
    } catch {
        return;
    }
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(readApiErrorMessage(payload) || apiText("videoDownloadFailed"));
    if (payload.error?.message) throw new Error(readApiErrorMessage(payload.error.message) || payload.error.message);
}

function delay(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
            "abort",
            () => {
                clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
        );
    });
}
