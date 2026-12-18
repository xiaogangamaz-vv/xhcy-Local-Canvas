import { ArrowLeftRight, Check, ChevronLeft, ChevronRight, FileText, History, Image as ImageIcon, Music2, Plus, Puzzle, Tag, Video, X } from "lucide-react";
import { Popover } from "antd";
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { getConfigResourceInputNodes, getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { orderReferenceIds, REFERENCE_ROLES, type ReferenceRole } from "@/lib/canvas/reference-roles";
import { swapFirstLastFrame, swapReferenceRoles, type ReferenceAddPayload } from "@/lib/canvas/reference-sources";
import { CanvasReferenceSourcePicker } from "./canvas-reference-source-picker";
import { evaluateReferenceUsage, type ReferenceUnusedReason, type ReferenceUsageKind } from "@/lib/canvas/reference-usage";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasConnection, type CanvasGenerationMode, type CanvasNodeData } from "@/types/canvas";

/**
 * 参考图角色标注的接线（由父组件按归属配置节点组装后传入）：roles/order 是该配置节点 metadata 的
 * 消毒后值，两个回调把新值写回该节点。与 annotation.ownerId 对不上的条目不显示标注 UI。
 * order 是同一份顺序列表：图片/视频/音频条目都可拖拽/箭头重排（生成侧各类内按相对序消费），文本不纳入。
 */
export type CanvasReferenceAnnotation = {
    ownerId: string;
    roles: Record<string, ReferenceRole>;
    order: string[];
    onRolesChange: (roles: Record<string, ReferenceRole>) => void;
    onOrderChange: (order: string[]) => void;
};

type ReferenceEntry = {
    node: CanvasNodeData;
    /** 直连到面板节点的来源节点（断开连接时用）。 */
    sourceNodeId: string;
    /** 本条目展开自哪个配置节点的编排（角色标注的归属）；无归属时不存在。 */
    ownerId?: string;
    /** 展开自上游配置节点的输入、本次从面板节点生成不消费（结果节点面板的「上次输入」）。 */
    previous?: boolean;
    /** 能通过 @ 提及选中本条目的 token id（组展开条目只有组 id，口径见 reference-usage）。 */
    mentionIds: string[];
};

const UNUSED_REASON_KEYS: Record<ReferenceUnusedReason, string> = {
    mode: "canvas.references.unusedMode",
    mention: "canvas.references.unusedMention",
    empty: "canvas.references.unusedEmpty",
    duplicate: "canvas.references.unusedDuplicate",
    previous: "canvas.references.unusedPrevious",
    videoWriting: "canvas.references.unusedVideoWriting",
};

