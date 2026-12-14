import { useMemo, useState } from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-helpers";
import { applyAssetImport, buildAssetExtractionMessages, buildAssetImagePrompt, parseAssetExtraction, planAssetImport, runBatchAssetImages, SCRIPT_ASSET_KINDS, type BatchAssetImageStatus, type ExtractedAsset } from "@/lib/canvas/storyboard-assets";
import { buildScriptBodyText } from "@/lib/canvas/storyboard-forms";
import type { StoryboardMirror } from "@/lib/canvas/storyboard-mirror";
import { updateSubject, type Subject } from "@/lib/canvas/subject-library";
import { requestGeneration, requestImageQuestion } from "@/services/api/image";
import { uploadImage } from "@/services/image-storage";
import { useAssetStore } from "@/stores/use-asset-store";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * 剧本资产管理视图（ComfyReel 剧本 L 项）：LLM 抽取（用户点击触发、结果可编辑
 * 确认后才落主体库）、资产提示词编辑、批量生成资产图（逐项接既有任务系统，
 * 失败逐项显形）。主体库读写由看板面板持有并经 props 传入，与主体库面板同源。
 */

type AssetsViewProps = {
    mirror: StoryboardMirror;
    subjects: Subject[];
    corrupt: boolean;
    onSubjectsChange: (subjects: Subject[]) => void;
};

type DraftRow = ExtractedAsset & { selected: boolean };

