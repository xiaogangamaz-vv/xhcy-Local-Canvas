import { Check, ChevronLeft, ChevronRight, FileText, Image as ImageIcon, Music2, Plus, Puzzle, Tag, Video, X } from "lucide-react";
import { Popover } from "antd";
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { getConfigResourceInputNodes, getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { orderReferenceIds, REFERENCE_ROLES, type ReferenceRole } from "@/lib/canvas/reference-roles";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

/**
 * 参考图角色标注的接线（由父组件按归属配置节点组装后传入）：roles/order 是该配置节点 metadata 的
 * 消毒后值，两个回调把新值写回该节点。与 annotation.ownerId 对不上的条目不显示标注 UI。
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
};

export function CanvasNodeReferenceBar({ nodeId, nodes, connections = [], connectedNodes, onDisconnect, onStartSelection, annotation }: { nodeId: string; nodes: CanvasNodeData[]; connections?: CanvasConnection[]; connectedNodes: CanvasNodeData[]; onDisconnect?: (fromNodeId: string, toNodeId: string) => void; onStartSelection?: (nodeId: string) => void; annotation?: CanvasReferenceAnnotation }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const panelNode = nodes.find((node) => node.id === nodeId);
    const panelIsConfig = panelNode?.type === CanvasNodeType.Config;
    // 展示口径与生成口径一致：分组展开为组内资源；配置节点展开为它实际消费的资源输入
    // （结果节点连的是配置节点时，参考内容应是当初喂给配置的图片/文本，而不是配置节点本身）；
    // 展开后仍不是资源的节点不展示，避免出现无意义的占位图标。
    // 归属口径：条目展开自某个配置节点的输入时归该配置；面板节点本身是配置节点时，其直连条目归它。
    const references: ReferenceEntry[] = connectedNodes
        .flatMap((sourceNode): ReferenceEntry[] => {
            if (sourceNode.type === CanvasNodeType.Group) return getGroupResourceNodes(sourceNode.id, nodes).map((node) => ({ node, sourceNodeId: sourceNode.id, ownerId: panelIsConfig ? nodeId : undefined }));
            if (sourceNode.type === CanvasNodeType.Config)
                return getConfigResourceInputNodes(sourceNode.id, nodes, connections).flatMap((node) =>
                    node.type === CanvasNodeType.Group ? getGroupResourceNodes(node.id, nodes).map((child) => ({ node: child, sourceNodeId: sourceNode.id, ownerId: sourceNode.id })) : [{ node, sourceNodeId: sourceNode.id, ownerId: sourceNode.id }],
                );
            return [{ node: sourceNode, sourceNodeId: sourceNode.id, ownerId: panelIsConfig ? nodeId : undefined }];
        })
        .filter(({ node }) => isReferenceDisplayNode(node));
    // 可标注条目 = 归属与传入 annotation 一致的图片条目；它们在条内按持久化顺序排进各自的位置
    // （非图片条目与无归属条目位置不动），展示顺序即生成时的有效顺序。
    const isAnnotatable = (entry: ReferenceEntry) => Boolean(annotation) && entry.ownerId === annotation?.ownerId && isImageReferenceNode(entry.node);
    const annotatable = references.filter(isAnnotatable);
    const effectiveIds = orderReferenceIds(
        annotatable.map((entry) => entry.node.id),
        annotation?.order ?? [],
    );
    const rank = new Map(effectiveIds.map((id, index) => [id, index]));
    const sortedAnnotatable = [...annotatable].sort((a, b) => (rank.get(a.node.id) ?? 0) - (rank.get(b.node.id) ?? 0));
    let annotatableCursor = 0;
    const orderedReferences = references.map((entry) => (isAnnotatable(entry) ? sortedAnnotatable[annotatableCursor++] : entry));
    const moveAnnotatable = (sortedIndex: number, direction: -1 | 1) => {
        if (!annotation) return;
        const target = sortedIndex + direction;
        if (target < 0 || target >= effectiveIds.length) return;
        const next = [...effectiveIds];
        [next[sortedIndex], next[target]] = [next[target], next[sortedIndex]];
        annotation.onOrderChange(next);
    };
    return (
        <div className="mb-2">
            <div className="mb-1.5 text-[11px] font-medium" style={{ color: theme.node.muted }}>{t("canvas.references.title")}</div>
            <div className="thin-scrollbar flex min-h-12 gap-2 overflow-x-auto pb-1">
                {orderedReferences.map((entry) => {
                    const sortedIndex = isAnnotatable(entry) ? sortedAnnotatable.indexOf(entry) : -1;
                    return (
                        <ReferenceItem
                            key={`${entry.sourceNodeId}:${entry.node.id}`}
                            node={entry.node}
                            onRemove={() => onDisconnect?.(entry.sourceNodeId, nodeId)}
                            annotation={
                                sortedIndex >= 0 && annotation
                                    ? {
                                          role: annotation.roles[entry.node.id],
                                          canMoveEarlier: sortedIndex > 0,
                                          canMoveLater: sortedIndex < sortedAnnotatable.length - 1,
                                          onRoleChange: (role) => {
                                              const next = { ...annotation.roles };
                                              if (role) next[entry.node.id] = role;
                                              else delete next[entry.node.id];
                                              annotation.onRolesChange(next);
                                          },
                                          onMove: (direction) => moveAnnotatable(sortedIndex, direction),
                                      }
                                    : undefined
                            }
                        />
                    );
                })}
                <button type="button" className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} title={t("canvas.references.select")} onClick={() => onStartSelection?.(nodeId)}>
                    <Plus className="size-4" />
                </button>
            </div>
        </div>
    );
}

type ReferenceItemAnnotation = {
    role?: ReferenceRole;
    canMoveEarlier: boolean;
    canMoveLater: boolean;
    onRoleChange: (role: ReferenceRole | undefined) => void;
    onMove: (direction: -1 | 1) => void;
};

function ReferenceItem({ node, onRemove, annotation }: { node: CanvasNodeData; onRemove: () => void; annotation?: ReferenceItemAnnotation }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [roleMenuOpen, setRoleMenuOpen] = useState(false);
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const content = node.metadata?.content || resource?.url;
    const thumbnail = previewUrlFor(node.metadata?.storageKey) || content;
    const Icon = resource?.kind === "image" || node.type === CanvasNodeType.Image ? ImageIcon : resource?.kind === "video" || node.type === CanvasNodeType.Video ? Video : resource?.kind === "audio" || node.type === CanvasNodeType.Audio ? Music2 : resource?.kind === "text" || node.type === CanvasNodeType.Text ? FileText : Puzzle;
    const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
    return (
        <Popover placement="topLeft" mouseEnterDelay={0.15} open={roleMenuOpen ? false : undefined} content={<ReferencePreview node={node} content={content} />}>
            <div className="group relative grid size-12 shrink-0 place-items-center rounded-xl border" style={{ background: theme.toolbar.activeBg, borderColor: theme.toolbar.border }}>
                <span className="grid size-full place-items-center overflow-hidden rounded-[inherit]">
                    {(resource?.kind === "image" || node.type === CanvasNodeType.Image) && thumbnail ? <img src={thumbnail} alt="" className="size-full object-cover" /> : (resource?.kind === "video" || node.type === CanvasNodeType.Video) && content ? <video src={content} className="size-full object-cover" muted /> : <Icon className="size-4 opacity-65" />}
                </span>
                <button type="button" className="absolute right-0 top-0 z-10 grid size-5 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} aria-label={t("canvas.references.disconnect")} title={t("canvas.references.disconnect")} onMouseDown={stop} onClick={(event) => { stop(event); onRemove(); }}><X className="size-3" /></button>
                {annotation ? (
                    <>
                        <span className="absolute left-0.5 top-1/2 z-10 flex -translate-y-1/2 flex-col gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                            <button type="button" disabled={!annotation.canMoveEarlier} className="grid size-4 place-items-center rounded-full border shadow-sm transition enabled:hover:opacity-70 disabled:opacity-30" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} aria-label={t("canvas.references.role.moveEarlier")} title={t("canvas.references.role.moveEarlier")} onMouseDown={stop} onClick={(event) => { stop(event); annotation.onMove(-1); }}><ChevronLeft className="size-3" /></button>
                            <button type="button" disabled={!annotation.canMoveLater} className="grid size-4 place-items-center rounded-full border shadow-sm transition enabled:hover:opacity-70 disabled:opacity-30" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} aria-label={t("canvas.references.role.moveLater")} title={t("canvas.references.role.moveLater")} onMouseDown={stop} onClick={(event) => { stop(event); annotation.onMove(1); }}><ChevronRight className="size-3" /></button>
                        </span>
                        <Popover
                            placement="bottomLeft"
                            trigger="click"
                            open={roleMenuOpen}
                            onOpenChange={setRoleMenuOpen}
                            content={
                                <div className="flex w-32 flex-col gap-0.5" style={{ color: theme.node.text }}>
                                    {REFERENCE_ROLES.map((role) => (
                                        <button key={role} type="button" className="flex items-center justify-between rounded-md px-2 py-1 text-left text-xs transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => { annotation.onRoleChange(role); setRoleMenuOpen(false); }}>
                                            <span>{t(`canvas.references.role.${role}`)}</span>
                                            {annotation.role === role ? <Check className="size-3.5 shrink-0" /> : null}
                                        </button>
                                    ))}
                                    {annotation.role ? (
                                        <button type="button" className="rounded-md px-2 py-1 text-left text-xs transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.muted }} onClick={() => { annotation.onRoleChange(undefined); setRoleMenuOpen(false); }}>
                                            {t("canvas.references.role.clear")}
                                        </button>
                                    ) : null}
                                </div>
                            }
                        >
                            {annotation.role ? (
                                <button type="button" className="absolute bottom-0 left-0 z-10 max-w-full truncate px-1 text-[9px] font-medium leading-4 shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text, borderTopRightRadius: 6 }} aria-label={t("canvas.references.role.set")} title={t(`canvas.references.role.${annotation.role}`)} onMouseDown={stop} onClick={stop}>
                                    {t(`canvas.references.role.${annotation.role}`)}
                                </button>
                            ) : (
                                <button type="button" className="absolute bottom-0.5 left-0.5 z-10 grid size-4 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.muted }} aria-label={t("canvas.references.role.set")} title={t("canvas.references.role.set")} onMouseDown={stop} onClick={stop}>
                                    <Tag className="size-2.5" />
                                </button>
                            )}
                        </Popover>
                    </>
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

function ReferencePreview({ node, content }: { node: CanvasNodeData; content?: string }) {
    const { t } = useTranslation();
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if ((resource?.kind === "image" || node.type === CanvasNodeType.Image) && content) return <img src={content} alt={node.title} className="max-h-52 w-72 rounded-lg object-contain" />;
    if ((resource?.kind === "video" || node.type === CanvasNodeType.Video) && content) return <video src={content} className="max-h-52 w-72 rounded-lg" muted controls />;
    if ((resource?.kind === "audio" || node.type === CanvasNodeType.Audio) && content) return <audio src={content} className="w-72" controls />;
    return <div className="max-h-52 w-72 overflow-auto whitespace-pre-wrap text-sm">{resource?.text || node.metadata?.content || node.metadata?.prompt || node.title || t("canvas.references.empty")}</div>;
}
