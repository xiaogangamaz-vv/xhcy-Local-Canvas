import axios from "axios";

import i18n from "@/i18n";
import { audioMimeType, buildMinimaxSpeechBody, hexToBytes, isDedicatedMinimaxSpeechModel, isMinimaxAudioFormat, normalizeAudioFormatValue, normalizeAudioSpeedValue, normalizeAudioVoiceValue, normalizeMinimaxAudioSpeedValue } from "@/lib/audio-generation";
import { uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { buildApiUrl, resolveModelRequestConfig, resolveModelScript, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import { tryAgentAudioGetVoice, tryAgentAudioSpeech, tryAgentAudioT2a } from "./agent-media-proxy";
import { isNetworkLayerFailure } from "./image-platform-compat";
import { runModelPlugin } from "./model-plugin";

type RequestOptions = { signal?: AbortSignal };
const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

function aiApiUrl(config: AiConfig, path: string) {
    return buildApiUrl(config.baseUrl, path);
}

function aiHeaders(config: AiConfig) {
    return {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
    };
}

export async function requestAudioGeneration(config: AiConfig, prompt: string, options?: RequestOptions): Promise<Blob> {
    const requestConfig = resolveModelRequestConfig(config, config.model || config.audioModel);
    const model = requestConfig.model.trim();
    const format = normalizeAudioFormatValue(config.audioFormat);
    const script = resolveModelScript(config, config.model || config.audioModel);
    if (script) {
        if (!model) throw new Error(apiText("audioModelRequired"));
        if (!requestConfig.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
        if (!requestConfig.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
        try {
            const result = await runModelPlugin({
                capability: "audio",
                script,
                config: requestConfig,
                prompt,
                params: { voice: normalizeAudioVoiceValue(config.audioVoice), format, speed: Number(normalizeAudioSpeedValue(config.audioSpeed)), instructions: config.audioInstructions.trim() },
                signal: options?.signal,
            });
            return await audioPluginBlob(result, format);
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("audioGenerationFailed")));
        }
    }
    assertAudioConfig(requestConfig, model);
    // 显形护栏：平台对 speech-2.8-hd / speech-2.8-turbo 在通用 /audio/speech 上按模型名硬拒
    // （400「only available on its speech route」）；渠道协议不是原生时提前拦下并说清改法，
    // 不把请求发出去吃平台的 400。本入口同时是配音的共用入口，护栏对配音同样生效。
    if (isDedicatedMinimaxSpeechModel(model) && requestConfig.apiFormat !== "minimax") {
        throw new Error(apiText("minimaxSpeechProtocolRequired", { model }));
    }
    if (requestConfig.apiFormat === "minimax") return requestMinimaxSpeech(requestConfig, model, prompt, options);
    const instructions = config.audioInstructions.trim();

    try {
        const response = await axios.post<Blob>(
            aiApiUrl(requestConfig, "/audio/speech"),
            {
                model,
                input: prompt,
                voice: normalizeAudioVoiceValue(config.audioVoice),
                response_format: format,
                speed: Number(normalizeAudioSpeedValue(config.audioSpeed)),
                ...(instructions ? { instructions } : {}),
            },
            { headers: aiHeaders(requestConfig), responseType: "blob", signal: options?.signal },
        );
        await assertAudioBlob(response.data);
        return response.data.type.startsWith("audio/") ? response.data : new Blob([response.data], { type: audioMimeType(format) });
    } catch (error) {
        // 直连死在网络层（跨域预检被拒、断网等）且本地 Agent 已连接时，回退 Agent 代理重发一次；
        // 超时不回退——请求可能已送达并计费。代理的错误原文直接抛，不再过 readAxiosError 压成泛化文案。
        if (isNetworkLayerFailure(error)) {
            const proxied = await tryAgentAudioSpeech(
                {
                    baseUrl: requestConfig.baseUrl,
                    apiKey: requestConfig.apiKey,
                    model,
                    input: prompt,
                    voice: normalizeAudioVoiceValue(config.audioVoice),
                    responseFormat: format,
                    speed: Number(normalizeAudioSpeedValue(config.audioSpeed)),
                    ...(instructions ? { instructions } : {}),
                },
                options,
            );
            if (proxied) {
                await assertAudioBlob(proxied);
                return proxied.type.startsWith("audio/") ? proxied : new Blob([proxied], { type: audioMimeType(format) });
            }
        }
        throw new Error(readAxiosError(error, apiText("audioGenerationFailed")));
    }
}

/**
 * MiniMax 原生语音分支：POST {baseUrl}/t2a_v2，body 是 MiniMax 原生形（text / voice_setting /
 * audio_setting），响应是 JSON、音频在 data.audio（hex）——与 OpenAI 形的二进制直回完全不同。
 * 平台错误 JSON 的 error.message 原文透出（readAxiosError / readApiErrorMessage），不压成泛化文案。
 * 直连死在网络层时经 Agent 代理重发一次，纪律与 OpenAI 形音频代理一致：仅网络层失败回退，
 * 超时/取消不回退，Agent 未连接时原直连错误显形。
 */
async function requestMinimaxSpeech(requestConfig: AiConfig, model: string, prompt: string, options?: RequestOptions): Promise<Blob> {
    const format = normalizeAudioFormatValue(requestConfig.audioFormat);
    if (!isMinimaxAudioFormat(format)) throw new Error(apiText("minimaxAudioFormatUnsupported", { format: format.toUpperCase() }));
    const voiceId = requestConfig.audioVoice.trim();
    if (!voiceId) throw new Error(apiText("minimaxVoiceRequired"));
    const body = buildMinimaxSpeechBody({ model, text: prompt, voiceId, speed: Number(normalizeMinimaxAudioSpeedValue(requestConfig.audioSpeed)), format });
    let data: unknown;
    try {
        const response = await axios.post<unknown>(aiApiUrl(requestConfig, "/t2a_v2"), body, { headers: aiHeaders(requestConfig), signal: options?.signal });
        data = response.data;
    } catch (error) {
        if (isNetworkLayerFailure(error)) {
            const proxied = await tryAgentAudioT2a({ baseUrl: requestConfig.baseUrl, apiKey: requestConfig.apiKey, body }, options);
            if (proxied) {
                if (proxied.status < 200 || proxied.status >= 300) throw new Error(readApiErrorMessage(proxied.data) || apiText("audioGenerationFailed"));
                return parseMinimaxSpeechResponse(proxied.data, format);
            }
        }
        throw new Error(readAxiosError(error, apiText("audioGenerationFailed")));
    }
    return parseMinimaxSpeechResponse(data, format);
}

/** 原生响应解析：音频在 data.audio（hex 字符串），解码后按 format 的 MIME 造 Blob，走既有落节点链。缺失/为空/解不开都抛明确错误，不假成功。 */
function parseMinimaxSpeechResponse(data: unknown, format: string): Blob {
    const record = data && typeof data === "object" ? (data as { data?: { audio?: unknown } }) : null;
    const audio = typeof record?.data?.audio === "string" ? record.data.audio : "";
    if (!audio) {
        let summary = "";
        try {
            summary = JSON.stringify(data)?.slice(0, 200) || "";
        } catch {
            summary = "";
        }
        throw new Error(apiText("minimaxAudioMissing", { summary: summary || String(data).slice(0, 200) }));
    }
    const bytes = hexToBytes(audio);
    if (!bytes) throw new Error(apiText("minimaxAudioUndecodable"));
    return new Blob([bytes.buffer as ArrayBuffer], { type: audioMimeType(format) });
}

async function audioPluginBlob(result: unknown, format: string): Promise<Blob> {
    if (result instanceof Blob) return result.type.startsWith("audio/") ? result : new Blob([result], { type: audioMimeType(format) });
    let source = "";
    if (typeof result === "string") source = result;
    else if (result && typeof result === "object") {
        const record = result as Record<string, unknown>;
        source = typeof record.b64_json === "string" ? record.b64_json : typeof record.data === "string" ? record.data : typeof record.url === "string" ? record.url : "";
    }
    if (!source) throw new Error(apiText("scriptNoAudio"));
    const url = source.startsWith("data:") || /^https?:/i.test(source) ? source : `data:${audioMimeType(format)};base64,${source}`;
    const blob = await (await fetch(withLocalProxy(url))).blob();
    return blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audioMimeType(format) });
}

