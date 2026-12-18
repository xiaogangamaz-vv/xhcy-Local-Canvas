import { useEffect, useState } from "react";
import { App, Empty, Modal, Segmented } from "antd";
import { useTranslation } from "react-i18next";

import { readWorkbenchHistoryEntries, type UnifiedGenerationHistoryEntry } from "@/lib/canvas/generation-history";
import { historyEntryToReference, subjectToReference, type ReferenceAddPayload } from "@/lib/canvas/reference-sources";
import { loadSubjectLibrary, type Subject } from "@/lib/canvas/subject-library";
import { assetCoverUrl, useAssetStore } from "@/stores/use-asset-store";
import { insertPayloadForAsset } from "./asset-picker-modal";

type SourceTab = "history" | "subjects" | "assets";

/**
 * 参考图来源选择器（收尾批泳道 A）：历史结果 / 主体库锁定图 / 我的素材直加为参考。
 * 只产出载荷，落节点+连线由宿主接线；无可加媒体的历史条目不展示（不摆点了没反应的项），
 * 主体库存储损坏显形原文并拒绝（只读保护，与主体库面板同口径）。
 */
export function CanvasReferenceSourcePicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (payload: ReferenceAddPayload) => void }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const [tab, setTab] = useState<SourceTab>("history");
    const [history, setHistory] = useState<UnifiedGenerationHistoryEntry[]>([]);
    const [subjects, setSubjects] = useState<Subject[]>([]);
    const [loading, setLoading] = useState(false);
    const assets = useAssetStore((state) => state.assets);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setLoading(true);
        void (async () => {
            try {
                const [entries, library] = await Promise.all([readWorkbenchHistoryEntries(), loadSubjectLibrary()]);
                if (cancelled) return;
                setHistory(entries);
                if (library.corrupt) message.error(t("canvas.references.subjectLibraryCorrupt", { defaultValue: "主体库存储已损坏，无法读取（未覆盖原文）" }));
                setSubjects(library.subjects);
            } catch (error) {
                if (!cancelled) message.error(error instanceof Error ? error.message : String(error));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [open, message, t]);

    const pick = (payload: ReferenceAddPayload | null) => {
        if (!payload) {
            message.warning(t("canvas.references.sourceUnavailable", { defaultValue: "该条目没有可添加的媒体" }));
            return;
        }
        onPick(payload);
        onClose();
    };

    const cardClass = "group relative cursor-pointer overflow-hidden rounded-lg border text-left transition hover:shadow-md";
    const historyItems = history.map((entry) => ({ entry, payload: historyEntryToReference(entry) })).filter((item) => item.payload);
    const subjectItems = subjects.map((subject) => ({ subject, payload: subjectToReference(subject) })).filter((item) => item.payload);

    return (
        <Modal title={t("canvas.references.addFromSource", { defaultValue: "从历史/主体库/素材添加" })} open={open} onCancel={onClose} footer={null} width={760} destroyOnHidden>
            <div className="space-y-3" data-canvas-no-zoom onWheel={(event) => event.stopPropagation()}>
                <Segmented
                    value={tab}
                    onChange={(value) => setTab(value as SourceTab)}
                    options={[
                        { label: t("canvas.references.sourceHistory", { defaultValue: "历史结果" }), value: "history" },
                        { label: t("canvas.references.sourceSubjects", { defaultValue: "主体库" }), value: "subjects" },
                        { label: t("canvas.references.sourceAssets", { defaultValue: "我的素材" }), value: "assets" },
                    ]}
                />
                {loading ? <div className="py-10 text-center text-sm opacity-60">{t("common.loading", { defaultValue: "加载中…" })}</div> : null}
                {!loading && tab === "history" ? (
                    historyItems.length ? (
                        <div className="grid max-h-[420px] grid-cols-4 gap-3 overflow-y-auto thin-scrollbar">
                            {historyItems.map(({ entry, payload }) => (
                                <button key={entry.id} type="button" className={cardClass} onClick={() => pick(payload)}>
                                    {payload!.kind === "image" && payload!.content ? <img src={payload!.content} alt={entry.title} className="aspect-[4/3] w-full object-cover" /> : <span className="flex aspect-[4/3] items-center justify-center p-3 text-center text-xs opacity-60">{entry.title}</span>}
                                    <span className="block truncate p-2 text-xs">{entry.title}</span>
                                </button>
                            ))}
                        </div>
                    ) : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("canvas.references.historyEmpty", { defaultValue: "暂无可添加的历史结果（需有预览媒体的成功记录）" })} className="py-10" />
                    )
                ) : null}
                {!loading && tab === "subjects" ? (
                    subjectItems.length ? (
                        <div className="grid max-h-[420px] grid-cols-4 gap-3 overflow-y-auto thin-scrollbar">
                            {subjectItems.map(({ subject, payload }) => (
                                <button key={subject.id} type="button" className={cardClass} onClick={() => pick(payload)}>
                                    {payload!.content ? <img src={payload!.content} alt={subject.name} className="aspect-[4/3] w-full object-cover" /> : <span className="flex aspect-[4/3] items-center justify-center p-3 text-center text-xs opacity-60">{subject.name}</span>}
                                    <span className="block truncate p-2 text-xs">{subject.name}</span>
                                </button>
                            ))}
                        </div>
                    ) : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("canvas.references.subjectsEmpty", { defaultValue: "主体库暂无带锁定图的主体" })} className="py-10" />
                    )
                ) : null}
                {!loading && tab === "assets" ? (
                    assets.length ? (
                        <div className="grid max-h-[420px] grid-cols-4 gap-3 overflow-y-auto thin-scrollbar">
                            {assets.map((asset) => {
                                const payload = insertPayloadForAsset(asset);
                                const cover = assetCoverUrl(asset);
                                return (
                                    <button
                                        key={asset.id}
                                        type="button"
                                        className={cardClass}
                                        onClick={() =>
                                            pick(
                                                payload.kind === "text"
                                                    ? { kind: "text", title: payload.title, content: payload.content }
                                                    : payload.kind === "image"
                                                      ? { kind: "image", title: payload.title, content: payload.dataUrl, storageKey: payload.storageKey }
                                                      : { kind: payload.kind, title: payload.title, content: payload.url, storageKey: payload.storageKey },
                                            )
                                        }
                                    >
                                        {cover ? <img src={cover} alt={asset.title} className="aspect-[4/3] w-full object-cover" /> : <span className="flex aspect-[4/3] items-center justify-center p-3 text-center text-xs opacity-60">{asset.title}</span>}
                                        <span className="block truncate p-2 text-xs">{asset.title}</span>
                                    </button>
                                );
                            })}
                        </div>
                    ) : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("canvas.assetPicker.empty")} className="py-10" />
                    )
                ) : null}
            </div>
        </Modal>
    );
}
