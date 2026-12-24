import { useEffect, useRef, useState } from "react";
import { App, Button, Checkbox, Input, Modal, Tabs } from "antd";
import { AudioLines, Captions, Music2, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    VOICE_CLONE_PREVIEW_MAX_CHARS,
    VOICE_DESIGN_PREVIEW_MAX_CHARS,
    assessSfxMusicEntry,
    buildSemanticSplitPrompt,
    parseSemanticSplitResponse,
    segmentsToCues,
    suggestVoiceId,
    type AsrSegment,
    type SubtitleCueLike,
} from "@/lib/canvas/audio-unlock";
import { useTextAssistCall } from "@/hooks/use-text-assist-call";
import { buildRoughCutPlan } from "@/lib/canvas/rough-cut";
import { buildSrtText } from "@/lib/canvas/subtitle-export";
import { cloneVoice, designVoice, transcribeAudio, type VoiceCreationResult } from "@/services/api/audio-unlock";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

import type { VoiceLibraryApi } from "./voice-preset-bar";

export type AudioUnlockTab = "clone" | "design" | "asr" | "sfxMusic";

type Props = {
    open: boolean;
    onClose: () => void;
    initialTab?: AudioUnlockTab;
    /** 预置参考音频（录音/音频节点样本真克隆、语义切分 ASR 时传入）。 */
    initialFile?: Blob | null;
    initialFileName?: string;
    /** 音色库（有则克隆/设计成功落库；无则只展示 voice_id 供复制）。 */
    library?: VoiceLibraryApi;
    /**
     * 文本模型通道（语义切分二次处理）：宿主显式注入优先；未注入时弹窗按
     * useTextAssistCall 统一口径自注入（resolveTextAssistModel 解析渠道就绪的
     * 文本模型），无可用模型时明示 + 设置入口，不再永远禁用。
     */
    callTextModel?: (prompt: string) => Promise<string>;
    /** 克隆/设计完成（status=done）时回调结果，供宿主回写（如角色卡音色）；pending 不回调。 */
    onVoiceCreated?: (result: VoiceCreationResult, source: "clone" | "design") => void;
};

/**
 * 音频解锁弹窗（收尾批泳道 C）：声音克隆 / 声音设计 / ASR 字幕三入口接线，
 * 音效/音乐明示门控去向。全部付费提交前须勾选计费确认；失败原文显形；
 * 取消只中断本地等待（上游可能已计费，文案明示）。契约证据见
 * lib/canvas/audio-unlock.ts 文件头——响应形态未登记、未付费实测，
 * 成功以平台返回 voice_id/转写文本为准，不冒充已验收。
 */
