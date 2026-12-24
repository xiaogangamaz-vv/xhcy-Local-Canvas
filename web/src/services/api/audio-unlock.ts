import axios from "axios";

import { hexToBytes } from "@/lib/audio-generation";
import { ASR_MAX_BYTES, VOICE_CLONE_MAX_BYTES, checkAudioFileInput, checkVoiceDesignInput, parseAsrResponse, type AsrSegment } from "@/lib/canvas/audio-unlock";
import { buildApiUrl, isXhcyChannelBaseUrl, resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import { readApiErrorMessage, readAxiosError, scrubPresentedErrorText } from "./request";

/**
 * 音频解锁服务（收尾批泳道 C）：声音克隆 / 声音设计 / ASR 转写的平台原生路由接线。
 * 契约证据与未登记项见 lib/canvas/audio-unlock.ts 文件头。纪律：
 * - 全部是付费调用：billingConfirmed 不为 true 时在发请求前抛错，UI 必须先
 *   明示计费口径（音色费首次合成收取、试听按字符、ASR 按时长）再让用户确认。
 * - 不自动重试：失败/超时都可能已计费，错误原文显形，由用户决定是否重发。
 * - 响应形态未登记：防御解析 voice_id / 试听音频 / 转写文本与时间戳；
 *   解析不到就抛带响应摘要的错误，不假成功。响应带 task_id 但无结果时回
 *   pending 态明示（轮询路由未登记，不编造查询路径）。
 * - 取消走 AbortSignal 原样透传；取消只中断本地等待，上游可能已计费（UI 明示）。
 */

export type AudioUnlockOptions = { signal?: AbortSignal; billingConfirmed?: boolean };

export type VoiceCreationResult =
    | { status: "done"; voiceId: string; trialAudio?: Blob; raw: unknown }
    | { status: "pending"; taskId: string; raw: unknown };

export type TranscriptionResult = { text: string; segments: AsrSegment[]; raw: unknown };

const BILLING_NOT_CONFIRMED = "未确认计费：克隆/设计音色费在首次合成时收取、试听按字符计费、ASR 按音频时长计费。确认后再提交。";

function assertBillingConfirmed(options?: AudioUnlockOptions) {
    if (options?.billingConfirmed !== true) throw new Error(BILLING_NOT_CONFIRMED);
}

/** 原生语音渠道解析：沿用音频模型的渠道；协议不是 minimax 时提前拦截显形。 */
function resolveNativeChannel(config: AiConfig) {
    const requestConfig = resolveModelRequestConfig(config, config.audioModel || config.model);
    if (!requestConfig.baseUrl.trim()) throw new Error("未配置 ai.xhcyai.org 渠道地址，未发送请求。");
    if (!requestConfig.apiKey.trim()) throw new Error("未配置 ai.xhcyai.org API Key，先在渠道设置里填写。");
    if (requestConfig.apiFormat !== "minimax" && !isXhcyChannelBaseUrl(requestConfig.baseUrl)) {
        throw new Error("声音克隆/设计/ASR 只走 ai.xhcyai.org 的 MiniMax 原生语音路由，当前配置不是唯一渠道，未发送请求。");
    }
    return requestConfig;
}

function headers(config: AiConfig, contentType?: string) {
    return { Authorization: `Bearer ${config.apiKey}`, ...(contentType ? { "Content-Type": contentType } : {}) };
}

async function postJson(config: AiConfig, path: string, body: unknown, options?: AudioUnlockOptions): Promise<unknown> {
    try {
        const response = await axios.post<unknown>(buildApiUrl(config.baseUrl, path), body, { headers: headers(config, "application/json"), signal: options?.signal });
        return response.data;
    } catch (error) {
        throw new Error(readAxiosError(error, `请求 ${path} 失败`));
    }
}

const asRecord = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function summarize(data: unknown): string {
    try {
        return scrubPresentedErrorText(JSON.stringify(data)?.slice(0, 240) || String(data).slice(0, 240));
    } catch {
        return scrubPresentedErrorText(String(data).slice(0, 240));
    }
}

/** 业务错误信封检查：base_resp.status_code 非 0 或 error.message 存在时透原文。 */
function assertNoBusinessError(data: unknown, fallback: string) {
    const root = asRecord(data);
    const baseResp = asRecord(root?.base_resp);
    const statusCode = typeof baseResp?.status_code === "number" ? baseResp.status_code : undefined;
    if (statusCode !== undefined && statusCode !== 0) {
        const message = typeof baseResp?.status_msg === "string" && baseResp.status_msg.trim() ? baseResp.status_msg : fallback;
        throw new Error(scrubPresentedErrorText(message));
    }
    const errorMessage = readApiErrorMessage(data);
    // 成功响应也可能带 message:"success" 之类字段；只在明确 error 字段时拦截。
    if (root && "error" in root && errorMessage) throw new Error(errorMessage);
}

/**
 * 上传参考/转写音频拿 file_id：POST /v1/files/upload（multipart）。
 * multipart 字段名与 purpose 取值未在允许来源登记：按平台文件路由的
 * 通用形发送 file + purpose（purpose 由调用方显式传入），平台拒绝时
 * 错误原文显形。上传本身是否计费未登记，同样受计费确认守卫。
 */
export async function uploadAudioFileForVoice(config: AiConfig, file: Blob, purpose: string, options?: AudioUnlockOptions): Promise<string> {
    assertBillingConfirmed(options);
    const requestConfig = resolveNativeChannel(config);
    const form = new FormData();
    form.append("file", file, file instanceof File ? file.name : "audio.wav");
    form.append("purpose", purpose);
    let data: unknown;
    try {
        const response = await axios.post<unknown>(buildApiUrl(requestConfig.baseUrl, "/files/upload"), form, { headers: headers(requestConfig), signal: options?.signal });
        data = response.data;
    } catch (error) {
        throw new Error(readAxiosError(error, "音频文件上传失败"));
    }
    assertNoBusinessError(data, "音频文件上传失败");
    const root = asRecord(data);
    const inner = asRecord(root?.file) ?? asRecord(root?.data) ?? {};
    const fileId = [root?.file_id, root?.id, inner.file_id, inner.id].find((value) => typeof value === "string" && value.trim()) as string | undefined;
    if (!fileId) throw new Error(`上传响应里没有 file_id，无法继续（响应摘要：${summarize(data)}）`);
    return fileId.trim();
}

/** 防御解析克隆/设计响应：voice_id 顶层或 data 内；试听音频认 hex / data URL / demo_audio。 */
export function parseVoiceCreationResponse(data: unknown, fallbackVoiceId?: string): VoiceCreationResult {
    assertNoBusinessError(data, "音色创建失败");
    const root = asRecord(data) ?? {};
    const inner = asRecord(root.data) ?? {};
    const voiceId = [root.voice_id, inner.voice_id, fallbackVoiceId].find((value) => typeof value === "string" && value.trim()) as string | undefined;
    const taskId = [root.task_id, inner.task_id].find((value) => typeof value === "string" && value.trim()) as string | undefined;
    if (!voiceId && taskId) return { status: "pending", taskId: taskId.trim(), raw: data };
    if (!voiceId) throw new Error(`响应里没有 voice_id，未假造音色（响应摘要：${summarize(data)}）。可在音色列表里刷新确认是否已生成。`);
    let trialAudio: Blob | undefined;
    const trialHex = [inner.trial_audio, root.trial_audio, inner.audio, root.audio].find((value) => typeof value === "string" && value.trim()) as string | undefined;
    if (trialHex) {
        const bytes = hexToBytes(trialHex.trim());
        if (bytes) trialAudio = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/mpeg" });
    }
    return { status: "done", voiceId: voiceId.trim(), ...(trialAudio ? { trialAudio } : {}), raw: data };
}

/**
 * 声音克隆：上传参考音频（≤20MB）→ POST /v1/voice_clone {file_id, voice_id, model?}。
 * 「试听带模型」为规格文档登记口径，字段名按 model 发送（合成模型 id）；
 * previewText 非空时以 preview_text 发送。两者平台若不认会以原文报错显形。
 */
export async function cloneVoice(
    config: AiConfig,
    input: { file: Blob; voiceId: string; previewText?: string; trialModel?: string },
    options?: AudioUnlockOptions,
): Promise<VoiceCreationResult> {
    assertBillingConfirmed(options);
    const check = checkAudioFileInput({ size: input.file.size, type: input.file.type }, VOICE_CLONE_MAX_BYTES);
    if (!check.ok) throw new Error(check.reason === "tooLarge" ? "参考音频超过 20MB 上限，未发送。" : check.reason === "notAudio" ? "所选文件不是音频，未发送。" : "参考音频为空，未发送。");
    const voiceId = input.voiceId.trim();
    if (!voiceId) throw new Error("voice_id 不能为空：给克隆音色起一个 id 再提交。");
    const requestConfig = resolveNativeChannel(config);
    const fileId = await uploadAudioFileForVoice(config, input.file, "voice_clone", options);
    const body: Record<string, unknown> = { file_id: fileId, voice_id: voiceId };
    if (input.trialModel?.trim()) body.model = input.trialModel.trim();
    if (input.previewText?.trim()) body.preview_text = input.previewText.trim();
    const data = await postJson(requestConfig, "/voice_clone", body, options);
    return parseVoiceCreationResponse(data, voiceId);
}

/** 声音设计：POST /v1/voice_design {prompt, preview_text}（规格文档登记字段）。 */
export async function designVoice(config: AiConfig, input: { prompt: string; previewText: string }, options?: AudioUnlockOptions): Promise<VoiceCreationResult> {
    assertBillingConfirmed(options);
    const check = checkVoiceDesignInput(input);
    if (!check.ok) throw new Error(check.reason === "promptEmpty" ? "声音描述（prompt）不能为空，未发送。" : "试听文本（preview_text）不能为空，未发送。");
    const requestConfig = resolveNativeChannel(config);
    const data = await postJson(requestConfig, "/voice_design", { prompt: check.prompt, preview_text: check.previewText }, options);
    return parseVoiceCreationResponse(data);
}

/**
 * ASR 转写：上传（≤50MB）→ POST /v1/speech_to_text {model, file_id, response_format}。
 * response_format 四种枚举未登记，默认 json（要时间戳的形态）；平台不认时原文显形。
 * 响应无时间戳时 segments 为空数组，调用方明示只有纯文本。
 */
export async function transcribeAudio(config: AiConfig, input: { file: Blob; responseFormat?: string }, options?: AudioUnlockOptions): Promise<TranscriptionResult> {
    assertBillingConfirmed(options);
    const check = checkAudioFileInput({ size: input.file.size, type: input.file.type }, ASR_MAX_BYTES);
    if (!check.ok) throw new Error(check.reason === "tooLarge" ? "音频超过 50MB 上限，未发送。" : check.reason === "notAudio" ? "所选文件不是音频，未发送。" : "音频为空，未发送。");
    const requestConfig = resolveNativeChannel(config);
    const fileId = await uploadAudioFileForVoice(config, input.file, "speech_to_text", options);
    const data = await postJson(requestConfig, "/speech_to_text", { model: "Speech-to-Text", file_id: fileId, response_format: input.responseFormat?.trim() || "json" }, options);
    assertNoBusinessError(data, "语音识别失败");
    const parsed = parseAsrResponse(data);
    if (!parsed.text && !parsed.segments.length) throw new Error(`转写响应里没有文本，未假造字幕（响应摘要：${summarize(data)}）`);
    return { ...parsed, raw: data };
}