export type MinimaxVoice = { voiceId: string; label: string };
export type MinimaxVoiceGroups = { system: MinimaxVoice[]; cloning: MinimaxVoice[]; generation: MinimaxVoice[] };

/**
 * 拉取 MiniMax 音色列表：POST {baseUrl}/v1/get_voice {voice_type:"all"}，响应是上游 JSON 原样透传
 * （system_voice / voice_cloning / voice_generation 三数组，每项至少有 voice_id；平台无默认音色、
 * 无服务端兜底，不从列表里取 id 就没有合法音色）。直连死在网络层时经 Agent 代理重发一次，
 * 纪律与原生语音一致：仅网络层失败回退，超时/取消不回退。平台业务错误透原文。
 */
export async function fetchMinimaxVoices(config: AiConfig, options?: RequestOptions): Promise<MinimaxVoiceGroups> {
    const requestConfig = resolveModelRequestConfig(config, config.model || config.audioModel);
    if (!requestConfig.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!requestConfig.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    let data: unknown;
    try {
        const response = await axios.post<unknown>(aiApiUrl(requestConfig, "/get_voice"), { voice_type: "all" }, { headers: aiHeaders(requestConfig), signal: options?.signal });
        data = response.data;
    } catch (error) {
        if (isNetworkLayerFailure(error)) {
            const proxied = await tryAgentAudioGetVoice({ baseUrl: requestConfig.baseUrl, apiKey: requestConfig.apiKey }, options);
            if (proxied) {
                if (proxied.status < 200 || proxied.status >= 300) throw new Error(readApiErrorMessage(proxied.data) || apiText("minimaxVoicesFailed"));
                return parseMinimaxVoiceList(proxied.data);
            }
        }
        throw new Error(readAxiosError(error, apiText("minimaxVoicesFailed")));
    }
    return parseMinimaxVoiceList(data);
}

/** 解析 get_voice 响应：三数组各取 voice_id（label 优先取 voice_name/name，没有则用 id 本身）；非法形态返回空组，不假造音色。 */
export function parseMinimaxVoiceList(data: unknown): MinimaxVoiceGroups {
    const record = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    const readGroup = (value: unknown): MinimaxVoice[] => {
        if (!Array.isArray(value)) return [];
        const voices: MinimaxVoice[] = [];
        for (const item of value) {
            if (!item || typeof item !== "object") continue;
            const entry = item as Record<string, unknown>;
            const voiceId = typeof entry.voice_id === "string" ? entry.voice_id.trim() : "";
            if (!voiceId) continue;
            const name = typeof entry.voice_name === "string" && entry.voice_name.trim() ? entry.voice_name.trim() : typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : "";
            voices.push({ voiceId, label: name ? `${name}（${voiceId}）` : voiceId });
        }
        return voices;
    };
    return { system: readGroup(record.system_voice), cloning: readGroup(record.voice_cloning), generation: readGroup(record.voice_generation) };
}

export async function storeGeneratedAudio(blob: Blob, format = "mp3"): Promise<UploadedFile> {
    const audio = blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audioMimeType(format) });
    return uploadMediaFile(audio, "audio");
}