export function CanvasAudioUnlockDialog({ open, onClose, initialTab = "clone", initialFile, initialFileName, library, callTextModel, onVoiceCreated }: Props) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const config = useConfigStore((state) => state.config);
    const textAssist = useTextAssistCall();
    const effectiveCallTextModel = callTextModel ?? textAssist.callTextModel;
    const [tab, setTab] = useState<AudioUnlockTab>(initialTab);
    const [billingConfirmed, setBillingConfirmed] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState("");
    const abortRef = useRef<AbortController | null>(null);

    const [cloneFile, setCloneFile] = useState<Blob | null>(null);
    const [cloneFileName, setCloneFileName] = useState("");
    const [voiceName, setVoiceName] = useState("");
    const [voiceId, setVoiceId] = useState("");
    const [clonePreview, setClonePreview] = useState("");
    const [designPrompt, setDesignPrompt] = useState("");
    const [designPreview, setDesignPreview] = useState("");
    const [voiceResult, setVoiceResult] = useState<VoiceCreationResult | null>(null);
    const [trialUrl, setTrialUrl] = useState<string | null>(null);

    const [asrFile, setAsrFile] = useState<Blob | null>(null);
    const [asrFileName, setAsrFileName] = useState("");
    const [asrText, setAsrText] = useState("");
    const [cues, setCues] = useState<SubtitleCueLike[]>([]);
    const [asrSegments, setAsrSegments] = useState<AsrSegment[]>([]);
    const [asrNoTimestamps, setAsrNoTimestamps] = useState(false);

    useEffect(() => {
        if (!open) return;
        setTab(initialTab);
        setError("");
        setBillingConfirmed(false);
        if (initialFile) {
            setCloneFile(initialFile);
            setCloneFileName(initialFileName || "sample.wav");
            setAsrFile(initialFile);
            setAsrFileName(initialFileName || "audio.wav");
        }
    }, [open, initialTab, initialFile, initialFileName]);

    useEffect(
        () => () => {
            if (trialUrl) URL.revokeObjectURL(trialUrl);
        },
        [trialUrl],
    );

    const run = async (kind: string, action: (signal: AbortSignal) => Promise<void>) => {
        if (busy) return;
        setBusy(kind);
        setError("");
        const controller = new AbortController();
        abortRef.current = controller;
        try {
            await action(controller.signal);
        } catch (runError) {
            setError(runError instanceof Error ? runError.message : String(runError));
        } finally {
            setBusy(null);
            abortRef.current = null;
        }
    };

    const landVoice = (result: VoiceCreationResult, source: "clone" | "design", name: string) => {
        setVoiceResult(result);
        if (result.status === "pending") {
            message.warning(t("canvas.audioUnlock.pending", { defaultValue: "平台返回任务 {{taskId}} 尚未完成：轮询路由未登记，请稍后在音色列表刷新确认，不重复提交以免重复计费。", taskId: result.taskId }));
            return;
        }
        if (result.trialAudio) setTrialUrl(URL.createObjectURL(result.trialAudio));
        onVoiceCreated?.(result, source);
        if (library) {
            const preset = library.create({
                name: name.trim() || result.voiceId,
                voice: "alloy",
                format: "mp3",
                speed: "1",
                instructions: "",
                clonedVoiceId: result.voiceId,
                clonedVoiceSource: source,
            });
            if (preset) message.success(t("canvas.audioUnlock.savedToLibrary", { defaultValue: "音色 {{voiceId}} 已存入我的音色，应用预设后用原生合成真发声（首次合成收音色费）。", voiceId: result.voiceId }));
            else message.warning(t("canvas.audioUnlock.libraryUnavailable", { defaultValue: "音色已生成（{{voiceId}}）但音色库不可用，未落库，请复制保存 voice_id。", voiceId: result.voiceId }));
        }
    };

    const submitClone = () =>
        run("clone", async (signal) => {
            if (!cloneFile) throw new Error(t("canvas.audioUnlock.cloneFileRequired", { defaultValue: "先选择参考音频（≤20MB）再提交克隆。" }));
            const id = voiceId.trim() || suggestVoiceId(voiceName, Math.random().toString(36).slice(2, 10));
            const result = await cloneVoice(config, { file: cloneFile, voiceId: id, previewText: clonePreview }, { signal, billingConfirmed });
            landVoice(result, "clone", voiceName);
        });

    const submitDesign = () =>
        run("design", async (signal) => {
            const result = await designVoice(config, { prompt: designPrompt, previewText: designPreview }, { signal, billingConfirmed });
            landVoice(result, "design", voiceName);
        });

    const submitAsr = () =>
        run("asr", async (signal) => {
            if (!asrFile) throw new Error(t("canvas.audioUnlock.asrFileRequired", { defaultValue: "先选择要转写的音频（≤50MB）再提交。" }));
            const result = await transcribeAudio(config, { file: asrFile }, { signal, billingConfirmed });
            setAsrText(result.text);
            setAsrSegments(result.segments);
            setAsrNoTimestamps(result.segments.length === 0);
            setCues(segmentsToCues(result.segments));
        });

    const semanticSplit = () =>
        run("semantic", async () => {
            if (!effectiveCallTextModel) throw new Error(t("canvas.audioUnlock.semanticNoTextModel", { defaultValue: "没有可用的文本模型：先在渠道设置里配好带 API Key 的文本模型，再做语义切分。未发送。" }));
            if (!billingConfirmed) throw new Error(t("canvas.audioUnlock.semanticBillingRequired", { defaultValue: "语义切分会调用文本模型（产生文本调用费用），先勾选计费确认再提交。未发送。" }));
            if (!cues.length) throw new Error(t("canvas.audioUnlock.semanticNoCues", { defaultValue: "还没有带时间戳的字幕条目，先完成 ASR 转写再做语义切分。" }));
            const answer = await effectiveCallTextModel(buildSemanticSplitPrompt(cues));
            setCues(parseSemanticSplitResponse(answer, cues));
            message.success(t("canvas.audioUnlock.semanticDone", { defaultValue: "语义切分完成：时间轴沿用 ASR 原始时间戳，仅按语义重新分组。" }));
        });

    const downloadSrt = () => {
        const srt = buildSrtText(cues);
        if (!srt) {
            message.error(t("canvas.audioUnlock.noSrt", { defaultValue: "没有可导出的字幕条目（无时间戳时不能生成 SRT）。" }));
            return;
        }
        const url = URL.createObjectURL(new Blob([srt], { type: "text/plain;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "subtitles.srt";
        link.click();
        URL.revokeObjectURL(url);
    };

    // 粗剪衔接（泳道 B）：转写 JSON 下载后粘贴到时间线「智能剪辑→口播粗剪」应用；
    // 这里只预览提案，不在此改时间线（本弹窗没有时间线上下文，不假装已应用）。
    const roughPlan = asrSegments.length ? buildRoughCutPlan(asrSegments) : null;
    const downloadAsrJson = () => {
        const payload = JSON.stringify({ text: asrText, segments: asrSegments }, null, 2);
        const url = URL.createObjectURL(new Blob([payload], { type: "application/json;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "asr-transcription.json";
        link.click();
        URL.revokeObjectURL(url);
    };

    const pickFile = (setter: (file: Blob | null) => void, nameSetter: (name: string) => void) => (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        setter(file ?? null);
        nameSetter(file?.name ?? "");
    };

    const muted = theme.node.muted;
    const note = (text: string) => (
        <div className="text-xs leading-5" style={{ color: muted }}>
            {text}
        </div>
    );
    const billingBox = (
        <div className="space-y-1.5 rounded-xl border px-3 py-2" style={{ borderColor: theme.node.stroke }}>
            {note(
                t("canvas.audioUnlock.billingNote", {
                    defaultValue: "计费明示：克隆/设计音色费在首次合成时收取，试听按字符计费；ASR 按音频时长计费。提交即可能计费，失败/取消不保证退款，不自动重试。",
                }),
            )}
            <Checkbox checked={billingConfirmed} onChange={(event) => setBillingConfirmed(event.target.checked)}>
                {t("canvas.audioUnlock.billingConfirm", { defaultValue: "我已了解计费口径，确认提交" })}
            </Checkbox>
        </div>
    );
    const voiceResultView =
        voiceResult?.status === "done" ? (
            <div className="space-y-2 text-sm">
                <div>
                    voice_id：<span className="font-mono">{voiceResult.voiceId}</span>
                </div>
                {trialUrl ? <audio src={trialUrl} controls preload="metadata" className="w-full" /> : note(t("canvas.audioUnlock.noTrial", { defaultValue: "响应未带可播放的试听音频；可用该 voice_id 在配音里合成试听（首次合成收音色费）。" }))}
            </div>
        ) : voiceResult?.status === "pending" ? (
            note(t("canvas.audioUnlock.pending", { defaultValue: "平台返回任务 {{taskId}} 尚未完成：轮询路由未登记，请稍后在音色列表刷新确认，不重复提交以免重复计费。", taskId: voiceResult.taskId }))
        ) : null;

    return (
        <Modal
            title={t("canvas.audioUnlock.title", { defaultValue: "声音克隆 / 设计 / 字幕转写" })}
            open={open}
            centered
            width={620}
            onCancel={() => {
                if (!busy) onClose();
            }}
            closable={!busy}
            maskClosable={!busy}
            destroyOnHidden
            footer={
                <div className="flex items-center justify-end gap-2">
                    {busy ? (
                        <Button danger onClick={() => abortRef.current?.abort()}>
                            {t("canvas.audioUnlock.cancelWait", { defaultValue: "取消等待（上游可能已计费）" })}
                        </Button>
                    ) : null}
                    <Button onClick={onClose} disabled={Boolean(busy)}>
                        {t("canvas.dubbing.close")}
                    </Button>
                </div>
            }
        >
            <div data-canvas-no-zoom className="pt-1" style={{ color: theme.node.text }}>
                <Tabs
                    activeKey={tab}
                    onChange={(key) => setTab(key as AudioUnlockTab)}
                    items={[
                        {
                            key: "clone",
                            label: (
                                <span className="flex items-center gap-1.5">
                                    <Sparkles className="size-4" />
                                    {t("canvas.audioUnlock.cloneTab", { defaultValue: "声音克隆" })}
                                </span>
                            ),
                            children: (
                                <div className="space-y-3">
                                    {note(t("canvas.audioUnlock.cloneHint", { defaultValue: "上传参考音频（≤20MB）克隆音色，生成 voice_id 后存入我的音色；应用预设走原生合成真发声。" }))}
                                    <input type="file" accept="audio/*" onChange={pickFile(setCloneFile, setCloneFileName)} />
                                    {cloneFileName ? note(cloneFileName) : null}
                                    <Input value={voiceName} placeholder={t("canvas.audioUnlock.voiceNamePlaceholder", { defaultValue: "音色名称（存入音色库用）" })} onChange={(event) => setVoiceName(event.target.value)} />
                                    <Input value={voiceId} placeholder={t("canvas.audioUnlock.voiceIdPlaceholder", { defaultValue: "voice_id（留空自动生成；平台命名规则未登记，被拒时改名重试）" })} onChange={(event) => setVoiceId(event.target.value)} />
                                    <Input value={clonePreview} maxLength={VOICE_CLONE_PREVIEW_MAX_CHARS} showCount placeholder={t("canvas.audioUnlock.clonePreviewPlaceholder", { defaultValue: "试听文本（可选，≤1000 字符，试听按字符计费）" })} onChange={(event) => setClonePreview(event.target.value)} />
                                    {billingBox}
                                    <Button type="primary" loading={busy === "clone"} disabled={!billingConfirmed || Boolean(busy)} onClick={() => void submitClone()}>
                                        {t("canvas.audioUnlock.cloneSubmit", { defaultValue: "提交克隆" })}
                                    </Button>
                                    {voiceResultView}
                                </div>
                            ),
                        },
                        {
                            key: "design",
                            label: (
                                <span className="flex items-center gap-1.5">
                                    <AudioLines className="size-4" />
                                    {t("canvas.audioUnlock.designTab", { defaultValue: "声音设计" })}
                                </span>
                            ),
                            children: (
                                <div className="space-y-3">
                                    {note(t("canvas.audioUnlock.designHint", { defaultValue: "用文字描述设计一个新音色：描述 + 试听文本，生成 voice_id 后存入我的音色。" }))}
                                    <Input.TextArea value={designPrompt} rows={3} placeholder={t("canvas.audioUnlock.designPromptPlaceholder", { defaultValue: "声音描述，如：温柔沉稳的年轻女声，语速适中，适合电商旁白" })} onChange={(event) => setDesignPrompt(event.target.value)} />
                                    <Input value={designPreview} maxLength={VOICE_DESIGN_PREVIEW_MAX_CHARS} showCount placeholder={t("canvas.audioUnlock.designPreviewPlaceholder", { defaultValue: "试听文本（必填，≤500 字符，试听按字符计费）" })} onChange={(event) => setDesignPreview(event.target.value)} />
                                    <Input value={voiceName} placeholder={t("canvas.audioUnlock.voiceNamePlaceholder", { defaultValue: "音色名称（存入音色库用）" })} onChange={(event) => setVoiceName(event.target.value)} />
                                    {billingBox}
                                    <Button type="primary" loading={busy === "design"} disabled={!billingConfirmed || Boolean(busy)} onClick={() => void submitDesign()}>
                                        {t("canvas.audioUnlock.designSubmit", { defaultValue: "提交设计" })}
                                    </Button>
                                    {voiceResultView}
                                </div>
                            ),
                        },
                        {
                            key: "asr",
                            label: (
                                <span className="flex items-center gap-1.5">
                                    <Captions className="size-4" />
                                    {t("canvas.audioUnlock.asrTab", { defaultValue: "ASR 字幕" })}
                                </span>
                            ),
                            children: (
                                <div className="space-y-3">
                                    {note(t("canvas.audioUnlock.asrHint", { defaultValue: "上传音频（≤50MB）转写为字幕；带时间戳时组装 SRT，可再用文本模型按语义重新分组（时间轴沿用 ASR 时间戳）。" }))}
                                    <input type="file" accept="audio/*" onChange={pickFile(setAsrFile, setAsrFileName)} />
                                    {asrFileName ? note(asrFileName) : null}
                                    {billingBox}
                                    <div className="flex flex-wrap gap-2">
                                        <Button type="primary" loading={busy === "asr"} disabled={!billingConfirmed || Boolean(busy)} onClick={() => void submitAsr()}>
                                            {t("canvas.audioUnlock.asrSubmit", { defaultValue: "提交转写" })}
                                        </Button>
                                        <Button
                                            loading={busy === "semantic"}
                                            disabled={!effectiveCallTextModel || !billingConfirmed || !cues.length || Boolean(busy)}
                                            title={
                                                !effectiveCallTextModel
                                                    ? t("canvas.audioUnlock.semanticNoTextModel", { defaultValue: "没有可用的文本模型：先在渠道设置里配好带 API Key 的文本模型，再做语义切分。未发送。" })
                                                    : !billingConfirmed
                                                      ? t("canvas.audioUnlock.semanticBillingRequired", { defaultValue: "语义切分会调用文本模型（产生文本调用费用），先勾选计费确认再提交。未发送。" })
                                                      : undefined
                                            }
                                            onClick={() => void semanticSplit()}
                                        >
                                            {t("canvas.audioUnlock.semanticSplit", { defaultValue: "语义切分（文本模型）" })}
                                        </Button>
                                        <Button disabled={!cues.length} onClick={downloadSrt}>
                                            {t("canvas.audioUnlock.downloadSrt", { defaultValue: "下载 SRT" })}
                                        </Button>
                                        <Button disabled={!asrSegments.length} onClick={downloadAsrJson}>
                                            {t("canvas.roughCutB.downloadAsrJson")}
                                        </Button>
                                    </div>
                                    {effectiveCallTextModel ? (
                                        note(
                                            callTextModel
                                                ? t("canvas.audioUnlock.semanticModelReady", { defaultValue: "语义切分将调用文本模型（产生文本调用费用，须先勾选计费确认）。" })
                                                : t("canvas.audioUnlock.semanticModelReadyNamed", { model: textAssist.modelLabel, defaultValue: "语义切分将调用文本模型 {{model}}（产生文本调用费用，须先勾选计费确认）。" }),
                                        )
                                    ) : (
                                        <div className="flex flex-wrap items-center gap-2">
                                            {note(t("canvas.audioUnlock.semanticNoTextModel", { defaultValue: "没有可用的文本模型：先在渠道设置里配好带 API Key 的文本模型，再做语义切分。未发送。" }))}
                                            <Button size="small" onClick={textAssist.openSettings}>
                                                {t("canvas.audioUnlock.openModelSettings", { defaultValue: "去设置文本模型" })}
                                            </Button>
                                        </div>
                                    )}
                                    {asrNoTimestamps && asrText ? note(t("canvas.audioUnlock.asrNoTimestamps", { defaultValue: "本次转写未返回时间戳：只有纯文本，不能生成 SRT（不编造时间轴）。" })) : null}
                                    {asrText ? <Input.TextArea value={asrText} rows={4} readOnly /> : null}
                                    {cues.length ? (
                                        <div className="max-h-48 space-y-1 overflow-y-auto text-xs leading-5">
                                            {cues.map((cue, index) => (
                                                <div key={index}>
                                                    <span className="tabular-nums" style={{ color: muted }}>
                                                        {cue.startSec.toFixed(2)}–{cue.endSec.toFixed(2)}
                                                    </span>{" "}
                                                    {cue.text}
                                                </div>
                                            ))}
                                        </div>
                                    ) : null}
                                    {roughPlan ? (
                                        <div className="space-y-1">
                                            <div className="text-sm font-medium">{t("canvas.roughCutB.previewTitle")}</div>
                                            {note(roughPlan.granularity === "word" ? t("canvas.roughCutB.granularityWord") : t("canvas.roughCutB.granularitySegment"))}
                                            {roughPlan.notices.map((notice, index) => (
                                                <div key={index}>{note(notice)}</div>
                                            ))}
                                            {roughPlan.proposals.length ? (
                                                <div className="max-h-40 space-y-1 overflow-y-auto text-xs leading-5">
                                                    {roughPlan.proposals.map((proposal) => (
                                                        <div key={proposal.id}>
                                                            <span className="tabular-nums" style={{ color: muted }}>
                                                                {proposal.startSec.toFixed(2)}–{proposal.endSec.toFixed(2)}s
                                                            </span>{" "}
                                                            {proposal.reason}
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : (
                                                note(t("canvas.roughCutB.empty"))
                                            )}
                                        </div>
                                    ) : null}
                                </div>
                            ),
                        },
                        {
                            key: "sfxMusic",
                            label: (
                                <span className="flex items-center gap-1.5">
                                    <Music2 className="size-4" />
                                    {t("canvas.audioUnlock.sfxMusicTab", { defaultValue: "音效 / 音乐" })}
                                </span>
                            ),
                            children: (
                                <div className="space-y-3">
                                    <div className="text-sm font-medium">{t("canvas.audioUnlock.sfxTitle", { defaultValue: "音效生成（独立音频）" })}</div>
                                    {note(assessSfxMusicEntry("sfx").reason)}
                                    {note(assessSfxMusicEntry("sfx").alternative)}
                                    <div className="text-sm font-medium">{t("canvas.audioUnlock.musicTitle", { defaultValue: "音乐生成 / 看图配乐" })}</div>
                                    {note(assessSfxMusicEntry("music").reason)}
                                    {note(assessSfxMusicEntry("music").alternative)}
                                </div>
                            ),
                        },
                    ]}
                />
                {error ? (
                    <div className="mt-3 whitespace-pre-wrap break-words text-xs leading-5" role="alert" style={{ color: theme.error.strong }}>
                        {error}
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}
