import { useMemo, useState } from "react";
import { Captions, Music2, Scissors, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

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
import type { FilmSequence, SequenceEdits } from "@/lib/canvas/sequence-model";
import { useThemeStore } from "@/stores/use-theme-store";

export type SequenceAiPanelProps = {
    /** 成片序列（集成者现算传入）；null = 还没有分镜表，面板显形不可用原因。 */
    film: FilmSequence | null;
    edits?: SequenceEdits;
    /** 编辑唯一出口：提案确认后回写，宿主走既有历史/持久化（可撤销）。 */
    onEditsChange: (edits: SequenceEdits) => void;
    /**
     * 文本模型调用（集成者注入宿主既有文本渠道，如提示词优化同路
     * requestImageQuestion + buildNodeConfig text 模型；prompt 进、回复文本出）。
     * 未注入时 AI 选片/音效按钮禁用并明示，自动剪提案（零调用）不受影响。
     * 失败须以 Error 抛出，面板显形原文，不静默吞。
     */
    callTextModel?: (prompt: string) => Promise<string>;
    /** 模型目录声明的能力清单（ASR 门控判定用）；缺省按当前目录口径（无转写）。 */
    declaredCapabilities?: readonly string[];
};

type BusyKind = "selection" | "sfx" | "semantic" | null;

/**
 * AI 剪辑面板（第四批泳道 E）：自动剪提案逐条/一键应用或忽略、AI 选片与音效建议
 * 触发与结果展示、字幕生成入口与 ASR 门控明示。提案不自动落——确认位仅用户；
 * 调用/解析失败显形原文，畸形响应整单拒绝不落脏数据（解析在 sequence-ai-edit）。
 */
export function SequenceAiPanel({ film, edits, onEditsChange, callTextModel, declaredCapabilities }: SequenceAiPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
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

    const autoProposals = useMemo(() => (film ? buildAutoEditProposals(film).filter((proposal) => !dismissedIds.has(proposal.id)) : []), [film, dismissedIds]);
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
        if (!film || !callTextModel || busy) return;
        setBusy("selection");
        setError("");
        try {
            const answer = await callTextModel(buildAiSelectionPrompt(film));
            setAiProposals(parseAiSelectionResponse(answer, film).proposals);
        } catch (callError) {
            setAiProposals(null);
            setError(callError instanceof Error ? callError.message : String(callError));
        } finally {
            setBusy(null);
        }
    };

    const runSfx = async () => {
        if (!film || !callTextModel || busy) return;
        setBusy("sfx");
        setError("");
        try {
            const answer = await callTextModel(buildSfxSuggestionPrompt(film));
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
        if (!film || !callTextModel || busy || !film.subtitles.length) return;
        setBusy("semantic");
        setError("");
        try {
            const cues = film.subtitles.map((cue) => ({ startSec: cue.startSec, endSec: cue.endSec, text: cue.text }));
            const answer = await callTextModel(buildSemanticSplitPrompt(cues));
            setSemanticCues(parseSemanticSplitResponse(answer, cues));
        } catch (callError) {
            setSemanticCues(null);
            setError(callError instanceof Error ? callError.message : String(callError));
        } finally {
            setBusy(null);
        }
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
                <button type="button" className={actionClass} disabled={!callTextModel || busy !== null} onClick={() => void runSelection()}>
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
                <button type="button" className={actionClass} disabled={!callTextModel || busy !== null} onClick={() => void runSfx()}>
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
                <button type="button" className={`${actionClass} mt-2`} disabled={!callTextModel || busy !== null || !film.subtitles.length} onClick={() => void runSemanticSplit()}>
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
            </div>

            {!callTextModel ? (
                <p className="text-sm" style={{ color: theme.node.muted }}>
                    {t("timeline4e.ai.modelNotWired")}
                </p>
            ) : null}
            {error ? (
                <p className="whitespace-pre-wrap break-words text-sm" role="alert" style={{ color: theme.node.muted }}>
                    {t("timeline4e.ai.callFailed", { error })}
                </p>
            ) : null}
        </section>
    );
}
