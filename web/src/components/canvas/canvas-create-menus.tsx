import { useEffect, useMemo, useState } from "react";
import { History as HistoryIcon, ImageIcon, List, Music2, Palette, Search, Settings2, User, Video, X, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { filterCreateMenuItems, historyEntryAddState } from "@/lib/canvas/create-menu-search";
import { mergeGenerationHistory, readWorkbenchHistoryEntries, type UnifiedGenerationHistoryEntry, type WorkbenchHistoryEntry } from "@/lib/canvas/generation-history";
import { getNodeSpec } from "@/constant/canvas";
import { listNodeDefinitions, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { useGenerationTaskStore } from "@/stores/use-generation-task-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type ConnectionHandle, type Position } from "@/types/canvas";
import { useViewportClamp } from "./use-viewport-clamp";

export type PendingConnectionCreate = {
    connection: ConnectionHandle;
    position: Position;
};

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];

function MenuSearchInput({ theme, value, onChange }: { theme: Theme; value: string; onChange: (value: string) => void }) {
    const { t } = useTranslation();
    return (
        <label className="mb-1.5 flex h-9 items-center gap-2 rounded-xl border px-2.5" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
            <Search className="size-4 shrink-0" />
            <input
                autoFocus
                value={value}
                placeholder={t("canvas.createMenu.searchPlaceholder")}
                aria-label={t("canvas.createMenu.searchPlaceholder")}
                className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                style={{ color: theme.node.text }}
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

export function ConnectionCreateMenu({
    pending,
    scale = 1,
    onCreate,
    onClose,
}: {
    pending: PendingConnectionCreate;
    scale?: number;
    onCreate: (type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video | CanvasNodeType.Audio | CanvasNodeType.Character | CanvasNodeType.Style) => void;
    onClose: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const [query, setQuery] = useState("");
    const options: Array<{ type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video | CanvasNodeType.Audio | CanvasNodeType.Character | CanvasNodeType.Style; icon: React.ReactNode; title: string; description?: string; keywords: string }> =
        [
            { type: CanvasNodeType.Text, icon: <List className="size-4" />, title: t("canvas.createMenu.text"), description: t("canvas.createMenu.textDescription"), keywords: "text wenben" },
            { type: CanvasNodeType.Image, icon: <ImageIcon className="size-4" />, title: t("canvas.createMenu.image"), description: undefined, keywords: "image tupian" },
            { type: CanvasNodeType.Video, icon: <Video className="size-4" />, title: t("canvas.createMenu.video"), description: undefined, keywords: "video shipin" },
            { type: CanvasNodeType.Audio, icon: <Music2 className="size-4" />, title: t("canvas.createMenu.audio"), description: undefined, keywords: "audio yinpin" },
            { type: CanvasNodeType.Config, icon: <Settings2 className="size-4" />, title: t("canvas.createMenu.config"), description: t("canvas.createMenu.configDescription"), keywords: "config peizhi" },
            { type: CanvasNodeType.Character, icon: <User className="size-4" />, title: t("canvas.nodeTypes.character"), description: undefined, keywords: "character juese" },
            { type: CanvasNodeType.Style, icon: <Palette className="size-4" />, title: t("canvas.nodeTypes.style"), description: t("canvas.createMenu.styleDescription"), keywords: "style fengge daoyan peise" },
        ];
    const visible = filterCreateMenuItems(options, query);
    const [menuRef, clampOffset] = useViewportClamp<HTMLDivElement>([pending.position.x, pending.position.y]);
    return (
        <div
            ref={menuRef}
            className="absolute z-[120] max-h-[calc(100vh-24px)] w-[240px] overflow-y-auto rounded-2xl border p-2 shadow-2xl backdrop-blur thin-scrollbar"
            data-connection-create-menu
            style={{ left: pending.position.x + clampOffset.x / scale, top: pending.position.y + clampOffset.y / scale, transform: `scale(${1 / scale})`, transformOrigin: "top left", background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="text-sm font-medium" style={{ color: theme.node.muted }}>
                    {t("canvas.createMenu.fromNode")}
                </span>
                <button type="button" className="grid size-7 place-items-center rounded-lg text-base opacity-55 transition hover:bg-white/10 hover:opacity-100" onClick={onClose} aria-label={t("canvas.createMenu.close")}>
                    ×
                </button>
            </div>
            <MenuSearchInput theme={theme} value={query} onChange={setQuery} />
            <div className="grid gap-0.5">
                {visible.map((option) => (
                    <ConnectionCreateOption key={option.type} theme={theme} icon={option.icon} title={option.title} description={option.description} onClick={() => onCreate(option.type)} />
                ))}
                {!visible.length ? (
                    <div className="px-2 py-3 text-sm" style={{ color: theme.node.muted }}>
                        {t("canvas.createMenu.noMatch")}
                    </div>
                ) : null}
            </div>
        </div>
    );
}

export function ConnectionCreateOption({ theme, icon, title, description, onClick }: { theme: Theme; icon: React.ReactNode; title: string; description?: string; onClick?: () => void }) {
    return (
        <button
            type="button"
            className="flex h-12 w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 text-left transition"
            style={{ color: theme.node.text }}
            onClick={onClick}
            onMouseEnter={(event) => (event.currentTarget.style.background = theme.node.fill)}
            onMouseLeave={(event) => (event.currentTarget.style.background = "transparent")}
        >
            <span className="grid size-9 shrink-0 place-items-center rounded-lg" style={{ background: theme.node.fill, color: theme.node.muted }}>
                {icon}
            </span>
            <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-sm font-medium leading-5">{title}</span>
                {description ? (
                    <span className="mt-0.5 block truncate text-xs" style={{ color: theme.node.muted }}>
                        {description}
                    </span>
                ) : null}
            </span>
        </button>
    );
}

/**
 * 「从生成历史添加」列表：读统一生成历史（任务记录 + 生图/视频工作台日志，
 * generation-history 读模型），选中可添加条目回调宿主落节点（草稿映射见
 * create-menu-search.historyEntryToNodeDraft）。失败/无预览条目禁用并显形原因。
 */
export function HistoryAddList({ theme, onAddFromHistory }: { theme: Theme; onAddFromHistory: (entry: UnifiedGenerationHistoryEntry) => void }) {
    const { t } = useTranslation();
    const tasks = useGenerationTaskStore((state) => state.tasks);
    const [workbench, setWorkbench] = useState<WorkbenchHistoryEntry[] | null>(null);
    const [loadError, setLoadError] = useState("");
    useEffect(() => {
        let cancelled = false;
        readWorkbenchHistoryEntries()
            .then((entries) => {
                if (!cancelled) setWorkbench(entries);
            })
            .catch((error: unknown) => {
                if (!cancelled) {
                    setWorkbench([]);
                    setLoadError(error instanceof Error ? error.message : String(error));
                }
            });
        return () => {
            cancelled = true;
        };
    }, []);
    const entries = useMemo(() => mergeGenerationHistory(tasks, workbench ?? []).slice(0, 30), [tasks, workbench]);
    if (workbench === null)
        return (
            <div className="px-2 py-3 text-sm" style={{ color: theme.node.muted }}>
                {t("canvas.createMenu.historyLoading")}
            </div>
        );
    return (
        <div className="grid gap-0.5">
            {loadError ? (
                <div className="px-2 py-2 text-xs" role="alert" style={{ color: theme.node.muted }}>
                    {t("canvas.createMenu.historyLoadFailed")}：{loadError}
                </div>
            ) : null}
            {!entries.length ? (
                <div className="px-2 py-3 text-sm" style={{ color: theme.node.muted }}>
                    {t("canvas.createMenu.historyEmpty")}
                </div>
            ) : null}
            {entries.map((entry) => {
                const state = historyEntryAddState(entry);
                const reason = state.reasonKey === "failed" ? t("canvas.createMenu.historyFailed") : state.reasonKey === "noPreview" ? t("canvas.createMenu.historyNoPreview") : undefined;
                return (
                    <button
                        key={`${entry.source}-${entry.id}`}
                        type="button"
                        disabled={!state.addable}
                        title={reason || entry.promptSummary || entry.title}
                        className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition ${state.addable ? "cursor-pointer" : "cursor-not-allowed opacity-45"}`}
                        style={{ color: theme.node.text }}
                        onClick={() => state.addable && onAddFromHistory(entry)}
                        onMouseEnter={(event) => state.addable && (event.currentTarget.style.background = theme.node.fill)}
                        onMouseLeave={(event) => (event.currentTarget.style.background = "transparent")}
                    >
                        {entry.preview?.kind === "image" && entry.preview.url ? (
                            <img src={entry.preview.url} alt="" className="size-9 shrink-0 rounded-lg object-cover" />
                        ) : (
                            <span className="grid size-9 shrink-0 place-items-center rounded-lg" style={{ background: theme.node.fill, color: theme.node.muted }}>
                                {entry.kind === "video" ? <Video className="size-4" /> : entry.kind === "image" ? <ImageIcon className="size-4" /> : <List className="size-4" />}
                            </span>
                        )}
                        <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm leading-5">{entry.title || entry.promptSummary || t("canvas.createMenu.historyUntitled")}</span>
                            <span className="block truncate text-xs" style={{ color: theme.node.muted }}>
                                {reason || new Date(entry.createdAt).toLocaleString()}
                            </span>
                        </span>
                    </button>
                );
            })}
        </div>
    );
}

export function NodeCreateMenu({
    position,
    scale = 1,
    onCreate,
    onClose,
    onAddFromHistory,
    customActions,
    onRunCustomAction,
}: {
    position: Position;
    scale?: number;
    onCreate: (type: string) => void;
    onClose: () => void;
    /** 从生成历史添加：宿主按 historyEntryToNodeDraft 落节点；未接线时不渲染历史入口。 */
    onAddFromHistory?: (entry: UnifiedGenerationHistoryEntry) => void;
    /** 自定义动作分组（第五批泳道 C）：与节点项共用搜索框过滤；未接线时不渲染。 */
    customActions?: Array<{ id: string; name: string }>;
    onRunCustomAction?: (id: string) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    useNodeRegistryVersion();
    const [menuRef, clampOffset] = useViewportClamp<HTMLDivElement>([position.x, position.y]);
    const [query, setQuery] = useState("");
    const [historyOpen, setHistoryOpen] = useState(false);
    const definitions = listNodeDefinitions().filter((def) => def.showInCreateMenu !== false);
    const visible = filterCreateMenuItems(
        definitions.map((def) => ({ type: def.type, title: getNodeSpec(def.type).title, description: def.description, def })),
        query,
    );
    // Close automatically when clicking outside the menu.
    useEffect(() => {
        const handlePointerDown = (event: PointerEvent) => {
            if (menuRef.current && !menuRef.current.contains(event.target as Node)) onClose();
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        return () => document.removeEventListener("pointerdown", handlePointerDown, true);
    }, [onClose]);
    return (
        <div
            ref={menuRef}
            className="absolute z-[120] max-h-[calc(100vh-24px)] w-[260px] overflow-y-auto rounded-2xl border p-2 shadow-2xl backdrop-blur thin-scrollbar"
            data-canvas-no-zoom
            data-node-create-menu
            style={{ left: position.x + clampOffset.x / scale, top: position.y + clampOffset.y / scale, transform: `scale(${1 / scale})`, transformOrigin: "top left", background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="text-sm font-medium" style={{ color: theme.node.muted }}>
                    {historyOpen ? t("canvas.createMenu.fromHistory") : t("canvas.createMenu.select")}
                </span>
                <button type="button" className="grid size-7 place-items-center rounded-lg opacity-55 transition hover:opacity-100" onClick={onClose} aria-label={t("canvas.createMenu.close")}>
                    <X className="size-4" />
                </button>
            </div>
            {historyOpen && onAddFromHistory ? (
                <>
                    <button type="button" className="mb-1 px-2 text-sm" style={{ color: theme.node.muted }} onClick={() => setHistoryOpen(false)}>
                        ← {t("canvas.createMenu.back")}
                    </button>
                    <HistoryAddList theme={theme} onAddFromHistory={onAddFromHistory} />
                </>
            ) : (
                <>
                    <MenuSearchInput theme={theme} value={query} onChange={setQuery} />
                    <div className="grid gap-0.5">
                        {visible.map(({ def }) => (
                            <ConnectionCreateOption key={def.type} theme={theme} icon={def.icon} title={getNodeSpec(def.type).title} description={def.description} onClick={() => onCreate(def.type)} />
                        ))}
                        {!visible.length ? (
                            <div className="px-2 py-3 text-sm" style={{ color: theme.node.muted }}>
                                {t("canvas.createMenu.noMatch")}
                            </div>
                        ) : null}
                        {onAddFromHistory ? (
                            <ConnectionCreateOption theme={theme} icon={<HistoryIcon className="size-4" />} title={t("canvas.createMenu.fromHistory")} description={t("canvas.createMenu.fromHistoryDescription")} onClick={() => setHistoryOpen(true)} />
                        ) : null}
                        {customActions?.length && onRunCustomAction ? (
                            <>
                                <div className="px-2 pb-0.5 pt-2 text-[11px] font-medium" style={{ color: theme.node.muted }}>{t("canvas.toolbar.customActions")}</div>
                                {customActions.filter((action) => !query.trim() || action.name.toLowerCase().includes(query.trim().toLowerCase())).map((action) => (
                                    <ConnectionCreateOption key={action.id} theme={theme} icon={<Zap className="size-4" />} title={action.name} onClick={() => onRunCustomAction(action.id)} />
                                ))}
                            </>
                        ) : null}
                    </div>
                </>
            )}
        </div>
    );
}