export function CanvasNodeReferenceBar({ nodeId, nodes, connections = [], connectedNodes, onDisconnect, onStartSelection, onAddReference, annotation, mode, mentionText, onFocusNode }: { nodeId: string; nodes: CanvasNodeData[]; connections?: CanvasConnection[]; connectedNodes: CanvasNodeData[]; onDisconnect?: (fromNodeId: string, toNodeId: string) => void; onStartSelection?: (nodeId: string) => void; /** 从历史/主体库/素材直加参考（宿主落节点+连线）；未接线时不渲染来源入口。 */ onAddReference?: (payload: ReferenceAddPayload) => void; annotation?: CanvasReferenceAnnotation; mode?: CanvasGenerationMode; mentionText?: string; onFocusNode?: (nodeId: string) => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [dragKey, setDragKey] = useState<string | null>(null);
    const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
    const [addMenuOpen, setAddMenuOpen] = useState(false);
    const [dropTarget, setDropTarget] = useState<{ key: string; after: boolean } | null>(null);
    const panelNode = nodes.find((node) => node.id === nodeId);
    const panelIsConfig = panelNode?.type === CanvasNodeType.Config;
    // 展示口径与生成口径一致：分组展开为组内资源；配置节点展开为它实际消费的资源输入
    // （结果节点连的是配置节点时，参考内容应是当初喂给配置的图片/文本，而不是配置节点本身）；
    // 展开后仍不是资源的节点不展示，避免出现无意义的占位图标。
    // 归属口径：条目展开自某个配置节点的输入时归该配置；面板节点本身是配置节点时，其直连条目归它。
    const references: ReferenceEntry[] = connectedNodes
        .flatMap((sourceNode): ReferenceEntry[] => {
            if (sourceNode.type === CanvasNodeType.Group) return getGroupResourceNodes(sourceNode.id, nodes).map((node) => ({ node, sourceNodeId: sourceNode.id, ownerId: panelIsConfig ? nodeId : undefined, mentionIds: [sourceNode.id] }));
            if (sourceNode.type === CanvasNodeType.Config)
                return getConfigResourceInputNodes(sourceNode.id, nodes, connections).flatMap((node) =>
                    node.type === CanvasNodeType.Group
                        ? getGroupResourceNodes(node.id, nodes).map((child) => ({ node: child, sourceNodeId: sourceNode.id, ownerId: sourceNode.id, previous: sourceNode.id !== nodeId, mentionIds: [node.id] }))
                        : [{ node, sourceNodeId: sourceNode.id, ownerId: sourceNode.id, previous: sourceNode.id !== nodeId, mentionIds: [node.id] }],
                );
            return [{ node: sourceNode, sourceNodeId: sourceNode.id, ownerId: panelIsConfig ? nodeId : undefined, mentionIds: [sourceNode.id] }];
        })
        .filter(({ node }) => isReferenceDisplayNode(node));
    // 可重排条目 = 归属与传入 annotation 一致的媒体条目（图片/视频/音频，文本不纳入顺序）；
    // 它们在条内按持久化顺序排进各自的位置（文本与无归属条目位置不动），展示顺序即生成时的有效顺序。
    // 角色标注只对图片条目开放。
    const entryKind = (entry: ReferenceEntry) => referenceKind(entry.node);
    const isOrderable = (entry: ReferenceEntry) => Boolean(annotation) && entry.ownerId === annotation?.ownerId && entryKind(entry) !== null && entryKind(entry) !== "text";
    const orderable = references.filter(isOrderable);
    const effectiveIds = orderReferenceIds(
        orderable.map((entry) => entry.node.id),
        annotation?.order ?? [],
    );
    const rank = new Map(effectiveIds.map((id, index) => [id, index]));
    const sortedOrderable = [...orderable].sort((a, b) => (rank.get(a.node.id) ?? 0) - (rank.get(b.node.id) ?? 0));
    let orderableCursor = 0;
    const orderedReferences = references.map((entry) => (isOrderable(entry) ? sortedOrderable[orderableCursor++] : entry));
    // 未用判定与生成侧同口径（模式/@/空/重复/上次输入），见 reference-usage。
    const usages = evaluateReferenceUsage(
        orderedReferences.map((entry) => ({ id: entry.node.id, kind: entryKind(entry) ?? "text", hasContent: referenceHasContent(entry.node), previous: entry.previous, mentionIds: entry.mentionIds })),
        { mode, mentionText },
    );
    // 序号角标：类内有效顺序编号，只给本次真消费的媒体条目（与模型看到的编号对齐）；
    // 上次输入条目按归属配置的顺序编号（下次从配置生成时的序号），空内容/重复的仍不编号。
    const kindCounters = new Map<ReferenceUsageKind, number>();
    const seenForIndex = new Set<string>();
    const indexLabels = orderedReferences.map((entry, index) => {
        const kind = entryKind(entry);
        if (!kind || kind === "text") return undefined;
        const usage = usages[index];
        const candidate = (usage.used || (!usage.used && usage.reason === "previous")) && referenceHasContent(entry.node);
        const eligible = candidate && !seenForIndex.has(entry.node.id);
        if (candidate) seenForIndex.add(entry.node.id);
        if (!eligible) return undefined;
        const next = (kindCounters.get(kind) ?? 0) + 1;
        kindCounters.set(kind, next);
        return next;
    });
    const moveOrderable = (sortedIndex: number, direction: -1 | 1) => {
        if (!annotation) return;
        const target = sortedIndex + direction;
        if (target < 0 || target >= effectiveIds.length) return;
        const next = [...effectiveIds];
        [next[sortedIndex], next[target]] = [next[target], next[sortedIndex]];
        annotation.onOrderChange(next);
    };
    const dropOrderable = (dragged: ReferenceEntry, target: ReferenceEntry, after: boolean) => {
        if (!annotation || dragged === target) return;
        const from = sortedOrderable.indexOf(dragged);
        const to = sortedOrderable.indexOf(target);
        if (from < 0 || to < 0) return;
        const next = [...effectiveIds];
        const [moved] = next.splice(from, 1);
        let insertAt = to + (after ? 1 : 0);
        if (from < insertAt) insertAt -= 1;
        if (insertAt === from) return;
        next.splice(insertAt, 0, moved);
        annotation.onOrderChange(next);
    };
    const imageOrderableIds = sortedOrderable.filter((entry) => isImageReferenceNode(entry.node)).map((entry) => entry.node.id);
    const entryKey = (entry: ReferenceEntry) => `${entry.sourceNodeId}:${entry.node.id}`;
    return (
        <div className="mb-2">
            <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium" style={{ color: theme.node.muted }}>{t("canvas.references.title")}</span>
                {annotation && imageOrderableIds.length >= 2 ? (
                    <button
                        type="button"
                        className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                        title={t("canvas.references.swapFirstLastHint", { defaultValue: "交换前两张图片参考的顺序（首帧 ↔ 尾帧）" })}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            const next = swapFirstLastFrame(annotation.order, imageOrderableIds);
                            if (next) annotation.onOrderChange(next);
                        }}
                    >
                        <ArrowLeftRight className="size-3" />
                        {t("canvas.references.swapFirstLast", { defaultValue: "交换首尾帧" })}
                    </button>
                ) : null}
            </div>
            <div className="thin-scrollbar flex min-h-12 gap-2 overflow-x-auto pb-1">
                {orderedReferences.map((entry, index) => {
                    const sortedIndex = isOrderable(entry) ? sortedOrderable.indexOf(entry) : -1;
                    const key = entryKey(entry);
                    const usage = usages[index];
                    return (
                        <ReferenceItem
                            key={key}
                            node={entry.node}
                            indexLabel={indexLabels[index]}
                            unusedReason={usage.used ? undefined : usage.reason}
                            order={
                                sortedIndex >= 0 && annotation
                                    ? {
                                          canMoveEarlier: sortedIndex > 0,
                                          canMoveLater: sortedIndex < sortedOrderable.length - 1,
                                          onMove: (direction) => moveOrderable(sortedIndex, direction),
                                      }
                                    : undefined
                            }
                            roleAnnotation={
                                sortedIndex >= 0 && annotation && isImageReferenceNode(entry.node)
                                    ? {
                                          role: annotation.roles[entry.node.id],
                                          onRoleChange: (role) => {
                                              const next = { ...annotation.roles };
                                              if (role) next[entry.node.id] = role;
                                              else delete next[entry.node.id];
                                              annotation.onRolesChange(next);
                                          },
                                          swapTargets: sortedOrderable
                                              .filter((other) => other.node.id !== entry.node.id && isImageReferenceNode(other.node))
                                              .map((other) => ({ id: other.node.id, title: other.node.title || other.node.id })),
                                          onSwapRole: (otherId) => annotation.onRolesChange(swapReferenceRoles(annotation.roles, entry.node.id, otherId)),
                                      }
                                    : undefined
                            }
                            dragging={dragKey === key}
                            dropSide={dropTarget?.key === key && dragKey !== key ? (dropTarget.after ? "after" : "before") : null}
                            onDragStart={
                                sortedIndex >= 0
                                    ? () => {
                                          setDragKey(key);
                                          setDropTarget(null);
                                      }
                                    : undefined
                            }
                            onDragEnd={() => {
                                setDragKey(null);
                                setDropTarget(null);
                            }}
                            onDragOver={
                                sortedIndex >= 0
                                    ? (after) => {
                                          if (dragKey && dragKey !== key) setDropTarget({ key, after });
                                      }
                                    : undefined
                            }
                            onDrop={
                                sortedIndex >= 0
                                    ? () => {
                                          const dragged = orderedReferences.find((item) => entryKey(item) === dragKey);
                                          if (dragged) dropOrderable(dragged, entry, dropTarget?.key === key ? dropTarget.after : false);
                                          setDragKey(null);
                                          setDropTarget(null);
                                      }
                                    : undefined
                            }
                            onLocate={onFocusNode ? () => onFocusNode(entry.node.id) : undefined}
                            onRemove={() => onDisconnect?.(entry.sourceNodeId, nodeId)}
                        />
                    );
                })}
                {onAddReference ? (
                    <Popover
                        placement="topLeft"
                        trigger="click"
                        open={addMenuOpen}
                        onOpenChange={setAddMenuOpen}
                        content={
                            <div className="flex w-44 flex-col gap-0.5" style={{ color: theme.node.text }}>
                                <button type="button" className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => { setAddMenuOpen(false); onStartSelection?.(nodeId); }}>
                                    <Plus className="size-3.5" />
                                    {t("canvas.references.select")}
                                </button>
                                <button type="button" className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => { setAddMenuOpen(false); setSourcePickerOpen(true); }}>
                                    <History className="size-3.5" />
                                    {t("canvas.references.addFromSource", { defaultValue: "从历史/主体库/素材添加" })}
                                </button>
                            </div>
                        }
                    >
                        <button type="button" className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} title={t("canvas.references.select")} onMouseDown={(event) => event.stopPropagation()}>
                            <Plus className="size-4" />
                        </button>
                    </Popover>
                ) : (
                    <button type="button" className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} title={t("canvas.references.select")} onClick={() => onStartSelection?.(nodeId)}>
                        <Plus className="size-4" />
                    </button>
                )}
            </div>
            {onAddReference ? <CanvasReferenceSourcePicker open={sourcePickerOpen} onClose={() => setSourcePickerOpen(false)} onPick={onAddReference} /> : null}
        </div>
    );
}