function assertAudioConfig(config: AiConfig, model: string) {
    if (!model) throw new Error(apiText("audioModelRequired"));
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    if (config.apiFormat === "gemini") throw new Error(apiText("geminiAudioUnsupported"));
}

async function assertAudioBlob(blob: Blob) {
    if (!blob.type.includes("json")) return;
    let payload: { code?: number; msg?: string; error?: { message?: string } };
    try {
        payload = JSON.parse(await blob.text()) as { code?: number; msg?: string; error?: { message?: string } };
    } catch {
        return;
    }
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(payload.msg || apiText("audioGenerationFailed"));
    if (payload.error?.message) throw new Error(payload.error.message);
}

function readApiErrorMessage(value: unknown): string {
    if (!value) return "";
    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);
            const inner = readApiErrorMessage(parsed) || value;
            if (inner === value && typeof parsed === "object" && Object.keys(parsed).length === 0) return "";
            return inner;
        } catch {
            if (/<[a-z][\s\S]*>/i.test(value)) return apiText("htmlError", { preview: `${value.slice(0, 80)}...` });
            return value;
        }
    }
    if (typeof value !== "object") return "";
    const payload = value as { msg?: unknown; message?: unknown; error?: unknown; detail?: unknown };
    const errorMsg =
        typeof payload.error === "string"
            ? payload.error
            : (payload.error as { message?: unknown })?.message;
    return (
        readApiErrorMessage(payload.msg) ||
        readApiErrorMessage(payload.message) ||
        readApiErrorMessage(errorMsg) ||
        readApiErrorMessage(payload.detail) ||
        ""
    );
}

function readAxiosError(error: unknown, fallback: string) {
    if (axios.isCancel(error)) return apiText("requestCanceled");
    if (axios.isAxiosError(error)) {
        if (!error.response && error.code === "ERR_NETWORK") return apiText("requestFailed");
        const responseData = error.response?.data;
        const apiMsg = readApiErrorMessage(responseData);
        if (apiMsg) return apiMsg;
        const statusMsg = statusMessage(error.response?.status, fallback);
        if (statusMsg) return statusMsg;
        return error.message || fallback;
    }
    if (error instanceof DOMException && error.name === "AbortError") return apiText("requestCanceled");
    return error instanceof Error ? readApiErrorMessage(error.message) || error.message : fallback;
}

function statusMessage(status: number | undefined, fallback: string) {
    if (status === 401 || status === 403) return apiText("authenticationFailed");
    if (status === 429) return apiText("rateLimited");
    if (status === 404) return apiText("notFound");
    if (status === 502) return apiText("badGateway");
    if (status === 503) return apiText("serviceBusy");
    return status ? apiText("httpFailed", { status }) : fallback;
}