export function StoryboardAssetsView({ mirror, subjects, corrupt, onSubjectsChange }: AssetsViewProps) {
    const { t, i18n } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const addAsset = useAssetStore((state) => state.addAsset);
    const lang = i18n.language?.startsWith("en") ? "en" : "zh";

    const [scriptText, setScriptText] = useState("");
    const [extracting, setExtracting] = useState(false);
    const [extractError, setExtractError] = useState<string | null>(null);
    const [dropped, setDropped] = useState(0);
    const [drafts, setDrafts] = useState<DraftRow[]>([]);
    const [notice, setNotice] = useState<string | null>(null);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [batchStatus, setBatchStatus] = useState<Map<string, { status: BatchAssetImageStatus; error?: string }>>(new Map());
    const [batchRunning, setBatchRunning] = useState(false);
    const [promptDrafts, setPromptDrafts] = useState<Map<string, string>>(new Map());

    const plan = useMemo(() => planAssetImport(drafts, subjects), [drafts, subjects]);
    const selectedDraftCount = drafts.filter((draft) => draft.selected && draft.name.trim()).length;
    const inputClass = "w-full min-w-0 rounded-md border bg-transparent px-2 py-1 text-[11px] outline-none";
    const inputStyle = { borderColor: theme.toolbar.border, color: theme.node.text };
    const flatButton = "flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10";

    const extract = async () => {
        const textConfig = buildGenerationConfig(effectiveConfig, undefined, "text");
        if (!isAiConfigReady(textConfig, textConfig.model)) {
            setExtractError(t("storyboard.script.assets.modelNotReady"));
            return;
        }
        setExtracting(true);
        setExtractError(null);
        setNotice(null);
        try {
            const answer = await requestImageQuestion(
                textConfig,
                buildAssetExtractionMessages(
                    scriptText,
                    subjects.map((subject) => subject.name),
                ),
                () => undefined,
            );
            const result = parseAssetExtraction(answer);
            if (!result.ok) {
                setExtractError(result.error);
                setDrafts([]);
                return;
            }
            setDropped(result.dropped);
            setDrafts(result.assets.map((asset) => ({ ...asset, selected: true })));
            if (!result.assets.length) setExtractError(t("storyboard.script.assets.draftEmpty"));
        } catch (error) {
            setExtractError(error instanceof Error ? error.message : String(error));
        } finally {
            setExtracting(false);
        }
    };

    const importDrafts = () => {
        if (corrupt) return;
        const selected = drafts.filter((draft) => draft.selected);
        const result = applyAssetImport(subjects, selected);
        if (result.subjects !== subjects) onSubjectsChange(result.subjects);
        setNotice(t("storyboard.script.assets.imported", { created: result.created, merged: result.merged }));
        setDrafts([]);
        setDropped(0);
    };

    const updateDraft = (index: number, patch: Partial<DraftRow>) => {
        setDrafts((current) => current.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)));
    };

    const batchGenerate = async () => {
        const imageConfig = buildGenerationConfig(effectiveConfig, undefined, "image");
        if (!isAiConfigReady(imageConfig, imageConfig.model)) {
            setExtractError(t("storyboard.script.assets.imageModelNotReady"));
            return;
        }
        const targets = subjects.filter((subject) => selectedIds.has(subject.id));
        if (!targets.length || batchRunning) return;
        setBatchRunning(true);
        setExtractError(null);
        setNotice(null);
        let current = subjects;
        const { results } = await runBatchAssetImages(
            targets.map((subject) => ({ subject, prompt: buildAssetImagePrompt(subject, lang) })),
            async (item) => {
                const task = useGenerationTaskStore.getState().startTask({
                    source: "canvas",
                    kind: "image",
                    model: imageConfig.model,
                    promptSummary: item.prompt,
                    status: "queued",
                });
                try {
                    const generated = await requestGeneration({ ...imageConfig, count: "1" }, item.prompt, { clientOperationId: task.clientOperationId });
                    const dataUrl = generated[0]?.dataUrl;
                    if (!dataUrl) throw new Error("图像模型没有返回图片");
                    const stored = await uploadImage(dataUrl);
                    const assetId = addAsset({
                        kind: "image",
                        title: item.subject.name,
                        coverUrl: stored.url,
                        tags: [],
                        source: t("storyboard.script.assets.listTitle"),
                        data: { dataUrl: stored.url, storageKey: stored.storageKey, width: stored.width, height: stored.height, bytes: stored.bytes, mimeType: stored.mimeType },
                    });
                    const lockImage = { assetId, storageKey: stored.storageKey, url: stored.url, role: lang === "en" ? "Asset" : "资产图" };
                    const subject = current.find((entry) => entry.id === item.subject.id);
                    if (subject) {
                        current = updateSubject(current, subject.id, { lockImages: [...subject.lockImages, lockImage] });
                        onSubjectsChange(current);
                    }
                    useGenerationTaskStore.getState().finishTask(task.id, { status: "succeeded", successCount: 1, failCount: 0 });
                    return lockImage;
                } catch (error) {
                    useGenerationTaskStore.getState().finishTask(task.id, {
                        status: "failed",
                        error: error instanceof Error ? error.message : String(error),
                        successCount: 0,
                        failCount: 1,
                    });
                    throw error;
                }
            },
            (subjectId, status, error) => {
                setBatchStatus((currentStatus) => new Map(currentStatus).set(subjectId, { status, error }));
            },
        );
        const ok = results.filter((result) => result.status === "succeeded").length;
        setNotice(t("storyboard.script.assets.batchDone", { ok, fail: results.length - ok }));
        setBatchRunning(false);
    };

    const batchDoneCount = [...batchStatus.values()].filter((entry) => entry.status === "succeeded" || entry.status === "failed").length;

    return (
        <div className="flex flex-col gap-3 p-3 text-[11px]">
            {corrupt ? (
                <div role="alert" style={{ color: theme.error.strong }}>
                    {t("storyboard.script.assets.corrupt")}
                </div>
            ) : null}
            {extractError ? (
                <div role="alert" className="leading-relaxed" style={{ color: theme.error.strong }}>
                    {extractError}
                </div>
            ) : null}
            {notice ? <div style={{ color: theme.node.text }}>{notice}</div> : null}

            <section className="flex flex-col gap-1.5">
                <div className="text-xs font-medium" style={{ color: theme.node.text }}>
                    {t("storyboard.script.assets.extractTitle")}
                </div>
                <div className="leading-relaxed" style={{ color: theme.node.muted }}>
                    {t("storyboard.script.assets.extractHint")}
                </div>
                <textarea className={inputClass} style={inputStyle} rows={4} value={scriptText} placeholder={t("storyboard.script.assets.scriptPlaceholder")} onChange={(event) => setScriptText(event.target.value)} />
                <div className="flex items-center gap-1.5">
                    <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={() => setScriptText(buildScriptBodyText(mirror))}>
                        {t("storyboard.script.assets.useBodyText")}
                    </button>
                    <button type="button" className={flatButton} style={{ background: theme.toolbar.activeBg, color: theme.node.text }} disabled={extracting || !scriptText.trim() || corrupt} onClick={() => void extract()}>
                        <Sparkles className="size-3.5" />
                        {extracting ? t("storyboard.script.assets.extracting") : t("storyboard.script.assets.extract")}
                    </button>
                </div>
                {dropped > 0 ? <div style={{ color: theme.node.muted }}>{t("storyboard.script.assets.dropped", { count: dropped })}</div> : null}
                {drafts.map((draft, index) => (
                    <div key={index} className="flex flex-col gap-1.5 rounded-lg border p-2" style={{ borderColor: theme.toolbar.border }}>
                        <div className="flex items-center gap-1.5">
                            <input type="checkbox" checked={draft.selected} aria-label={draft.name} onChange={(event) => updateDraft(index, { selected: event.target.checked })} />
                            <select
                                className="rounded-md border bg-transparent px-1 py-1 outline-none"
                                style={inputStyle}
                                value={draft.kind}
                                aria-label={t("subjects.kindLabel")}
                                onChange={(event) => updateDraft(index, { kind: event.target.value as DraftRow["kind"] })}
                            >
                                {SCRIPT_ASSET_KINDS.map((kind) => (
                                    <option key={kind} value={kind}>
                                        {t(`subjects.kind.${kind}`)}
                                    </option>
                                ))}
                            </select>
                            <input className={inputClass} style={inputStyle} value={draft.name} aria-label={t("subjects.name")} onChange={(event) => updateDraft(index, { name: event.target.value })} />
                            <button
                                type="button"
                                className="flex size-6 shrink-0 items-center justify-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10"
                                style={{ color: theme.toolbar.item }}
                                aria-label={t("storyboard.script.assets.removeDraft")}
                                onClick={() => setDrafts((current) => current.filter((_, i) => i !== index))}
                            >
                                <Trash2 className="size-3.5" />
                            </button>
                        </div>
                        {plan[index]?.existingId ? <div style={{ color: theme.node.muted }}>{t("storyboard.script.assets.existing")}</div> : null}
                        {draft.appearsIn ? <div style={{ color: theme.node.muted }}>{draft.appearsIn}</div> : null}
                        <div className="flex gap-1.5">
                            <input
                                className={inputClass}
                                style={inputStyle}
                                value={draft.appearance}
                                placeholder={t("storyboard.script.assets.appearance")}
                                aria-label={t("storyboard.script.assets.appearance")}
                                onChange={(event) => updateDraft(index, { appearance: event.target.value })}
                            />
                            <input
                                className={inputClass}
                                style={inputStyle}
                                value={draft.outfit}
                                placeholder={t("storyboard.script.assets.outfit")}
                                aria-label={t("storyboard.script.assets.outfit")}
                                onChange={(event) => updateDraft(index, { outfit: event.target.value })}
                            />
                            <input
                                className={inputClass}
                                style={inputStyle}
                                value={draft.personality}
                                placeholder={t("storyboard.script.assets.personality")}
                                aria-label={t("storyboard.script.assets.personality")}
                                onChange={(event) => updateDraft(index, { personality: event.target.value })}
                            />
                        </div>
                        <textarea
                            className={inputClass}
                            style={inputStyle}
                            rows={2}
                            value={draft.assetPrompt}
                            placeholder={t("storyboard.script.assets.assetPromptPlaceholder")}
                            aria-label={t("storyboard.script.assets.assetPrompt")}
                            onChange={(event) => updateDraft(index, { assetPrompt: event.target.value })}
                        />
                    </div>
                ))}
                {drafts.length ? (
                    <div>
                        <button type="button" className={flatButton} style={{ background: theme.toolbar.activeBg, color: theme.node.text }} disabled={!selectedDraftCount || corrupt} onClick={importDrafts}>
                            {t("storyboard.script.assets.importSelected", { count: selectedDraftCount })}
                        </button>
                    </div>
                ) : null}
            </section>

            <section className="flex flex-col gap-1.5" style={{ borderTop: `1px solid ${theme.toolbar.border}`, paddingTop: 10 }}>
                <div className="flex items-center justify-between">
                    <span className="text-xs font-medium" style={{ color: theme.node.text }}>
                        {t("storyboard.script.assets.listTitle")}
                    </span>
                    <button type="button" className={flatButton} style={{ color: theme.toolbar.item }} onClick={() => setSelectedIds(new Set(subjects.filter((subject) => !subject.lockImages.length).map((subject) => subject.id)))}>
                        {t("storyboard.script.assets.selectAllMissing")}
                    </button>
                </div>
                <div className="leading-relaxed" style={{ color: theme.node.muted }}>
                    {t("storyboard.script.assets.batchHint")}
                </div>
                {subjects.length === 0 ? (
                    <div style={{ color: theme.node.muted }}>{t("storyboard.script.assets.listEmpty")}</div>
                ) : (
                    subjects.map((subject) => {
                        const status = batchStatus.get(subject.id);
                        const promptValue = promptDrafts.get(subject.id) ?? subject.assetPrompt ?? "";
                        return (
                            <div key={subject.id} className="flex flex-col gap-1 rounded-lg border p-2" style={{ borderColor: theme.toolbar.border }}>
                                <div className="flex items-center gap-1.5">
                                    <input
                                        type="checkbox"
                                        checked={selectedIds.has(subject.id)}
                                        aria-label={subject.name}
                                        onChange={(event) => {
                                            setSelectedIds((current) => {
                                                const next = new Set(current);
                                                if (event.target.checked) next.add(subject.id);
                                                else next.delete(subject.id);
                                                return next;
                                            });
                                        }}
                                    />
                                    <span className="min-w-0 flex-1 truncate" style={{ color: theme.node.text }}>
                                        {subject.name}
                                        <span className="ml-1.5" style={{ color: theme.node.muted }}>
                                            {t(`subjects.kind.${subject.kind}`)} · {subject.lockImages.length ? t("storyboard.script.assets.hasLockImage", { count: subject.lockImages.length }) : t("storyboard.script.assets.noLockImage")}
                                        </span>
                                    </span>
                                    {status ? <span style={{ color: status.status === "failed" ? theme.error.strong : theme.node.muted }}>{status.status === "failed" ? status.error : status.status}</span> : null}
                                </div>
                                <div className="flex items-start gap-1.5">
                                    <textarea
                                        className={inputClass}
                                        style={inputStyle}
                                        rows={2}
                                        value={promptValue}
                                        placeholder={buildAssetImagePrompt(subject, lang)}
                                        aria-label={t("storyboard.script.assets.assetPrompt")}
                                        onChange={(event) => setPromptDrafts((current) => new Map(current).set(subject.id, event.target.value))}
                                    />
                                    <button
                                        type="button"
                                        className={flatButton}
                                        style={{ color: theme.toolbar.item }}
                                        disabled={corrupt || promptValue === (subject.assetPrompt ?? "")}
                                        onClick={() => {
                                            onSubjectsChange(updateSubject(subjects, subject.id, { assetPrompt: promptValue }));
                                            setNotice(t("storyboard.script.assets.promptSaved"));
                                        }}
                                    >
                                        {t("storyboard.script.assets.savePrompt")}
                                    </button>
                                </div>
                            </div>
                        );
                    })
                )}
                <div className="flex items-center gap-2">
                    <button type="button" className={flatButton} style={{ background: theme.toolbar.activeBg, color: theme.node.text }} disabled={!selectedIds.size || batchRunning || corrupt} onClick={() => void batchGenerate()}>
                        {t("storyboard.script.assets.batchGenerate", { count: selectedIds.size })}
                    </button>
                    {batchRunning ? (
                        <span className="tabular-nums" style={{ color: theme.node.muted }}>
                            {t("storyboard.script.assets.batchRunning", { done: batchDoneCount, total: selectedIds.size })}
                        </span>
                    ) : null}
                </div>
            </section>
        </div>
    );
}