type ReferenceItemOrder = {
    canMoveEarlier: boolean;
    canMoveLater: boolean;
    onMove: (direction: -1 | 1) => void;
};

type ReferenceItemRole = {
    role?: ReferenceRole;
    onRoleChange: (role: ReferenceRole | undefined) => void;
    swapTargets?: Array<{ id: string; title: string }>;
    onSwapRole?: (otherId: string) => void;
};

function ReferenceItem({ node, indexLabel, unusedReason, order, roleAnnotation, dragging, dropSide, onDragStart, onDragEnd, onDragOver, onDrop, onLocate, onRemove }: { node: CanvasNodeData; indexLabel?: number; unusedReason?: ReferenceUnusedReason; order?: ReferenceItemOrder; roleAnnotation?: ReferenceItemRole; dragging?: boolean; dropSide?: "before" | "after" | null; onDragStart?: () => void; onDragEnd?: () => void; onDragOver?: (after: boolean) => void; onDrop?: () => void; onLocate?: () => void; onRemove: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [roleMenuOpen, setRoleMenuOpen] = useState(false);
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const content = node.metadata?.content || resource?.url;
    const thumbnail = previewUrlFor(node.metadata?.storageKey) || content;
    const Icon = resource?.kind === "image" || node.type === CanvasNodeType.Image ? ImageIcon : resource?.kind === "video" || node.type === CanvasNodeType.Video ? Video : resource?.kind === "audio" || node.type === CanvasNodeType.Audio ? Music2 : resource?.kind === "text" || node.type === CanvasNodeType.Text ? FileText : Puzzle;
    const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
    const title = [unusedReason ? t(UNUSED_REASON_KEYS[unusedReason]) : undefined, order ? t("canvas.references.dragHint") : undefined, onLocate ? t("canvas.references.locate") : undefined].filter(Boolean).join(" · ") || undefined;
    return (
        <Popover placement="topLeft" mouseEnterDelay={0.15} open={roleMenuOpen ? false : undefined} content={<ReferencePreview node={node} content={content} />}>
            <div
                className={`group relative grid size-12 shrink-0 place-items-center rounded-xl border ${order ? "cursor-grab active:cursor-grabbing" : ""}`}
                style={{ background: theme.toolbar.activeBg, borderColor: theme.toolbar.border, opacity: dragging ? 0.4 : 1, boxShadow: dropSide ? `inset ${dropSide === "before" ? "" : "-"}3px 0 0 ${theme.selection.stroke}` : undefined }}
                title={title}
                draggable={Boolean(order)}
                onDragStart={
                    onDragStart
                        ? (event) => {
                              event.stopPropagation();
                              event.dataTransfer.effectAllowed = "move";
                              event.dataTransfer.setData("text/plain", node.id);
                              onDragStart();
                          }
                        : undefined
                }
                onDragEnd={onDragEnd}
                onDragOver={
                    onDragOver
                        ? (event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              const rect = event.currentTarget.getBoundingClientRect();
                              onDragOver(event.clientX - rect.left > rect.width / 2);
                          }
                        : undefined
                }
                onDrop={
                    onDrop
                        ? (event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              onDrop();
                          }
                        : undefined
                }
                onDoubleClick={
                    onLocate
                        ? (event) => {
                              if ((event.target as HTMLElement).closest("button")) return;
                              event.stopPropagation();
                              onLocate();
                          }
                        : undefined
                }
            >
                <span className={`grid size-full place-items-center overflow-hidden rounded-[inherit] ${unusedReason ? "opacity-40 grayscale" : ""}`}>
                    {(resource?.kind === "image" || node.type === CanvasNodeType.Image) && thumbnail ? <img src={thumbnail} alt="" draggable={false} className="size-full object-cover" /> : (resource?.kind === "video" || node.type === CanvasNodeType.Video) && content ? <video src={content} draggable={false} className="size-full object-cover" muted /> : <Icon className="size-4 opacity-65" />}
                </span>
                {indexLabel ? (
                    <span className="absolute left-0.5 top-0.5 z-10 grid min-w-4 place-items-center rounded-full border px-0.5 text-[10px] font-medium leading-4 shadow-sm" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>
                        {indexLabel}
                    </span>
                ) : null}
                <button type="button" className="absolute right-0 top-0 z-10 grid size-5 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} aria-label={t("canvas.references.disconnect")} title={t("canvas.references.disconnect")} onMouseDown={stop} onClick={(event) => { stop(event); onRemove(); }}><X className="size-3" /></button>
                {order ? (
                    <span className="absolute left-0.5 top-1/2 z-10 flex -translate-y-1/2 flex-col gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <button type="button" disabled={!order.canMoveEarlier} className="grid size-4 place-items-center rounded-full border shadow-sm transition enabled:hover:opacity-70 disabled:opacity-30" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} aria-label={t("canvas.references.role.moveEarlier")} title={t("canvas.references.role.moveEarlier")} onMouseDown={stop} onClick={(event) => { stop(event); order.onMove(-1); }}><ChevronLeft className="size-3" /></button>
                        <button type="button" disabled={!order.canMoveLater} className="grid size-4 place-items-center rounded-full border shadow-sm transition enabled:hover:opacity-70 disabled:opacity-30" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} aria-label={t("canvas.references.role.moveLater")} title={t("canvas.references.role.moveLater")} onMouseDown={stop} onClick={(event) => { stop(event); order.onMove(1); }}><ChevronRight className="size-3" /></button>
                    </span>
                ) : null}
                {roleAnnotation ? (
                    <Popover
                        placement="bottomLeft"
                        trigger="click"
                        open={roleMenuOpen}
                        onOpenChange={setRoleMenuOpen}
                        content={
                            <div className="flex w-32 flex-col gap-0.5" style={{ color: theme.node.text }}>
                                {REFERENCE_ROLES.map((role) => (
                                    <button key={role} type="button" className="flex items-center justify-between rounded-md px-2 py-1 text-left text-xs transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => { roleAnnotation.onRoleChange(role); setRoleMenuOpen(false); }}>
                                        <span>{t(`canvas.references.role.${role}`)}</span>
                                        {roleAnnotation.role === role ? <Check className="size-3.5 shrink-0" /> : null}
                                    </button>
                                ))}
                                {roleAnnotation.role ? (
                                    <button type="button" className="rounded-md px-2 py-1 text-left text-xs transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.muted }} onClick={() => { roleAnnotation.onRoleChange(undefined); setRoleMenuOpen(false); }}>
                                        {t("canvas.references.role.clear")}
                                    </button>
                                ) : null}
                                {roleAnnotation.swapTargets?.length && roleAnnotation.onSwapRole ? (
                                    <>
                                        <div className="my-1 border-t" style={{ borderColor: theme.toolbar.border }} />
                                        <div className="px-2 py-0.5 text-[10px]" style={{ color: theme.node.muted }}>{t("canvas.references.role.swapWith", { defaultValue: "与以下参考交换角色" })}</div>
                                        {roleAnnotation.swapTargets.map((target) => (
                                            <button key={target.id} type="button" className="flex items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => { roleAnnotation.onSwapRole?.(target.id); setRoleMenuOpen(false); }}>
                                                <ArrowLeftRight className="size-3 shrink-0" />
                                                <span className="min-w-0 truncate">{target.title}</span>
                                            </button>
                                        ))}
                                    </>
                                ) : null}
                            </div>
                        }
                    >
                        {roleAnnotation.role ? (
                            <button type="button" className="absolute bottom-0 left-0 z-10 max-w-full truncate px-1 text-[9px] font-medium leading-4 shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text, borderTopRightRadius: 6 }} aria-label={t("canvas.references.role.set")} title={t(`canvas.references.role.${roleAnnotation.role}`)} onMouseDown={stop} onClick={stop}>
                                {t(`canvas.references.role.${roleAnnotation.role}`)}
                            </button>
                        ) : (
                            <button type="button" className="absolute bottom-0.5 left-0.5 z-10 grid size-4 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.muted }} aria-label={t("canvas.references.role.set")} title={t("canvas.references.role.set")} onMouseDown={stop} onClick={stop}>
                                <Tag className="size-2.5" />
                            </button>
                        )}
                    </Popover>
                ) : null}
            </div>
        </Popover>
    );
}

