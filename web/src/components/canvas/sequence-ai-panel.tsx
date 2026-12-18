import { useMemo, useRef, useState } from "react";
import { Captions, Music2, Scissors, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useTextAssistCall } from "@/hooks/use-text-assist-call";
import { canvasThemes } from "@/lib/canvas-theme";
import {
    applySequenceAiProposals,
    assessSubtitleGeneration,
    buildAiSelectionPrompt,
    buildAutoEditProposals,
    buildSfxSuggestionPrompt,
    parseAiSelectionResponse,
    parseSfxSuggestionResponse,
    type SequenceAiProposal,
    type SequenceSfxSuggestion,
    type SubtitleGenerationAssessment,
} from "@/lib/canvas/sequence-ai-edit";
import { buildSemanticSplitPrompt, parseAsrResponse, parseSemanticSplitResponse, type SubtitleCueLike } from "@/lib/canvas/audio-unlock";
import {
    ROUGH_CUT_DEFAULT_FILLER_WORDS,
    ROUGH_CUT_DEFAULT_PAUSE_THRESHOLD_SEC,
    applyRoughCutToSequenceEdits,
    buildRoughCutPlan,
    type RoughCutPlan,
} from "@/lib/canvas/rough-cut";
import {
    buildAsrSubtitleBackfill,
    planSequenceAsrSources,
    runSequenceAsrTranscription,
    type SequenceAsrSource,
    type SequenceAsrSourceResult,
} from "@/lib/canvas/sequence-asr-subtitles";
import type { FilmSequence, SequenceEdits } from "@/lib/canvas/sequence-model";
import { extractAudioTrack } from "@/lib/canvas/video-split";
import { transcribeAudio } from "@/services/api/audio-unlock";
import { getMediaBlob } from "@/services/file-storage";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

export type SequenceAiPanelProps = {
    /** 成片序列（集成者现算传入）；null = 还没有分镜表，面板显形不可用原因。 */
    film: FilmSequence | null;
    /** 当前画布节点（ASR 成片转写取音频轨条目媒体引用用）；缺省时音频轨条目明示跳过。 */
    nodes?: CanvasNodeData[];
    edits?: SequenceEdits;
    /** 编辑唯一出口：提案确认后回写，宿主走既有历史/持久化（可撤销）。 */
    onEditsChange: (edits: SequenceEdits) => void;
    /**
     * 文本模型调用（集成者注入宿主既有文本渠道；prompt 进、回复文本出）。
     * 未注入时面板按 useTextAssistCall 统一口径自注入（resolveTextAssistModel
     * 解析渠道就绪的文本模型）；仍无可用模型时 AI 按钮禁用明示 + 设置入口，
     * 自动剪提案（零调用）不受影响。失败须以 Error 抛出，面板显形原文。
     */
    callTextModel?: (prompt: string) => Promise<string>;
    /** 模型目录声明的能力清单（ASR 门控判定用）；缺省按当前目录口径（无转写）。 */
    declaredCapabilities?: readonly string[];
};

type BusyKind = "selection" | "sfx" | "semantic" | "asrSemantic" | null;

/** 取音频源媒体 Blob：本地 storageKey 优先，远程 contentUrl fetch 兜底；失败原文抛。 */
async function loadSourceMediaBlob(source: SequenceAsrSource, signal: AbortSignal): Promise<Blob> {
    if (source.storageKey) {
        try {
            const blob = await getMediaBlob(source.storageKey);
            if (blob) return blob;
        } catch (error) {
            if (!source.contentUrl) throw new Error(`「${source.label}」本地媒体读取失败：${error instanceof Error ? error.message : String(error)}`);
        }
    }
    if (source.contentUrl) {
        const response = await fetch(source.contentUrl, { signal });
        if (!response.ok) throw new Error(`「${source.label}」媒体下载失败：HTTP ${response.status}（远程素材需源站允许跨域 CORS）`);
        return response.blob();
    }
    throw new Error(`「${source.label}」无可用媒体引用（storageKey 与 contentUrl 皆空）`);
}

/**
 * AI 剪辑面板（第四批泳道 E）：自动剪提案逐条/一键应用或忽略、AI 选片与音效建议
 * 触发与结果展示、字幕生成入口与 ASR 门控明示。提案不自动落——确认位仅用户；
 * 调用/解析失败显形原文，畸形响应整单拒绝不落脏数据（解析在 sequence-ai-edit）。
 */
