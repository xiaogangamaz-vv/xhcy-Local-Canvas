import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { buildAnchoredShotPrompt } from "@/lib/canvas/storyboard-assets";
import { storyboardShotKey } from "@/lib/canvas/storyboard-board-edit";
import { buildScriptBodyCards, deriveScriptStageRing } from "@/lib/canvas/storyboard-forms";
import { applyShotReview, CONTINUITY_CHECK_IDS, type StoryboardMirror, type StoryboardShotMirror, type StoryboardShotState } from "@/lib/canvas/storyboard-mirror";
import { filterProductionRows, type ShotProductionRow, type ShotProductionStatus } from "@/lib/canvas/storyboard-view-model";
import {
    defaultVisibleColumns,
    filterStoryboardShots,
    listStoryboardSceneRefs,
    paginateStoryboardShots,
    setStoryboardShotSubjectAnchor,
    STORYBOARD_TABLE_COLUMNS,
    STORYBOARD_TABLE_PAGE_SIZE,
    updateStoryboardShotField,
    type StoryboardEditableField,
    type StoryboardTableColumnId,
} from "@/lib/canvas/storyboard-table";
import { STORYBOARD_SHOT_STATES } from "@/lib/canvas/storyboard-view-model";
import type { Subject } from "@/lib/canvas/subject-library";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

/**
 * 剧本两种形态的视图层（ComfyReel 剧本 L 项）：阶段环 + 正文卡 + 分镜表表格直编。
 * 全部读同一份分镜镜像派生，不持有第二套状态；表格写回走 storyboard-table 纯函数，
 * 失败原因经 onError 显形到看板面板。
 */

export function ScriptStageRing({ mirror, subjects }: { mirror: StoryboardMirror; subjects: Subject[] }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const ring = useMemo(() => deriveScriptStageRing(mirror, subjects), [mirror, subjects]);
    const labels = { confirmShots: t("storyboard.script.ringConfirmShots"), prepareAssets: t("storyboard.script.ringPrepareAssets"), composePrompts: t("storyboard.script.ringComposePrompts") };
    const radius = 13;
    const circumference = 2 * Math.PI * radius;
    return (
        <div className="px-3 pb-2" title={t("storyboard.script.ringHint")}>
            <div className="flex items-center gap-4">
                {ring.map((item, index) => (
                    <span key={item.id} className="flex items-center gap-1.5">
                        {index > 0 ? <span className="mr-2.5 h-px w-4" style={{ background: theme.toolbar.border }} /> : null}
                        <svg width="32" height="32" viewBox="0 0 32 32" className="-rotate-90">
                            <circle cx="16" cy="16" r={radius} fill="none" strokeWidth="3" style={{ stroke: theme.toolbar.border }} />
                            <circle
                                cx="16"
                                cy="16"
                                r={radius}
                                fill="none"
                                strokeWidth="3"
                                strokeLinecap="round"
                                strokeDasharray={circumference}
                                strokeDashoffset={circumference * (1 - item.ratio)}
                                style={{ stroke: item.done ? theme.node.text : theme.node.muted }}
                            />
                        </svg>
                        <span className="-ml-9 flex size-5 items-center justify-center text-[10px] tabular-nums" style={{ color: theme.node.text }}>
                            {item.done ? <Check className="size-3.5" /> : t("storyboard.script.ringCount", { ready: item.ready, total: item.total })}
                        </span>
                        <span className="text-[11px]" style={{ color: item.done ? theme.node.text : theme.node.muted }}>
                            {labels[item.id]}
                        </span>
                    </span>
                ))}
            </div>
        </div>
    );
}