function isImageReferenceNode(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Image || getNodeDefinition(node.type)?.resource?.(node)?.kind === "image";
}

function isReferenceDisplayNode(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio || node.type === CanvasNodeType.Text) return true;
    return Boolean(getNodeDefinition(node.type)?.resource?.(node)?.kind);
}

/** 条目类型口径与生成侧 resourceKind 一致：内置节点按类型，插件节点按 definition.resource。 */
function referenceKind(node: CanvasNodeData): ReferenceUsageKind | null {
    if (node.type === CanvasNodeType.Image) return "image";
    if (node.type === CanvasNodeType.Video) return "video";
    if (node.type === CanvasNodeType.Audio) return "audio";
    if (node.type === CanvasNodeType.Text) return "text";
    return getNodeDefinition(node.type)?.resource?.(node)?.kind ?? null;
}

/** 是否有可消费内容，口径同生成侧：媒体要有 content/url，文本要有正文。 */
function referenceHasContent(node: CanvasNodeData) {
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if (referenceKind(node) === "text") return Boolean(resource?.text || node.metadata?.content || node.metadata?.prompt);
    return Boolean(node.metadata?.content || resource?.url);
}

function ReferencePreview({ node, content }: { node: CanvasNodeData; content?: string }) {
    const { t } = useTranslation();
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if ((resource?.kind === "image" || node.type === CanvasNodeType.Image) && content) return <img src={content} alt={node.title} className="max-h-52 w-72 rounded-lg object-contain" />;
    if ((resource?.kind === "video" || node.type === CanvasNodeType.Video) && content) return <video src={content} className="max-h-52 w-72 rounded-lg" muted controls />;
    if ((resource?.kind === "audio" || node.type === CanvasNodeType.Audio) && content) return <audio src={content} className="w-72" controls />;
    return <div className="max-h-52 w-72 overflow-auto whitespace-pre-wrap text-sm">{resource?.text || node.metadata?.content || node.metadata?.prompt || node.title || t("canvas.references.empty")}</div>;
}
