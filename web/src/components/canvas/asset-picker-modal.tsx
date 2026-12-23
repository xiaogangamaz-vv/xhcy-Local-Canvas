import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Input, Modal } from "antd";
import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { FilterChip, PanelEmpty, PanelPagination, StatusTag, panelFocusClass } from "@/components/panel-ui";
import { cn } from "@/lib/utils";
import { ASSET_SORT_ORDERS, sortByCreatedAt, type AssetSortOrder } from "@/lib/asset-sort";
import { getImagePreviewRevision, subscribeImagePreviews } from "@/services/image-storage";
import { assetCoverUrl, useAssetStore, type Asset } from "@/stores/use-asset-store";

export type InsertAssetPayload =
    | { kind: "text"; content: string; title: string }
    | { kind: "image"; dataUrl: string; title: string; storageKey?: string }
    | { kind: "video"; url: string; title: string; storageKey?: string; width?: number; height?: number }
    | { kind: "audio"; url: string; title: string; storageKey?: string; bytes?: number; mimeType?: string; durationMs?: number };

export function insertPayloadForAsset(asset: Asset): InsertAssetPayload {
    if (asset.kind === "text") return { kind: "text", content: asset.data.content, title: asset.title };
    if (asset.kind === "video") return { kind: "video", url: asset.data.url, storageKey: asset.data.storageKey, title: asset.title, width: asset.data.width, height: asset.data.height };
    if (asset.kind === "audio") return { kind: "audio", url: asset.data.url, storageKey: asset.data.storageKey, title: asset.title, bytes: asset.data.bytes, mimeType: asset.data.mimeType, durationMs: asset.data.durationMs };
    return { kind: "image", dataUrl: asset.data.dataUrl, storageKey: asset.data.storageKey, title: asset.title };
}

type Props = {
    open: boolean;
    defaultTab?: string;
    onInsert: (payload: InsertAssetPayload) => void;
    onClose: () => void;
};

export function AssetPickerModal({ open, onInsert, onClose }: Props) {
    const { t } = useTranslation();
    return (
        <Modal title={t("canvas.assetPicker.title")} open={open} onCancel={onClose} footer={null} width={880} centered destroyOnHidden styles={{ body: { padding: "4px 24px 24px", minHeight: 480 } }}>
            <MyAssetsTab onInsert={onInsert} />
        </Modal>
    );
}

const PAGE_SIZE = 8;

const kindOptions = ["all", "text", "image", "video", "audio"];

function PickerCard({ title, kind, cover, onClick }: { title: string; kind: string; cover: string; onClick: () => void }) {
    const { t } = useTranslation();
    return (
        <button type="button" className={cn("group relative cursor-pointer overflow-hidden rounded-2xl border border-border bg-card text-left text-card-foreground transition hover:border-foreground/40 hover:shadow-lg", panelFocusClass)} onClick={onClick}>
            {cover ? <img src={cover} alt={title} className="aspect-[4/3] w-full object-cover" /> : <div className="flex aspect-[4/3] items-center justify-center bg-muted/60 p-3 text-center text-xs leading-5 text-muted-foreground">{title}</div>}
            <div className="p-2.5">
                <div className="flex items-center justify-between gap-2">
                    <span className="line-clamp-1 text-xs font-medium">{title}</span>
                    <StatusTag>{t(`assets.kinds.${kind}`)}</StatusTag>
                </div>
            </div>
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/0 text-sm font-medium text-white opacity-0 transition group-hover:bg-black/55 group-hover:opacity-100">{t("canvas.assetPicker.insert")}</div>
        </button>
    );
}

function MyAssetsTab({ onInsert }: { onInsert: (payload: InsertAssetPayload) => void }) {
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const assets = useAssetStore((state) => state.assets);
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState("all");
    const [sortOrder, setSortOrder] = useState<AssetSortOrder>("newest");
    const [page, setPage] = useState(1);

    const filtered = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return sortByCreatedAt(assets, sortOrder)
            .filter((a) => a.kind === "text" || a.kind === "image" || a.kind === "video" || a.kind === "audio")
            .filter((a) => kindFilter === "all" || a.kind === kindFilter)
            .filter((a) => !query || [a.title, ...(a.tags || [])].join(" ").toLowerCase().includes(query));
    }, [assets, keyword, kindFilter, sortOrder]);

    const visible = useMemo(() => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [filtered, page]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
        setPage((v) => Math.min(v, maxPage));
    }, [filtered.length]);

    const handleInsert = (asset: Asset) => onInsert(insertPayloadForAsset(asset));

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
                <Input
                    className="w-56"
                    prefix={<Search className="size-3.5 text-muted-foreground" />}
                    placeholder={t("canvas.assetPicker.search")}
                    value={keyword}
                    allowClear
                    onChange={(e) => {
                        setPage(1);
                        setKeyword(e.target.value);
                    }}
                />
                <div className="flex gap-1.5">
                    {kindOptions.map((option) => (
                        <FilterChip
                            key={option}
                            active={kindFilter === option}
                            onClick={() => {
                                setPage(1);
                                setKindFilter(option);
                            }}
                        >
                            {option === "all" ? t("common.all") : t(`assets.kinds.${option}`)}
                        </FilterChip>
                    ))}
                </div>
                <div className="flex items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">{t("assets.sort.label")}</span>
                    {ASSET_SORT_ORDERS.map((option) => (
                        <FilterChip
                            key={option}
                            active={sortOrder === option}
                            onClick={() => {
                                setPage(1);
                                setSortOrder(option);
                            }}
                        >
                            {t(`assets.sort.${option}`)}
                        </FilterChip>
                    ))}
                </div>
            </div>

            <div className="text-xs text-muted-foreground">{t("canvas.assetPicker.count", { count: filtered.length, defaultValue: "共 {{count}} 个素材" })}</div>
            {visible.length ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {visible.map((asset) => (
                        <PickerCard key={asset.id} title={asset.title} kind={asset.kind} cover={assetCoverUrl(asset)} onClick={() => handleInsert(asset)} />
                    ))}
                </div>
            ) : (
                <PanelEmpty title={t("canvas.assetPicker.empty")} description={keyword || kindFilter !== "all" ? t("canvas.assetPicker.emptyFiltered", { defaultValue: "换个关键词或类型筛选试试" }) : undefined} />
            )}

            <PanelPagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onChange={setPage} />
        </div>
    );
}