export function ScriptBodyView({ mirror }: { mirror: StoryboardMirror }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const cards = useMemo(() => buildScriptBodyCards(mirror), [mirror]);
    if (!cards.length) {
        return (
            <div className="px-3 py-3 text-[11px]" style={{ color: theme.node.muted }}>
                {t("storyboard.script.body.empty")}
            </div>
        );
    }
    return (
        <div className="flex flex-col gap-2 p-3">
            {cards.map((card, cardIndex) => (
                <div key={`${card.sceneRef ?? "anon"}-${cardIndex}`} className="rounded-lg border p-2.5" style={{ borderColor: theme.toolbar.border }}>
                    <div className="flex items-baseline justify-between gap-2 pb-1.5">
                        <span className="text-xs font-medium" style={{ color: theme.node.text }}>
                            {card.sceneRef || t("storyboard.script.body.unnamedScene")}
                        </span>
                        {card.totalDurationSec > 0 ? (
                            <span className="text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                                {t("storyboard.script.body.duration", { seconds: card.totalDurationSec })}
                            </span>
                        ) : null}
                    </div>
                    {card.shots.map((shot) => (
                        <div key={shot.no} className="py-0.5 text-xs leading-relaxed">
                            <span className="tabular-nums" style={{ color: theme.node.muted }}>
                                {t("storyboard.script.body.shotLine", { no: shot.no })}
                                {shot.shotSize ? ` · ${shot.shotSize}` : ""}
                                {shot.duration !== undefined ? ` · ${t("storyboard.script.body.duration", { seconds: shot.duration })}` : ""}
                            </span>
                            <span className="ml-2" style={{ color: theme.node.text }}>
                                {shot.title || t("canvas.storyboardPanel.untitledShot")}
                            </span>
                            {shot.dialogue ? (
                                <div className="pl-4" style={{ color: theme.node.muted }}>
                                    {shot.speaker ? `${shot.speaker}：${shot.dialogue}` : shot.dialogue}
                                </div>
                            ) : null}
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
}

type TableViewProps = {
    nodes: CanvasNodeData[];
    boardNodeId: string;
    mirror: StoryboardMirror;
    subjects: Subject[];
    editable: boolean;
    onNodesChange?: (nodes: CanvasNodeData[]) => void;
    onError: (error: string | null) => void;
    /** C1 生产清单行与筛选（点击统计筛选后只显示该状态镜头）。 */
    productionRows?: ShotProductionRow[];
    productionFilter?: ShotProductionStatus | "all";
};

export function StoryboardTableView({ nodes, boardNodeId, mirror, subjects, editable, onNodesChange, onError, productionRows, productionFilter }: TableViewProps) {
    const { t, i18n } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [visibleColumns, setVisibleColumns] = useState<Set<StoryboardTableColumnId>>(defaultVisibleColumns);
    const [query, setQuery] = useState("");
    const [stateFilter, setStateFilter] = useState<StoryboardShotState | "all">("all");
    const [sceneFilter, setSceneFilter] = useState<string>("all");
    const [onlyMissingPrompt, setOnlyMissingPrompt] = useState(false);
    const [onlyUnanchored, setOnlyUnanchored] = useState(false);
    const [page, setPage] = useState(1);
    const [expandedKey, setExpandedKey] = useState<string | null>(null);

    const sceneRefs = useMemo(() => listStoryboardSceneRefs(mirror.shots), [mirror.shots]);
    const productionByShotId = useMemo(() => new Map((productionRows || []).filter((row) => row.shotId).map((row) => [row.shotId as string, row])), [productionRows]);
    const filtered = useMemo(() => {
        const base = filterStoryboardShots(mirror.shots, { query, state: stateFilter, sceneRef: sceneFilter, onlyMissingPrompt, onlyUnanchored });
        if (!productionFilter || productionFilter === "all" || !productionRows) return base;
        const allowed = new Set(filterProductionRows(productionRows, productionFilter).map((row) => row.shotId));
        return base.filter((shot) => shot.id && allowed.has(shot.id));
    }, [mirror.shots, query, stateFilter, sceneFilter, onlyMissingPrompt, onlyUnanchored, productionFilter, productionRows]);
    const paged = paginateStoryboardShots(filtered, page);
    const columns = STORYBOARD_TABLE_COLUMNS.filter((column) => visibleColumns.has(column.id));
    const subjectName = useMemo(() => new Map(subjects.map((subject) => [subject.id, subject.name])), [subjects]);
    const lang = i18n.language?.startsWith("en") ? "en" : "zh";

    const apply = (result: { nodes: CanvasNodeData[]; error?: string }) => {
        if (result.error) {
            onError(result.error);
            return;
        }
        onError(null);
        if (result.nodes !== nodes) onNodesChange?.(result.nodes);
    };
    const editField = (shotKey: string, field: StoryboardEditableField, value: string) => {
        if (editable) apply(updateStoryboardShotField(nodes, boardNodeId, shotKey, field, value));
    };
    const resetPage = () => setPage(1);

    const inputClass = "w-full min-w-0 rounded border bg-transparent px-1 py-0.5 text-[11px] outline-none";
    const inputStyle = { borderColor: theme.toolbar.border, color: theme.node.text };
    const cellInput = (shot: StoryboardShotMirror, shotKey: string, field: StoryboardEditableField, value: string) => (
        <input
            key={`${shotKey}-${field}-${value}`}
            className={inputClass}
            style={inputStyle}
            defaultValue={value}
            disabled={!editable}
            aria-label={t(`storyboard.script.table.col.${field}`)}
            onBlur={(event) => {
                if (event.target.value !== value) editField(shotKey, field, event.target.value);
            }}
            onKeyDown={(event) => {
                if (event.key === "Enter") (event.target as HTMLInputElement).blur();
            }}
        />
    );

    const renderCell = (columnId: StoryboardTableColumnId, shot: StoryboardShotMirror, shotKey: string) => {
        switch (columnId) {
            case "no":
                return <span className="tabular-nums">{String(shot.no).padStart(2, "0")}</span>;
            case "title":
                return cellInput(shot, shotKey, "title", shot.title ?? "");
            case "shotSize":
                return cellInput(shot, shotKey, "shotSize", shot.shotSize ?? "");
            case "duration":
                return cellInput(shot, shotKey, "duration", shot.duration !== undefined ? String(shot.duration) : "");
            case "sceneRef":
                return cellInput(shot, shotKey, "sceneRef", shot.sceneRef ?? "");
            case "speaker":
                return cellInput(shot, shotKey, "speaker", shot.speaker ?? "");
            case "dialogue":
                return cellInput(shot, shotKey, "dialogue", shot.dialogue ?? "");
            case "imagePrompt":
                return cellInput(shot, shotKey, "imagePrompt", shot.imagePrompt ?? "");
            case "motionPrompt":
                return cellInput(shot, shotKey, "motionPrompt", shot.motionPrompt ?? "");
            case "composition":
            case "narrative":
            case "cameraMovement":
            case "action":
            case "audioNote":
                return cellInput(shot, shotKey, columnId, shot[columnId] ?? "");
            case "state":
                return (
                    <select className={inputClass} style={inputStyle} value={shot.state} disabled={!editable} aria-label={t("storyboard.script.table.col.state")} onChange={(event) => editField(shotKey, "state", event.target.value)}>
                        {STORYBOARD_SHOT_STATES.map((state) => (
                            <option key={state} value={state}>
                                {t(`canvas.storyboardPanel.shotStates.${state}`)}
                            </option>
                        ))}
                    </select>
                );
            case "production": {
                const row = shot.id ? productionByShotId.get(shot.id) : undefined;
                if (!row) return <span>—</span>;
                return (
                    <span className="flex items-center gap-1.5">
                        {row.thumbnail?.contentUrl ? (
                            row.thumbnail.kind === "video" ? (
                                <video src={row.thumbnail.contentUrl} className="h-6 w-10 shrink-0 rounded object-cover" muted preload="metadata" />
                            ) : (
                                <img src={row.thumbnail.contentUrl} alt="" className="h-6 w-10 shrink-0 rounded object-cover" />
                            )
                        ) : null}
                        <span className="min-w-0">
                            <span className="block truncate">
                                {t(`storyboard.production.status.${row.status}`)}
                                {row.adoptedLabel ? ` · ${t("storyboard.production.adopted", { label: row.adoptedLabel })}` : ""}
                            </span>
                            <span className="block truncate" style={{ color: theme.node.muted }}>
                                {t("storyboard.production.candidates", { ready: row.readyCandidateCount, total: row.candidateCount })}
                                {row.plannedSec !== undefined || row.actualSec !== undefined ? ` · ${t("storyboard.production.plannedActual", { planned: row.plannedSec ?? "?", actual: row.actualSec ?? "?" })}` : ""}
                            </span>
                        </span>
                    </span>
                );
            }
            case "subjects":
                return (
                    <span className="block truncate" title={(shot.subjectIds ?? []).map((id) => subjectName.get(id) ?? id).join("、")}>
                        {(shot.subjectIds ?? []).map((id) => subjectName.get(id) ?? id).join("、") || "—"}
                    </span>
                );
        }
    };

    return (
        <div className="flex flex-col gap-2 p-3">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]" style={{ color: theme.node.muted }}>
                <input
                    className="w-44 rounded-md border bg-transparent px-2 py-1 text-[11px] outline-none"
                    style={inputStyle}
                    value={query}
                    placeholder={t("storyboard.script.table.filterQuery")}
                    onChange={(event) => {
                        setQuery(event.target.value);
                        resetPage();
                    }}
                />
                <select
                    className="rounded-md border bg-transparent px-1.5 py-1 text-[11px] outline-none"
                    style={inputStyle}
                    value={stateFilter}
                    aria-label={t("storyboard.script.table.filterState")}
                    onChange={(event) => {
                        setStateFilter(event.target.value as StoryboardShotState | "all");
                        resetPage();
                    }}
                >
                    <option value="all">{t("storyboard.script.table.filterState")}</option>
                    {STORYBOARD_SHOT_STATES.map((state) => (
                        <option key={state} value={state}>
                            {t(`canvas.storyboardPanel.shotStates.${state}`)}
                        </option>
                    ))}
                </select>
                <select
                    className="rounded-md border bg-transparent px-1.5 py-1 text-[11px] outline-none"
                    style={inputStyle}
                    value={sceneFilter}
                    aria-label={t("storyboard.script.table.filterScene")}
                    onChange={(event) => {
                        setSceneFilter(event.target.value);
                        resetPage();
                    }}
                >
                    <option value="all">{t("storyboard.script.table.filterScene")}</option>
                    {sceneRefs.map((ref) => (
                        <option key={ref} value={ref}>
                            {ref}
                        </option>
                    ))}
                </select>
                <label className="flex items-center gap-1">
                    <input
                        type="checkbox"
                        checked={onlyMissingPrompt}
                        onChange={(event) => {
                            setOnlyMissingPrompt(event.target.checked);
                            resetPage();
                        }}
                    />
                    {t("storyboard.script.table.onlyMissingPrompt")}
                </label>
                <label className="flex items-center gap-1">
                    <input
                        type="checkbox"
                        checked={onlyUnanchored}
                        onChange={(event) => {
                            setOnlyUnanchored(event.target.checked);
                            resetPage();
                        }}
                    />
                    {t("storyboard.script.table.onlyUnanchored")}
                </label>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]" style={{ color: theme.node.muted }}>
                <span>{t("storyboard.script.table.columns")}</span>
                {STORYBOARD_TABLE_COLUMNS.map((column) => (
                    <label key={column.id} className="flex items-center gap-1">
                        <input
                            type="checkbox"
                            checked={visibleColumns.has(column.id)}
                            onChange={(event) => {
                                setVisibleColumns((current) => {
                                    const next = new Set(current);
                                    if (event.target.checked) next.add(column.id);
                                    else next.delete(column.id);
                                    return next;
                                });
                            }}
                        />
                        {t(`storyboard.script.table.col.${column.id}`)}
                    </label>
                ))}
            </div>
            <div className="text-[11px]" style={{ color: theme.node.muted }}>
                {t("storyboard.script.table.editHint")}
            </div>
            {paged.rows.length === 0 ? (
                <div className="py-2 text-[11px]" style={{ color: theme.node.muted }}>
                    {t("storyboard.script.table.empty")}
                </div>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[11px]" style={{ color: theme.node.text }}>
                        <thead>
                            <tr>
                                <th className="w-6 pb-1 text-left font-normal" style={{ color: theme.node.muted }} />
                                {columns.map((column) => (
                                    <th key={column.id} className="min-w-16 pb-1 pr-2 text-left font-normal" style={{ color: theme.node.muted }}>
                                        {t(`storyboard.script.table.col.${column.id}`)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {paged.rows.map((shot) => {
                                const shotIndex = mirror.shots.indexOf(shot);
                                const shotKey = storyboardShotKey(shot, shotIndex);
                                const expanded = expandedKey === shotKey;
                                return [
                                    <tr key={shotKey} style={{ borderTop: `1px solid ${theme.toolbar.border}` }}>
                                        <td className="py-1 pr-1 align-top">
                                            <button
                                                type="button"
                                                className="flex size-5 items-center justify-center rounded transition hover:bg-black/5 dark:hover:bg-white/10"
                                                style={{ color: theme.toolbar.item }}
                                                aria-label={expanded ? t("storyboard.script.table.collapse") : t("storyboard.script.table.expand")}
                                                onClick={() => setExpandedKey(expanded ? null : shotKey)}
                                            >
                                                {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                                            </button>
                                        </td>
                                        {columns.map((column) => (
                                            <td key={column.id} className="max-w-44 py-1 pr-2 align-top">
                                                {renderCell(column.id, shot, shotKey)}
                                            </td>
                                        ))}
                                    </tr>,
                                    expanded ? (
                                        <tr key={`${shotKey}-detail`} style={{ borderTop: `1px dashed ${theme.toolbar.border}` }}>
                                            <td />
                                            <td colSpan={columns.length} className="py-2 pr-2">
                                                <ShotDetail
                                                    shot={shot}
                                                    shotKey={shotKey}
                                                    subjects={subjects}
                                                    editable={editable}
                                                    lang={lang}
                                                    onEdit={editField}
                                                    onReview={(patch) => {
                                                        if (!shot.id) return onError(t("storyboard.review.noShotId", { defaultValue: "本镜缺少稳定 id，先经分镜表后处理补 id 再审片" }));
                                                        const result = applyShotReview(nodes, boardNodeId, shot.id, patch);
                                                        if (result.error) onError(result.error);
                                                        else {
                                                            onError(null);
                                                            onNodesChange?.(result.nodes);
                                                        }
                                                    }}
                                                    onAnchor={(subjectId, anchored) => {
                                                        if (editable) apply(setStoryboardShotSubjectAnchor(nodes, boardNodeId, shotKey, subjectId, anchored));
                                                    }}
                                                />
                                            </td>
                                        </tr>
                                    ) : null,
                                ];
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            <div className="flex items-center gap-2 text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                <button type="button" className="rounded-md px-2 py-0.5 transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)}>
                    {t("storyboard.script.table.prevPage")}
                </button>
                <span>{t("storyboard.script.table.pageInfo", { page: paged.page, pageCount: paged.pageCount, total: paged.total, size: STORYBOARD_TABLE_PAGE_SIZE })}</span>
                <button type="button" className="rounded-md px-2 py-0.5 transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10" disabled={paged.page >= paged.pageCount} onClick={() => setPage(paged.page + 1)}>
                    {t("storyboard.script.table.nextPage")}
                </button>
            </div>
        </div>
    );
}

function ShotDetail({
    shot,
    shotKey,
    subjects,
    editable,
    lang,
    onEdit,
    onAnchor,
    onReview,
}: {
    shot: StoryboardShotMirror;
    shotKey: string;
    subjects: Subject[];
    editable: boolean;
    lang: "zh" | "en";
    onEdit: (shotKey: string, field: StoryboardEditableField, value: string) => void;
    onAnchor: (subjectId: string, anchored: boolean) => void;
    onReview: (patch: Parameters<typeof applyShotReview>[3]) => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const textareaClass = "w-full rounded-md border bg-transparent px-2 py-1 text-[11px] outline-none";
    const textareaStyle = { borderColor: theme.toolbar.border, color: theme.node.text };
    const promptField = (field: "dialogue" | "imagePrompt" | "motionPrompt", value: string) => (
        <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span style={{ color: theme.node.muted }}>{t(`storyboard.script.table.col.${field}`)}</span>
            <textarea
                key={`${shotKey}-${field}-${value}`}
                className={textareaClass}
                style={textareaStyle}
                rows={2}
                defaultValue={value}
                disabled={!editable}
                onBlur={(event) => {
                    if (event.target.value !== value) onEdit(shotKey, field, event.target.value);
                }}
            />
        </label>
    );
    return (
        <div className="flex flex-col gap-2 text-[11px]">
            <div className="flex gap-2">
                {promptField("dialogue", shot.dialogue ?? "")}
                {promptField("imagePrompt", shot.imagePrompt ?? "")}
                {promptField("motionPrompt", shot.motionPrompt ?? "")}
            </div>
            <div>
                <div className="pb-1" style={{ color: theme.node.muted }}>
                    {t("storyboard.script.table.col.subjects")} · {t("storyboard.script.table.anchorHint")}
                </div>
                {subjects.length === 0 ? (
                    <div style={{ color: theme.node.muted }}>{t("storyboard.script.table.noSubjects")}</div>
                ) : (
                    <div className="flex flex-wrap gap-1.5">
                        {subjects.map((subject) => {
                            const anchored = (shot.subjectIds ?? []).includes(subject.id);
                            return (
                                <label key={subject.id} className="flex items-center gap-1 rounded-md px-1.5 py-0.5" style={anchored ? { background: theme.toolbar.activeBg, color: theme.node.text } : { color: theme.node.muted }}>
                                    <input type="checkbox" checked={anchored} disabled={!editable} onChange={(event) => onAnchor(subject.id, event.target.checked)} />
                                    {subject.name}
                                    <span style={{ color: theme.node.muted }}>{t(`subjects.kind.${subject.kind}`)}</span>
                                </label>
                            );
                        })}
                    </div>
                )}
            </div>
            <div className="flex flex-col gap-1.5">
                <span style={{ color: theme.node.muted }}>{t("storyboard.production.continuityNote")}</span>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                    {CONTINUITY_CHECK_IDS.map((id) => (
                        <label key={id} className="flex items-center gap-1">
                            <input
                                type="checkbox"
                                disabled={!editable}
                                checked={(shot.review?.continuityChecks || []).includes(id)}
                                onChange={(event) => {
                                    const current = shot.review?.continuityChecks || [];
                                    onReview({ continuityChecks: event.target.checked ? [...current, id] : current.filter((item) => item !== id) });
                                }}
                            />
                            {t(`storyboard.production.checks.${id}`)}
                        </label>
                    ))}
                </div>
                <textarea
                    key={`${shotKey}-continuity-${shot.review?.continuityNote || ""}`}
                    className={textareaClass}
                    style={textareaStyle}
                    rows={2}
                    defaultValue={shot.review?.continuityNote || ""}
                    disabled={!editable}
                    placeholder={t("storyboard.production.continuityNoteHint")}
                    aria-label={t("storyboard.production.continuityNote")}
                    onBlur={(event) => {
                        if (event.target.value.trim() !== (shot.review?.continuityNote || "")) onReview({ continuityNote: event.target.value });
                    }}
                />
                <input
                    key={`${shotKey}-reshoot-${shot.review?.reshootReason || ""}`}
                    className={textareaClass}
                    style={textareaStyle}
                    defaultValue={shot.review?.reshootReason || ""}
                    disabled={!editable}
                    placeholder={t("storyboard.review.reshootPlaceholder")}
                    aria-label={t("storyboard.production.reshootReason")}
                    onBlur={(event) => {
                        if (event.target.value.trim() !== (shot.review?.reshootReason || "")) onReview({ reshootReason: event.target.value.trim() || null });
                    }}
                />
            </div>
            <div>
                <div className="pb-1" style={{ color: theme.node.muted }}>
                    {t("storyboard.script.table.anchoredPrompt")}
                </div>
                <pre className="whitespace-pre-wrap rounded-md border p-2 font-sans" style={{ borderColor: theme.toolbar.border, color: theme.node.text }}>
                    {buildAnchoredShotPrompt(shot, subjects, lang) || "—"}
                </pre>
            </div>
        </div>
    );
}