export function SequenceAiPanel({ film, nodes, edits, onEditsChange, callTextModel, declaredCapabilities }: SequenceAiPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const config = useConfigStore((state) => state.config);
    const textAssist = useTextAssistCall();
    const effectiveCallTextModel = callTextModel ?? textAssist.callTextModel;
    const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(new Set());
    const [aiProposals, setAiProposals] = useState<SequenceAiProposal[] | null>(null);
    const [sfxList, setSfxList] = useState<SequenceSfxSuggestion[] | null>(null);
    const [subtitleAssessment, setSubtitleAssessment] = useState<SubtitleGenerationAssessment | null>(null);
    const [semanticCues, setSemanticCues] = useState<SubtitleCueLike[] | null>(null);
    // 口播粗剪（泳道 B）：粘贴 ASR 转写 JSON → 提案逐条勾选 → 应用到目标镜时间线。
    const [roughJson, setRoughJson] = useState("");
    const [roughShotKey, setRoughShotKey] = useState("");
    const [roughFillers, setRoughFillers] = useState(ROUGH_CUT_DEFAULT_FILLER_WORDS.join("，"));
    const [roughPause, setRoughPause] = useState(String(ROUGH_CUT_DEFAULT_PAUSE_THRESHOLD_SEC));
    const [roughPlan, setRoughPlan] = useState<RoughCutPlan | null>(null);
    const [roughChecked, setRoughChecked] = useState<ReadonlySet<string>>(new Set());
    const [roughNotice, setRoughNotice] = useState("");
    const [busy, setBusy] = useState<BusyKind>(null);
    const [error, setError] = useState("");
    // ASR 成片回填（续批泳道 B）：逐音频源提取→转写→cue 预览→确认回填字幕轨。
    const [asrBillingConfirmed, setAsrBillingConfirmed] = useState(false);
    const [asrBusy, setAsrBusy] = useState(false);
    const [asrProgress, setAsrProgress] = useState<Record<string, string>>({});
    const [asrResults, setAsrResults] = useState<SequenceAsrSourceResult[] | null>(null);
    const [asrPreviewCues, setAsrPreviewCues] = useState<SubtitleCueLike[] | null>(null);
    const [asrHideDialogue, setAsrHideDialogue] = useState(true);
    const [asrNotice, setAsrNotice] = useState("");
    const asrAbortRef = useRef<AbortController | null>(null);

    const autoProposals = useMemo(() => (film ? buildAutoEditProposals(film).filter((proposal) => !dismissedIds.has(proposal.id)) : []), [film, dismissedIds]);
    const asrPlan = useMemo(() => (film ? planSequenceAsrSources(film, nodes || []) : null), [film, nodes]);
    const visibleAiProposals = (aiProposals || []).filter((proposal) => !dismissedIds.has(proposal.id));

    const dismiss = (id: string) => setDismissedIds((prev) => new Set([...prev, id]));
    const applyOne = (proposal: SequenceAiProposal) => {
        onEditsChange(proposal.apply(edits));
        dismiss(proposal.id);
    };
    const applyAll = (proposals: SequenceAiProposal[]) => {
        if (!proposals.length) return;
        onEditsChange(applySequenceAiProposals(edits, proposals));
        setDismissedIds((prev) => new Set([...prev, ...proposals.map((proposal) => proposal.id)]));
    };

    const runSelection = async () => {
        if (!film || !effectiveCallTextModel || busy) return;
        setBusy("selection");
        setError("");
        try {
            const answer = await effectiveCallTextModel(buildAiSelectionPrompt(film));
            setAiProposals(parseAiSelectionResponse(answer, film).proposals);
        } catch (callError) {
            setAiProposals(null);
            setError(callError instanceof Error ? callError.message : String(callError));
        } finally {
            setBusy(null);
        }
    };

    const runSfx = async () => {
        if (!film || !effectiveCallTextModel || busy) return;
        setBusy("sfx");
        setError("");
        try {
            const answer = await effectiveCallTextModel(buildSfxSuggestionPrompt(film));
            setSfxList(parseSfxSuggestionResponse(answer, film));
        } catch (callError) {
            setSfxList(null);
            setError(callError instanceof Error ? callError.message : String(callError));
        } finally {
            setBusy(null);
        }
    };

    // 语义切分（收尾批泳道 C）：台词 cue 经文本模型按语义重新分组，时间轴只引用
    // 原 cue 区间（解析端校验覆盖/顺序），结果只预览不自动落编辑。
    const runSemanticSplit = async () => {
        if (!film || !effectiveCallTextModel || busy || !film.subtitles.length) return;
        setBusy("semantic");
        setError("");
        try {
            const cues = film.subtitles.map((cue) => ({ startSec: cue.startSec, endSec: cue.endSec, text: cue.text }));
            const answer = await effectiveCallTextModel(buildSemanticSplitPrompt(cues));
            setSemanticCues(parseSemanticSplitResponse(answer, cues));
        } catch (callError) {
            setSemanticCues(null);
            setError(callError instanceof Error ? callError.message : String(callError));
        } finally {
            setBusy(null);
        }
    };

    // ASR 成片转写：视频镜走既有音视频分离提取音频（实时、耗时约等于时长），
    // 音频轨条目直读媒体；逐源一次付费 ASR 调用，计费确认后才开始，单源失败
    // 显形原文不中断其余源。结果只预览，确认回填才落字幕轨（一条历史）。
    const runAsr = async () => {
        if (!film || !asrPlan?.sources.length || asrBusy) return;
        const controller = new AbortController();
        asrAbortRef.current = controller;
        setAsrBusy(true);
        setAsrNotice("");
        setAsrResults(null);
        setAsrPreviewCues(null);
        setAsrProgress({});
        try {
            const results = await runSequenceAsrTranscription(
                asrPlan.sources,
                {
                    loadAudio: async (source, signal, onProgress) => {
                        const media = await loadSourceMediaBlob(source, signal);
                        if (source.kind === "audio-clip") return media;
                        const url = URL.createObjectURL(media);
                        try {
                            const extracted = await extractAudioTrack({ src: url, signal, onProgress });
                            return extracted.blob;
                        } finally {
                            URL.revokeObjectURL(url);
                        }
                    },
                    transcribe: (_source, file, signal) => transcribeAudio(config, { file }, { signal, billingConfirmed: asrBillingConfirmed }),
                },
                {
                    billingConfirmed: asrBillingConfirmed,
                    signal: controller.signal,
                    onProgress: (progress) => {
                        const text =
                            progress.phase === "loading"
                                ? t("canvas.sequenceAsr.progressExtracting", { percent: progress.ratio === null || progress.ratio === undefined ? "" : ` ${Math.round(progress.ratio * 100)}%`, defaultValue: "提取音频中{{percent}}（实时处理）" })
                                : progress.phase === "transcribing"
                                  ? t("canvas.sequenceAsr.progressTranscribing", { defaultValue: "转写中（已提交，可能已计费）" })
                                  : progress.phase === "done"
                                    ? t("canvas.sequenceAsr.progressDone", { defaultValue: "完成" })
                                    : progress.phase === "cancelled"
                                      ? t("canvas.sequenceAsr.progressCancelled", { defaultValue: "已取消（已提交的源可能已计费）" })
                                      : t("canvas.sequenceAsr.progressFailed", { error: progress.error || "", defaultValue: "失败：{{error}}" });
                        setAsrProgress((prev) => ({ ...prev, [progress.source.id]: text }));
                    },
                },
            );
            setAsrResults(results);
            const cues = results.flatMap((result) => result.cues).sort((a, b) => a.startSec - b.startSec);
            setAsrPreviewCues(cues.length ? cues : null);
            if (!cues.length) {
                setAsrNotice(t("canvas.sequenceAsr.noCues", { defaultValue: "本次转写没有可回填的带时间戳字幕（无时间戳或全部失败，逐源结果见上）；未编造时间轴，未改动字幕轨。" }));
            }
        } catch (runError) {
            setAsrNotice(runError instanceof Error ? runError.message : String(runError));
        } finally {
            setAsrBusy(false);
            asrAbortRef.current = null;
        }
    };

    // ASR 预览 cue 语义切分：文本模型按语义重新分组，时间轴沿用 ASR 时间戳；
    // 与转写共用同一计费确认（文本调用同样产生费用）。
    const runAsrSemanticSplit = async () => {
        if (!effectiveCallTextModel || busy || !asrPreviewCues?.length) return;
        if (!asrBillingConfirmed) {
            setAsrNotice(t("canvas.sequenceAsr.semanticBillingRequired", { defaultValue: "语义切分会调用文本模型（产生文本调用费用），先勾选计费确认再提交。未发送。" }));
            return;
        }
        setBusy("asrSemantic");
        setError("");
        try {
            const answer = await effectiveCallTextModel(buildSemanticSplitPrompt(asrPreviewCues));
            setAsrPreviewCues(parseSemanticSplitResponse(answer, asrPreviewCues));
            setAsrNotice(t("canvas.sequenceAsr.semanticDone", { defaultValue: "语义切分完成：时间轴沿用 ASR 原始时间戳，仅按语义重新分组；确认后回填。" }));
        } catch (callError) {
            setError(callError instanceof Error ? callError.message : String(callError));
        } finally {
            setBusy(null);
        }
    };

    const applyAsrBackfill = () => {
        if (!film || !asrPreviewCues?.length) return;
        const result = buildAsrSubtitleBackfill(edits, asrPreviewCues, {
            batchId: Date.now().toString(36),
            hideDialogueTrack: asrHideDialogue && film.subtitles.length > 0,
        });
        onEditsChange(result.edits);
        const parts = [
            t("canvas.sequenceAsr.backfilled", {
                count: result.appliedCount,
                defaultValue: "已回填 {{count}} 条 ASR 字幕到字幕轨（文本轨 subtitle 类片段，可在文本编辑器改文案与时间，随 SRT/剪映导出）。",
            }),
        ];
        if (result.replacedCount) parts.push(t("canvas.sequenceAsr.replacedPrevious", { count: result.replacedCount, defaultValue: "上一批 {{count}} 条 ASR 字幕已被替换。" }));
        if (result.droppedOverCap) parts.push(t("canvas.sequenceAsr.droppedOverCap", { count: result.droppedOverCap, defaultValue: "文本片段已达上限，{{count}} 条未落入，请删减文本片段后重新回填。" }));
        if (asrHideDialogue && film.subtitles.length) parts.push(t("canvas.sequenceAsr.dialogueHidden", { defaultValue: "台词字幕轨已隐藏，避免双份导出；可在字幕轨开关处恢复。" }));
        setAsrNotice(parts.join(" "));
        setAsrPreviewCues(null);
    };

    const analyzeRoughCut = () => {
        setRoughNotice("");
        let parsed: unknown;
        try {
            parsed = JSON.parse(roughJson);
        } catch (parseError) {
            setRoughPlan(null);
            setRoughNotice(t("canvas.roughCutB.parseFailed", { error: parseError instanceof Error ? parseError.message : String(parseError) }));
            return;
        }
        const { segments } = parseAsrResponse(parsed);
        if (!segments.length) {
            setRoughPlan(null);
            setRoughNotice(t("canvas.roughCutB.noSegments"));
            return;
        }
        const fillerWords = roughFillers.split(/[,，、\s]+/).map((word) => word.trim()).filter(Boolean);
        const pauseThresholdSec = Number(roughPause);
        const plan = buildRoughCutPlan(segments, {
            fillerWords: fillerWords.length ? fillerWords : undefined,
            pauseThresholdSec: Number.isFinite(pauseThresholdSec) && pauseThresholdSec > 0 ? pauseThresholdSec : undefined,
        });
        setRoughPlan(plan);
        setRoughChecked(new Set(plan.proposals.map((proposal) => proposal.id)));
    };

    const applyRoughCut = () => {
        if (!film || !roughPlan) return;
        const shot = film.shots.find((item) => item.key === roughShotKey) || film.shots.find((item) => item.enabled) || film.shots[0];
        if (!shot) return;
        const accepted = roughPlan.proposals.filter((proposal) => roughChecked.has(proposal.id));
        const result = applyRoughCutToSequenceEdits(edits, shot.key, shot.baseDurationSec, accepted);
        if (result.applied.length) onEditsChange(result.edits);
        const parts = [t("canvas.roughCutB.applied", { removed: result.removedSec.toFixed(1), kept: result.keptSec.toFixed(1) })];
        if (result.skipped.length) parts.push(t("canvas.roughCutB.skipped", { count: result.skipped.length, reasons: result.skipped.map((item) => item.reason).join("；") }));
        setRoughNotice(parts.join(" "));
        if (result.applied.length) setRoughPlan(null);
    };

    const rowClass = "flex items-start gap-2 rounded-xl border px-2.5 py-2";
    const actionClass = "h-7 shrink-0 rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:bg-white/10";
    const sectionTitleClass = "flex items-center gap-1.5 text-sm font-semibold";

    const renderProposals = (proposals: SequenceAiProposal[], emptyText: string) =>
        proposals.length ? (
            <div className="grid gap-1.5">
                {proposals.map((proposal) => (
                    <div key={proposal.id} className={rowClass} style={{ borderColor: theme.node.stroke }}>
                        <p className="min-w-0 flex-1 text-sm leading-snug">{proposal.description}</p>
                        <button type="button" className={actionClass} onClick={() => applyOne(proposal)}>
                            {t("timeline4e.ai.apply")}
                        </button>
                        <button type="button" className={actionClass} style={{ color: theme.node.muted }} onClick={() => dismiss(proposal.id)}>
                            {t("timeline4e.ai.ignore")}
                        </button>
                    </div>
                ))}
                {proposals.length > 1 ? (
                    <button type="button" className={`${actionClass} justify-self-start`} onClick={() => applyAll(proposals)}>
                        {t("timeline4e.ai.applyAll", { count: proposals.length })}
                    </button>
                ) : null}
            </div>
        ) : (
            <p className="text-sm" style={{ color: theme.node.muted }}>
                {emptyText}
            </p>
        );

    if (!film) {
        return (
            <section className="px-4 py-3" style={{ color: theme.node.text }}>
                <h3 className={sectionTitleClass}>
                    <Sparkles className="size-4" />
                    {t("timeline4e.ai.title")}
                </h3>
                <p className="mt-2 text-sm" style={{ color: theme.node.muted }}>
                    {t("timeline4e.ai.noFilm")}
                </p>
            </section>
        );
    }

    return (
        <section className="grid gap-5 px-4 py-3" style={{ color: theme.node.text }}>
            <div>
                <h3 className={sectionTitleClass}>
                    <Scissors className="size-4" />
                    {t("timeline4e.ai.autoTitle")}
                </h3>
                <p className="mb-2 mt-1 text-xs" style={{ color: theme.node.muted }}>
                    {t("timeline4e.ai.proposalHint")}
                </p>
                {renderProposals(autoProposals, t("timeline4e.ai.autoEmpty"))}
            </div>

            <div>
                <h3 className={sectionTitleClass}>
                    <Sparkles className="size-4" />
                    {t("timeline4e.ai.selection")}
                </h3>
                <p className="mb-2 mt-1 text-xs" style={{ color: theme.node.muted }}>
                    {t("timeline4e.ai.selectionHint")}
                </p>
                <button type="button" className={actionClass} disabled={!effectiveCallTextModel || busy !== null} onClick={() => void runSelection()}>
                    {busy === "selection" ? t("timeline4e.ai.running") : t("timeline4e.ai.selection")}
                </button>
                {aiProposals !== null ? <div className="mt-2">{renderProposals(visibleAiProposals, t("timeline4e.ai.selectionEmpty"))}</div> : null}
            </div>

            <div>
                <h3 className={sectionTitleClass}>
                    <Music2 className="size-4" />
                    {t("timeline4e.ai.sfx")}
                </h3>
                <p className="mb-2 mt-1 text-xs" style={{ color: theme.node.muted }}>
                    {t("timeline4e.ai.sfxHint")} {t("timeline4e.ai.sfxNoModel")}
                </p>
                <button type="button" className={actionClass} disabled={!effectiveCallTextModel || busy !== null} onClick={() => void runSfx()}>
                    {busy === "sfx" ? t("timeline4e.ai.running") : t("timeline4e.ai.sfx")}
                </button>
                {sfxList !== null ? (
                    sfxList.length ? (
                        <div className="mt-2 grid gap-1.5">
                            {sfxList.map((item, index) => (
                                <div key={`${item.shotKey}-${index}`} className={rowClass} style={{ borderColor: theme.node.stroke }}>
                                    <p className="min-w-0 flex-1 text-sm leading-snug">
                                        <span className="font-medium">{t("timeline4e.ai.shotLabel", { no: item.shotNo })}</span>：{item.sfx}
                                        {item.timing ? <span style={{ color: theme.node.muted }}>（{item.timing}）</span> : null}
                                        {item.reason ? <span style={{ color: theme.node.muted }}> — {item.reason}</span> : null}
                                    </p>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <p className="mt-2 text-sm" style={{ color: theme.node.muted }}>
                            {t("timeline4e.ai.sfxEmpty")}
                        </p>
                    )
                ) : null}
            </div>

            <div>
                <h3 className={sectionTitleClass}>
                    <Scissors className="size-4" />
                    {t("canvas.roughCutB.title")}
                </h3>
                <p className="mb-2 mt-1 text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                    {t("canvas.roughCutB.hint")}
                </p>
                <div className="grid gap-2">
                    <textarea
                        value={roughJson}
                        rows={3}
                        placeholder={t("canvas.roughCutB.placeholder")}
                        className="w-full rounded-lg border bg-transparent px-2 py-1.5 text-xs"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        onChange={(event) => setRoughJson(event.target.value)}
                    />
                    <label className="flex items-center gap-2 text-xs" style={{ color: theme.node.muted }}>
                        {t("canvas.roughCutB.targetShot")}
                        <select
                            value={roughShotKey || film.shots.find((item) => item.enabled)?.key || film.shots[0]?.key || ""}
                            className="rounded-md border bg-transparent px-1.5 py-1 text-xs"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                            onChange={(event) => setRoughShotKey(event.target.value)}
                        >
                            {film.shots.map((shot) => (
                                <option key={shot.key} value={shot.key}>
                                    {t("timeline4e.ai.shotLabel", { no: shot.no })}
                                    {shot.title ? ` · ${shot.title}` : ""}（{shot.baseDurationSec.toFixed(1)}s）
                                </option>
                            ))}
                        </select>
                        {t("canvas.roughCutB.pauseThreshold")}
                        <input
                            value={roughPause}
                            inputMode="decimal"
                            className="w-16 rounded-md border bg-transparent px-1.5 py-1 text-xs"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                            onChange={(event) => setRoughPause(event.target.value)}
                        />
                    </label>
                    <label className="grid gap-1 text-xs" style={{ color: theme.node.muted }}>
                        {t("canvas.roughCutB.fillerWords")}
                        <input
                            value={roughFillers}
                            className="rounded-md border bg-transparent px-1.5 py-1 text-xs"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                            onChange={(event) => setRoughFillers(event.target.value)}
                        />
                    </label>
                    <button type="button" className={`${actionClass} justify-self-start`} disabled={!roughJson.trim()} onClick={analyzeRoughCut}>
                        {t("canvas.roughCutB.analyze")}
                    </button>
                    {roughPlan ? (
                        <div className="grid gap-1.5">
                            <p className="text-xs" style={{ color: theme.node.muted }}>
                                {roughPlan.granularity === "word" ? t("canvas.roughCutB.granularityWord") : t("canvas.roughCutB.granularitySegment")}
                            </p>
                            {roughPlan.notices.map((notice, index) => (
                                <p key={index} className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                                    {notice}
                                </p>
                            ))}
                            {roughPlan.proposals.length ? (
                                <>
                                    <p className="text-xs" style={{ color: theme.node.muted }}>
                                        {t("canvas.roughCutB.summary", { count: roughPlan.proposals.length, seconds: roughPlan.removableSec.toFixed(1) })}
                                    </p>
                                    {roughPlan.proposals.map((proposal) => (
                                        <label key={proposal.id} className={rowClass} style={{ borderColor: theme.node.stroke }}>
                                            <input
                                                type="checkbox"
                                                checked={roughChecked.has(proposal.id)}
                                                onChange={(event) =>
                                                    setRoughChecked((prev) => {
                                                        const next = new Set(prev);
                                                        if (event.target.checked) next.add(proposal.id);
                                                        else next.delete(proposal.id);
                                                        return next;
                                                    })
                                                }
                                            />
                                            <span className="min-w-0 flex-1 text-sm leading-snug">
                                                <span className="tabular-nums" style={{ color: theme.node.muted }}>
                                                    {proposal.startSec.toFixed(2)}–{proposal.endSec.toFixed(2)}s
                                                </span>{" "}
                                                {t(`canvas.roughCutB.kind${proposal.kind === "filler" ? "Filler" : proposal.kind === "pause" ? "Pause" : "Repeat"}`)}：{proposal.reason}
                                            </span>
                                        </label>
                                    ))}
                                    <button type="button" className={`${actionClass} justify-self-start`} disabled={!roughChecked.size} onClick={applyRoughCut}>
                                        {t("canvas.roughCutB.apply", { count: roughChecked.size })}
                                    </button>
                                </>
                            ) : (
                                <p className="text-sm" style={{ color: theme.node.muted }}>
                                    {t("canvas.roughCutB.empty")}
                                </p>
                            )}
                        </div>
                    ) : null}
                    {roughNotice ? (
                        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed" role="alert" style={{ color: theme.node.muted }}>
                            {roughNotice}
                        </p>
                    ) : null}
                </div>
            </div>

            <div>
                <h3 className={sectionTitleClass}>
                    <Captions className="size-4" />
                    {t("timeline4e.ai.subtitles")}
                </h3>
                <button
                    type="button"
                    className={`${actionClass} mt-2`}
                    onClick={() => setSubtitleAssessment(assessSubtitleGeneration(film, declaredCapabilities))}
                >
                    {t("timeline4e.ai.generateSubtitles")}
                </button>
                <button type="button" className={`${actionClass} mt-2`} disabled={!effectiveCallTextModel || busy !== null || !film.subtitles.length} onClick={() => void runSemanticSplit()}>
                    {busy === "semantic" ? t("timeline4e.ai.running") : t("canvas.audioUnlock.semanticSplitDialogue", { defaultValue: "台词语义切分（文本模型）" })}
                </button>
                {semanticCues ? (
                    <div className="mt-2 grid gap-1 text-sm leading-snug">
                        {semanticCues.map((cue, index) => (
                            <p key={index}>
                                <span className="tabular-nums" style={{ color: theme.node.muted }}>
                                    {cue.startSec.toFixed(2)}–{cue.endSec.toFixed(2)}
                                </span>{" "}
                                {cue.text}
                            </p>
                        ))}
                        <p style={{ color: theme.node.muted }}>{t("canvas.audioUnlock.semanticPreviewNote", { defaultValue: "语义切分仅预览、未落编辑；时间轴沿用台词原时间槽。" })}</p>
                    </div>
                ) : null}
                {subtitleAssessment ? (
                    <div className="mt-2 grid gap-1 text-sm leading-snug">
                        <p style={{ color: theme.node.muted }}>{subtitleAssessment.reason}</p>
                        <p>
                            {subtitleAssessment.dialogueReady
                                ? t("timeline4e.ai.dialogueReady", { count: subtitleAssessment.dialogueCues.length })
                                : t("timeline4e.ai.dialogueEmpty")}
                        </p>
                    </div>
                ) : null}

                <div className="mt-3 grid gap-2">
                    <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                        {t("canvas.sequenceAsr.hint", {
                            defaultValue: "ASR 成片转写：提取成片声音（视频镜实时分离音频，耗时约等于时长）后逐源转写，带时间戳字幕预览确认后回填字幕轨，可编辑、随 SRT/剪映导出。",
                        })}
                    </p>
                    {asrPlan?.sources.length ? (
                        <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                            {t("canvas.sequenceAsr.planSummary", {
                                count: asrPlan.sources.length,
                                seconds: asrPlan.estimatedAudioSec.toFixed(1),
                                defaultValue: "将转写 {{count}} 个音频源（预计音频约 {{seconds}} 秒，每个源一次 ASR 调用、按时长计费，失败不自动重试）。",
                            })}
                        </p>
                    ) : (
                        <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                            {t("canvas.sequenceAsr.noSources", { defaultValue: "当前成片没有可转写的音频源（启用镜需有带声音的视频产物，或音频轨有未静音的音频条目）。" })}
                        </p>
                    )}
                    {asrPlan?.skipped.length ? (
                        <div className="grid gap-0.5 text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                            {asrPlan.skipped.map((item, index) => (
                                <p key={index}>
                                    {t("canvas.sequenceAsr.skippedItem", { label: item.label, reason: item.reason, defaultValue: "跳过 {{label}}：{{reason}}" })}
                                </p>
                            ))}
                        </div>
                    ) : null}
                    <label className="flex items-start gap-2 text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                        <input type="checkbox" checked={asrBillingConfirmed} disabled={asrBusy} onChange={(event) => setAsrBillingConfirmed(event.target.checked)} />
                        {t("canvas.sequenceAsr.billingConfirm", {
                            defaultValue: "我已了解计费口径：ASR 按音频时长计费、每个音频源一次调用，语义切分另产生文本调用费用；提交即可能计费，失败/取消不保证退款。",
                        })}
                    </label>
                    <div className="flex flex-wrap gap-2">
                        <button type="button" className={actionClass} disabled={!asrPlan?.sources.length || !asrBillingConfirmed || asrBusy} onClick={() => void runAsr()}>
                            {asrBusy ? t("canvas.sequenceAsr.running", { defaultValue: "转写中…" }) : t("canvas.sequenceAsr.start", { defaultValue: "开始转写成片" })}
                        </button>
                        {asrBusy ? (
                            <button type="button" className={actionClass} onClick={() => asrAbortRef.current?.abort()}>
                                {t("canvas.sequenceAsr.cancel", { defaultValue: "取消（已提交的源可能已计费）" })}
                            </button>
                        ) : null}
                    </div>
                    {asrPlan?.sources.some((source) => asrProgress[source.id]) ? (
                        <div className="grid gap-0.5 text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                            {asrPlan.sources
                                .filter((source) => asrProgress[source.id])
                                .map((source) => (
                                    <p key={source.id} className="whitespace-pre-wrap break-words">
                                        {source.label}：{asrProgress[source.id]}
                                    </p>
                                ))}
                        </div>
                    ) : null}
                    {asrResults?.map((result) => (
                        <div key={result.source.id} className="grid gap-0.5 text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                            {result.status === "no-timestamps" ? (
                                <p className="whitespace-pre-wrap break-words">
                                    {t("canvas.sequenceAsr.noTimestamps", { label: result.source.label, defaultValue: "{{label}}：转写未返回时间戳，只有纯文本，不能回填字幕轨（不编造时间轴）：" })}
                                    {result.text}
                                </p>
                            ) : null}
                            {result.droppedDisabled || result.droppedOutside || result.clamped ? (
                                <p>
                                    {t("canvas.sequenceAsr.cueAdjustments", {
                                        label: result.source.label,
                                        droppedDisabled: result.droppedDisabled,
                                        droppedOutside: result.droppedOutside,
                                        clamped: result.clamped,
                                        defaultValue: "{{label}}：停用区间丢弃 {{droppedDisabled}} 条、槽外丢弃 {{droppedOutside}} 条、终点钳制 {{clamped}} 条。",
                                    })}
                                </p>
                            ) : null}
                        </div>
                    ))}
                    {asrPreviewCues?.length ? (
                        <div className="grid gap-1.5">
                            <div className="max-h-48 overflow-y-auto grid gap-1 text-sm leading-snug">
                                {asrPreviewCues.map((cue, index) => (
                                    <p key={index}>
                                        <span className="tabular-nums" style={{ color: theme.node.muted }}>
                                            {cue.startSec.toFixed(2)}–{cue.endSec.toFixed(2)}
                                        </span>{" "}
                                        {cue.text}
                                    </p>
                                ))}
                            </div>
                            {film.subtitles.length ? (
                                <label className="flex items-start gap-2 text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                                    <input type="checkbox" checked={asrHideDialogue} onChange={(event) => setAsrHideDialogue(event.target.checked)} />
                                    {t("canvas.sequenceAsr.hideDialogue", { defaultValue: "回填后隐藏台词字幕轨，避免与 ASR 字幕双份导出（可在字幕轨开关处恢复）" })}
                                </label>
                            ) : null}
                            <div className="flex flex-wrap gap-2">
                                <button type="button" className={actionClass} disabled={asrBusy} onClick={applyAsrBackfill}>
                                    {t("canvas.sequenceAsr.applyBackfill", { count: asrPreviewCues.length, defaultValue: "回填 {{count}} 条到字幕轨" })}
                                </button>
                                <button type="button" className={actionClass} disabled={!effectiveCallTextModel || busy !== null || asrBusy} onClick={() => void runAsrSemanticSplit()}>
                                    {busy === "asrSemantic" ? t("timeline4e.ai.running") : t("canvas.sequenceAsr.semanticSplit", { defaultValue: "语义切分（文本模型）" })}
                                </button>
                            </div>
                        </div>
                    ) : null}
                    {asrNotice ? (
                        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed" role="alert" style={{ color: theme.node.muted }}>
                            {asrNotice}
                        </p>
                    ) : null}
                </div>
            </div>

            {!effectiveCallTextModel ? (
                <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm" style={{ color: theme.node.muted }}>
                        {t("canvas.sequenceAsr.noTextModel", { defaultValue: "没有可用的文本模型：AI 选片/音效建议/语义切分不可用，先在渠道设置里配好带 API Key 的文本模型。自动剪提案与 ASR 转写不受影响。" })}
                    </p>
                    <button type="button" className={actionClass} onClick={textAssist.openSettings}>
                        {t("canvas.sequenceAsr.openModelSettings", { defaultValue: "去设置文本模型" })}
                    </button>
                </div>
            ) : null}
            {error ? (
                <p className="whitespace-pre-wrap break-words text-sm" role="alert" style={{ color: theme.node.muted }}>
                    {t("timeline4e.ai.callFailed", { error })}
                </p>
            ) : null}
        </section>
    );
}
