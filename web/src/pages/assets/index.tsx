import { Copy, Download, Folder, Music2, PencilLine, Search, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { App, Button, Card, Drawer, Empty, Form, Image, Input, Modal, Pagination, Select, Space, Tag, Tooltip, Typography } from "antd";
import { saveAs } from "file-saver";
import { useTranslation } from "react-i18next";

import { useCopyText } from "@/hooks/use-copy-text";
import { formatBytes, readFileAsDataUrl } from "@/lib/image-utils";
import { getMediaBlob, uploadMediaFile } from "@/services/file-storage";
import { getImageBlob, getImagePreviewRevision, subscribeImagePreviews, uploadImage } from "@/services/image-storage";
import { cn } from "@/lib/utils";
import { ASSET_SORT_ORDERS, sortByCreatedAt, type AssetSortOrder } from "@/lib/asset-sort";
import { assetInFolder, formatDurationMs, listAssetFolders, normalizeAssetFolder, resolveAssetRename } from "@/lib/asset-folders";
import { useCanvasPreferencesStore } from "@/stores/use-canvas-preferences-store";
import { assetCoverUrl, findDuplicateAsset, useAssetStore, type Asset, type AssetKind, type AudioAsset, type ImageAsset, type NewAsset } from "@/stores/use-asset-store";
import { exportAssets, readAssetPackage } from "./asset-transfer";

type AssetFormValues = {
    kind: AssetKind;
    title: string;
    coverUrl: string;
    tags: string[];
    folder?: string;
    source?: string;
    note?: string;
    content?: string;
};

type ImageDraft = ImageAsset["data"] | null;
type AudioDraft = AudioAsset["data"] | null;

const kindOptions = ["all", "text", "image", "video", "audio"] as const;

export default function AssetsPage() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const copyText = useCopyText();
    const [form] = Form.useForm<AssetFormValues>();
    const coverInputRef = useRef<HTMLInputElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const audioInputRef = useRef<HTMLInputElement>(null);
    const assetInputRef = useRef<HTMLInputElement>(null);
    const assets = useAssetStore((state) => state.assets);
    const addAsset = useAssetStore((state) => state.addAsset);
    const updateAsset = useAssetStore((state) => state.updateAsset);
    const removeAsset = useAssetStore((state) => state.removeAsset);
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState<AssetKind | "all">("all");
    const [sortOrder, setSortOrder] = useState<AssetSortOrder>("newest");
    const [folderFilter, setFolderFilter] = useState<string>("all");
    const [dropFolder, setDropFolder] = useState<string | null>(null);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
    const [isAssetOpen, setIsAssetOpen] = useState(false);
    const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
    const [deletingAsset, setDeletingAsset] = useState<Asset | null>(null);
    const [formKind, setFormKind] = useState<AssetKind>("text");
    const [imageDraft, setImageDraft] = useState<ImageDraft>(null);
    const [audioDraft, setAudioDraft] = useState<AudioDraft>(null);
    const coverUrl = Form.useWatch("coverUrl", form) || "";
    const title = Form.useWatch("title", form) || "";
    const tags = Form.useWatch("tags", form) || [];
    const content = Form.useWatch("content", form) || "";
    const validAssets = useMemo(() => assets.filter((asset) => asset.kind === "text" || asset.kind === "image" || asset.kind === "video" || asset.kind === "audio"), [assets]);

    const folders = useMemo(() => listAssetFolders(validAssets), [validAssets]);
    const uncategorizedCount = useMemo(() => validAssets.filter((asset) => assetInFolder(asset, undefined)).length, [validAssets]);

    const filteredAssets = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return sortByCreatedAt(validAssets, sortOrder).filter((asset) => {
            if (kindFilter !== "all" && asset.kind !== kindFilter) return false;
            if (folderFilter !== "all" && !assetInFolder(asset, folderFilter || undefined)) return false;
            if (!query) return true;
            return assetSearchText(asset).includes(query);
        });
    }, [validAssets, keyword, kindFilter, sortOrder, folderFilter]);

    const visibleAssets = useMemo(() => {
        const start = (page - 1) * pageSize;
        return filteredAssets.slice(start, start + pageSize);
    }, [filteredAssets, page, pageSize]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filteredAssets.length / pageSize));
        setPage((value) => Math.min(value, maxPage));
    }, [filteredAssets.length, pageSize]);

    const openCreate = () => {
        setEditingAsset(null);
        setImageDraft(null);
        setAudioDraft(null);
        setFormKind("text");
        form.setFieldsValue({ kind: "text", title: "", coverUrl: "", tags: [], folder: folderFilter !== "all" ? folderFilter : "", source: t("assets.manual"), note: "", content: "" });
        setIsAssetOpen(true);
    };

    const openEdit = (asset: Asset) => {
        setEditingAsset(asset);
        setFormKind(asset.kind);
        setImageDraft(asset.kind === "image" ? asset.data : null);
        setAudioDraft(asset.kind === "audio" ? asset.data : null);
        form.setFieldsValue({
            kind: asset.kind,
            title: asset.title,
            coverUrl: asset.coverUrl,
            tags: asset.tags || [],
            folder: asset.folder || "",
            source: asset.source,
            note: asset.note,
            content: asset.kind === "text" ? asset.data.content : "",
        });
        setIsAssetOpen(true);
    };

    const saveAsset = async () => {
        const values = await form.validateFields();
        const base = {
            title: values.title.trim(),
            coverUrl: values.coverUrl?.trim() || (values.kind === "image" && imageDraft ? imageDraft.dataUrl : ""),
            tags: values.tags || [],
            folder: normalizeAssetFolder(values.folder),
            source: values.source?.trim(),
            note: values.note?.trim(),
            metadata: editingAsset?.metadata || { source: "manual" },
        };

        let asset: NewAsset;
        if (values.kind === "text") {
            asset = { ...base, kind: "text" as const, data: { content: (values.content || "").trim() } };
        } else if (values.kind === "audio") {
            if (!audioDraft) {
                message.error(t("assets.selectAudio"));
                return;
            }
            asset = { ...base, kind: "audio" as const, data: audioDraft };
        } else {
            if (!imageDraft) {
                message.error(t("assets.selectImage"));
                return;
            }
            asset = { ...base, kind: "image" as const, data: imageDraft };
        }

        if (editingAsset) {
            updateAsset(editingAsset.id, asset);
            message.success(t("assets.updated"));
        } else if (findDuplicateAsset(assets, asset)) {
            message.info(t("common.alreadyInAssets"));
        } else {
            addAsset(asset);
            message.success(t("assets.saved"));
        }
        setIsAssetOpen(false);
    };

    const readAudioFile = async (file?: File) => {
        if (!file || !file.type.startsWith("audio/")) return;
        const media = await uploadMediaFile(file, "audio");
        setAudioDraft({ url: media.url, storageKey: media.storageKey, bytes: media.bytes, mimeType: media.mimeType, durationMs: media.durationMs });
        if (!form.getFieldValue("title")) form.setFieldValue("title", file.name);
    };

    const readCoverFile = async (file?: File) => {
        if (!file) return;
        const dataUrl = await readFileAsDataUrl(file);
        form.setFieldValue("coverUrl", dataUrl);
    };

    const readImageFile = async (file?: File) => {
        if (!file || !file.type.startsWith("image/")) return;
        const image = await uploadImage(file);
        const draft = { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType };
        setImageDraft(draft);
        if (!form.getFieldValue("coverUrl")) form.setFieldValue("coverUrl", draft.dataUrl);
        if (!form.getFieldValue("title")) form.setFieldValue("title", file.name);
    };

    const copyAssetText = async (asset: Asset) => {
        if (asset.kind !== "text") return;
        copyText(asset.data.content, t("assets.textCopied"));
    };

    const downloadImage = async (asset: Asset) => {
        if (asset.kind === "text") return;
        try {
            const blob = await readAssetMediaBlob(asset);
            if (!blob) {
                message.error(t("assets.downloadFailed"));
                return;
            }
            const ext = asset.data.mimeType?.split("/")[1]?.split("+")[0] || (asset.kind === "video" ? "mp4" : asset.kind === "audio" ? "mp3" : "png");
            saveAs(blob, `${asset.title || "asset"}.${ext}`);
        } catch {
            message.error(t("assets.downloadFailed"));
        }
    };

    const exportAllAssets = async () => {
        if (!validAssets.length) {
            message.warning(t("assets.noneToExport"));
            return;
        }
        await exportAssets(validAssets, t("assets.packageName"));
    };

    const importAssetZip = async (file?: File) => {
        if (!file) return;
        try {
            const importedAssets = await readAssetPackage(file);
            importedAssets.forEach((asset) => {
                const payload = { ...asset } as Record<string, unknown>;
                delete payload.id;
                delete payload.createdAt;
                delete payload.updatedAt;
                addAsset(payload as Parameters<typeof addAsset>[0]);
            });
            message.success(t("assets.imported", { count: importedAssets.length }));
        } catch {
            message.error(t("assets.importFailed"));
        } finally {
            if (assetInputRef.current) assetInputRef.current.value = "";
        }
    };

    const moveAssetToFolder = (assetId: string, folder: string) => {
        const asset = assets.find((item) => item.id === assetId);
        if (!asset) return;
        const nextFolder = normalizeAssetFolder(folder);
        if (normalizeAssetFolder(asset.folder) === nextFolder) return;
        updateAsset(assetId, { folder: nextFolder });
        message.success(nextFolder ? t("assets.folderMoved", { folder: nextFolder }) : t("assets.folderMovedOut"));
    };

    const renameAsset = (asset: Asset, draft: string) => {
        const next = resolveAssetRename(asset.title, draft);
        if (next === null) {
            message.warning(t("assets.renameEmpty"));
            return;
        }
        if (next === asset.title) return;
        updateAsset(asset.id, { title: next });
        message.success(t("assets.renamed", { name: next }));
    };

    const confirmDelete = () => {
        if (!deletingAsset) return;
        removeAsset(deletingAsset.id);
        message.success(t("assets.deleted"));
        setDeletingAsset(null);
    };

    return (
        <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
            <main className="min-h-0 flex-1 thin-scrollbar overflow-y-auto px-6 py-8">
                <div className="pb-8">
                    <div className="mx-auto max-w-5xl text-center">
                        <h1 className="text-4xl font-semibold tracking-tight text-foreground">{t("assets.title")}</h1>
                        <p className="mt-3 text-sm text-muted-foreground">{t("assets.description")}</p>
                    </div>

                    <div className="mx-auto mt-8 w-full max-w-2xl">
                        <Input.Search
                            className="w-full"
                            size="large"
                            allowClear
                            prefix={<Search className="size-4 text-muted-foreground" />}
                            value={keyword}
                            placeholder={t("assets.search")}
                            onChange={(event) => {
                                setPage(1);
                                setKeyword(event.target.value);
                            }}
                            onSearch={(value) => {
                                setPage(1);
                                setKeyword(value);
                            }}
                        />
                    </div>

                    <div className="mx-auto mt-6 grid max-w-6xl gap-3 text-left">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                            <div className="grid gap-2 sm:grid-cols-[56px_minmax(0,1fr)] sm:items-center">
                                <div className="text-xs font-medium text-muted-foreground">{t("assets.type")}</div>
                                <div className="flex flex-wrap gap-2">
                                    {kindOptions.map((option) => (
                                        <Tag.CheckableTag
                                            key={option}
                                            checked={kindFilter === option}
                                            className={cn("prompt-filter-tag", kindFilter === option && "is-active")}
                                            onChange={() => {
                                                setPage(1);
                                                setKindFilter(option);
                                            }}
                                        >
                                            {option === "all" ? t("common.all") : t(`assets.kinds.${option}`)}
                                        </Tag.CheckableTag>
                                    ))}
                                </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-4">
                                <div className="flex items-center gap-2">
                                    <span className="text-xs font-medium text-muted-foreground">{t("assets.sort.label")}</span>
                                    {ASSET_SORT_ORDERS.map((option) => (
                                        <Tag.CheckableTag
                                            key={option}
                                            checked={sortOrder === option}
                                            className={cn("prompt-filter-tag", sortOrder === option && "is-active")}
                                            onChange={() => {
                                                setPage(1);
                                                setSortOrder(option);
                                            }}
                                        >
                                            {t(`assets.sort.${option}`)}
                                        </Tag.CheckableTag>
                                    ))}
                                </div>
                                <button
                                    type="button"
                                    className="cursor-pointer rounded-full border border-border px-3.5 py-1.5 text-sm font-medium text-foreground/80 transition hover:border-foreground/40 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    onClick={() => void exportAllAssets()}
                                >
                                    {t("assets.export")}
                                </button>
                                <button
                                    type="button"
                                    className="cursor-pointer rounded-full border border-border px-3.5 py-1.5 text-sm font-medium text-foreground/80 transition hover:border-foreground/40 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    onClick={() => assetInputRef.current?.click()}
                                >
                                    {t("assets.import")}
                                </button>
                                <button
                                    type="button"
                                    className="cursor-pointer rounded-full border border-border px-3.5 py-1.5 text-sm font-medium text-foreground/80 transition hover:border-foreground/40 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    onClick={openCreate}
                                >
                                    {t("assets.add")}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>


                    <div className="mx-auto mt-4 grid max-w-6xl gap-2 text-left">
                        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("assets.folder")}>
                            <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
                                <Folder className="size-3.5" />
                                {t("assets.folder")}
                            </span>
                            {[{ path: "all", label: t("assets.folderAll"), count: validAssets.length, depth: 0 }, { path: "", label: t("assets.folderUncategorized"), count: uncategorizedCount, depth: 0 }, ...folders.map((folder) => ({ path: folder.path, label: folder.name, count: folder.count, depth: folder.depth }))].map((chip) => (
                                <Tooltip key={chip.path || "uncategorized"} title={chip.path && chip.path !== "all" ? t("assets.folderBadge", { name: chip.path, count: chip.count }) : undefined}>
                                <button
                                    type="button"
                                    data-asset-folder={chip.path}
                                    className={cn(
                                        "flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition",
                                        folderFilter === chip.path ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:border-foreground/40 hover:text-foreground",
                                        dropFolder === chip.path && "ring-2 ring-ring ring-offset-1 ring-offset-background",
                                    )}
                                    style={{ marginLeft: chip.depth * 10 }}
                                    onClick={() => {
                                        setPage(1);
                                        setFolderFilter(chip.path);
                                    }}
                                    onDragOver={(event) => {
                                        if (chip.path === "all") return;
                                        event.preventDefault();
                                        setDropFolder(chip.path);
                                    }}
                                    onDragLeave={() => setDropFolder((current) => (current === chip.path ? null : current))}
                                    onDrop={(event) => {
                                        event.preventDefault();
                                        setDropFolder(null);
                                        if (chip.path === "all") return;
                                        const assetId = event.dataTransfer.getData("application/x-xhcy-asset-id");
                                        if (assetId) moveAssetToFolder(assetId, chip.path);
                                    }}
                                >
                                    {chip.label}
                                    <span className="opacity-60">{chip.count}</span>
                                </button>
                                </Tooltip>
                            ))}
                            <span className="text-[11px] text-muted-foreground">{t("assets.folderDropHint")}</span>
                        </div>
                    </div>

                <div className="mx-auto flex max-w-7xl flex-col gap-5">
                    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                        {visibleAssets.map((asset) => (
                            <AssetCard key={asset.id} asset={asset} onOpen={() => setPreviewAsset(asset)} onEdit={() => openEdit(asset)} onCopy={copyAssetText} onDownload={downloadImage} onDelete={() => setDeletingAsset(asset)} onRename={renameAsset} />
                        ))}
                    </div>

                    {!visibleAssets.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("assets.empty")} className="rounded-3xl border border-dashed border-border bg-card/60 py-20" /> : null}

                    <div className="flex justify-center">
                        <Pagination
                            current={page}
                            pageSize={pageSize}
                            total={filteredAssets.length}
                            showSizeChanger
                            pageSizeOptions={[10, 20, 50, 100]}
                            onChange={(nextPage, nextPageSize) => {
                                setPage(nextPage);
                                setPageSize(nextPageSize);
                            }}
                        />
                    </div>
                </div>
            </main>

            <Modal title={editingAsset ? t("assets.edit") : t("assets.add")} open={isAssetOpen} width={980} onCancel={() => setIsAssetOpen(false)} onOk={() => void saveAsset()} okText={t("common.save")} cancelText={t("common.cancel")} destroyOnHidden>
                <div className="grid gap-6 pt-1 lg:grid-cols-[minmax(0,1fr)_320px]">
                    <Form form={form} layout="vertical" requiredMark={false} initialValues={{ kind: "text", tags: [] }}>
                        <Form.Item name="kind" label={t("assets.type")}>
                            <Select
                                options={[
                                    { label: t("assets.kinds.text"), value: "text" },
                                    { label: t("assets.kinds.image"), value: "image" },
                                    { label: t("assets.kinds.audio"), value: "audio" },
                                ]}
                                onChange={(value) => setFormKind(value)}
                            />
                        </Form.Item>
                        <Form.Item name="title" label={t("assets.fields.title")} rules={[{ required: true, message: t("assets.fields.titleRequired") }]}>
                            <Input size="large" placeholder={t("assets.fields.titlePlaceholder")} />
                        </Form.Item>
                        <Form.Item name="coverUrl" label={t("assets.fields.coverUrl")}>
                            <Space.Compact className="w-full">
                                <Input placeholder={t("assets.fields.coverPlaceholder")} />
                                <Button icon={<Upload className="size-3.5" />} onClick={() => coverInputRef.current?.click()}>
                                    {t("common.upload")}
                                </Button>
                            </Space.Compact>
                        </Form.Item>
                        <Form.Item name="tags" label={t("assets.fields.tags")}>
                            <Select mode="tags" tokenSeparators={[",", "，"]} placeholder={t("assets.fields.tagsPlaceholder")} />
                        </Form.Item>
                        <Form.Item name="folder" label={t("assets.folder")}>
                            <Input placeholder={t("assets.folderPlaceholder")} list="asset-folder-options" />
                        </Form.Item>
                        <datalist id="asset-folder-options">
                            {folders.map((folder) => (
                                <option key={folder.path} value={folder.path} />
                            ))}
                        </datalist>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Form.Item name="source" label={t("assets.fields.source")}>
                                <Input placeholder={t("assets.fields.sourcePlaceholder")} />
                            </Form.Item>
                            <Form.Item name="note" label={t("assets.fields.note")}>
                                <Input placeholder={t("assets.fields.optional")} />
                            </Form.Item>
                        </div>
                        {formKind === "text" ? (
                            <Form.Item name="content" label={t("assets.fields.textContent")} rules={[{ required: true, message: t("assets.fields.textRequired") }]}>
                                <Input.TextArea rows={8} placeholder={t("assets.fields.textPlaceholder")} />
                            </Form.Item>
                        ) : formKind === "audio" ? (
                            <Form.Item label={t("assets.audioContent")} required>
                                <div className="rounded-2xl border border-dashed border-foreground/20 p-4">
                                    <Button icon={<Upload className="size-4" />} onClick={() => audioInputRef.current?.click()}>
                                        {t("assets.selectAudioFile")}
                                    </Button>
                                    {audioDraft ? (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {formatBytes(audioDraft.bytes)} · {audioDraft.mimeType}
                                        </Typography.Text>
                                    ) : (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {t("assets.noAudioSelected")}
                                        </Typography.Text>
                                    )}
                                    {audioDraft ? <audio src={audioDraft.url} controls className="mt-3 w-full" /> : null}
                                </div>
                            </Form.Item>
                        ) : (
                            <Form.Item label={t("assets.fields.imageContent")} required>
                                <div className="rounded-2xl border border-dashed border-foreground/20 p-4">
                                    <Button icon={<Upload className="size-4" />} onClick={() => imageInputRef.current?.click()}>
                                        {t("assets.selectImageFile")}
                                    </Button>
                                    {imageDraft ? (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {imageDraft.width}x{imageDraft.height} · {formatBytes(imageDraft.bytes)}
                                        </Typography.Text>
                                    ) : (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {t("assets.noImageSelected")}
                                        </Typography.Text>
                                    )}
                                </div>
                            </Form.Item>
                        )}
                    </Form>
                    <div className="rounded-2xl border border-border bg-muted/40 p-4">
                        <Typography.Text strong>{t("assets.preview")}</Typography.Text>
                        <div className="mt-3 overflow-hidden rounded-xl border border-border bg-background">
                            {coverUrl || imageDraft?.dataUrl ? (
                                <img src={coverUrl || imageDraft?.dataUrl} alt="" className="aspect-[4/3] w-full object-cover" />
                            ) : (
                                <div className="flex aspect-[4/3] items-center justify-center bg-muted p-5 text-center text-sm text-muted-foreground">{content || t("assets.noCover")}</div>
                            )}
                            <div className="p-4">
                                <Typography.Text strong ellipsis className="block">
                                    {title || t("assets.untitled")}
                                </Typography.Text>
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                    {tags.length ? (
                                        tags.map((tag) => (
                                            <Tag key={tag} className="m-0">
                                                {tag}
                                            </Tag>
                                        ))
                                    ) : (
                                        <Tag className="m-0">{t("assets.untagged")}</Tag>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readCoverFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
                <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readImageFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
                <input
                    ref={audioInputRef}
                    type="file"
                    accept="audio/*"
                    className="hidden"
                    onChange={(event) => {
                        void readAudioFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
            </Modal>

            <AssetDrawer asset={previewAsset} onClose={() => setPreviewAsset(null)} onCopy={copyAssetText} onDownload={downloadImage} />

            <input ref={assetInputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importAssetZip(event.target.files?.[0])} />

            <Modal title={t("assets.deleteTitle")} open={Boolean(deletingAsset)} onCancel={() => setDeletingAsset(null)} onOk={confirmDelete} okText={t("common.delete")} okButtonProps={{ danger: true }} cancelText={t("common.cancel")}>
                {t("assets.deleteConfirm", { name: deletingAsset?.title })}
            </Modal>
        </div>
    );
}

function AssetCard({ asset, onOpen, onEdit, onCopy, onDownload, onDelete, onRename }: { asset: Asset; onOpen: () => void; onEdit: () => void; onCopy: (asset: Asset) => void; onDownload: (asset: Asset) => void; onDelete: () => void; onRename: (asset: Asset, draft: string) => void }) {
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const hoverPlayEnabled = useCanvasPreferencesStore((state) => state.videoHoverPlay);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [probedDurationMs, setProbedDurationMs] = useState<number | undefined>(undefined);
    const cover = assetCoverUrl(asset);
    const summary = assetSummary(asset);
    const storedDurationMs = asset.kind === "video" || asset.kind === "audio" ? asset.data.durationMs : undefined;
    const durationLabel = formatDurationMs(storedDurationMs ?? probedDurationMs);
    const commitRename = () => {
        if (renaming === null) return;
        onRename(asset, renaming);
        setRenaming(null);
    };
    return (
        <Card
            hoverable
            draggable={renaming === null}
            onDragStart={(event) => {
                event.dataTransfer.setData("application/x-xhcy-asset-id", asset.id);
                event.dataTransfer.effectAllowed = "move";
            }}
            className="overflow-hidden !rounded-2xl"
            styles={{ body: { padding: 0 } }}
            cover={
                asset.kind === "audio" ? (
                    <div className="relative flex aspect-[4/3] w-full flex-col items-center justify-center gap-3 bg-muted p-5">
                        <Music2 className="size-8 text-muted-foreground" />
                        <audio src={asset.data.url} controls className="w-full" onLoadedMetadata={(event) => setProbedDurationMs(Math.round(event.currentTarget.duration * 1000))} />
                        {durationLabel ? <span className="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white">{durationLabel}</span> : null}
                    </div>
                ) : asset.kind === "video" ? (
                    <div className="relative">
                        <video
                            src={asset.data.url}
                            poster={cover || undefined}
                            muted
                            playsInline
                            loop
                            preload="metadata"
                            className="aspect-[4/3] w-full cursor-pointer bg-black object-cover"
                            data-asset-video={asset.id}
                            onClick={onOpen}
                            onLoadedMetadata={(event) => setProbedDurationMs(Math.round(event.currentTarget.duration * 1000))}
                            onMouseEnter={(event) => {
                                if (hoverPlayEnabled && !event.buttons) void event.currentTarget.play().catch(() => undefined);
                            }}
                            onMouseLeave={(event) => event.currentTarget.pause()}
                        />
                        {durationLabel ? <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white">{durationLabel}</span> : null}
                    </div>
                ) : (
                    <button type="button" className="block w-full text-left" onClick={onOpen}>
                        {cover ? (
                            <img src={cover} alt={asset.title} className="aspect-[4/3] w-full object-cover" />
                        ) : (
                            <div className="flex aspect-[4/3] items-center justify-center bg-muted p-5 text-center text-sm leading-6 text-muted-foreground">{asset.kind === "text" ? asset.data.content : t("assets.noCover")}</div>
                        )}
                    </button>
                )
            }
        >
            <div className="p-4">
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                        {renaming !== null ? (
                            <Input
                                size="small"
                                autoFocus
                                value={renaming}
                                aria-label={t("assets.renameHint")}
                                onChange={(event) => setRenaming(event.target.value)}
                                onBlur={commitRename}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") commitRename();
                                    if (event.key === "Escape") setRenaming(null);
                                }}
                            />
                        ) : (
                            <Tooltip title={`${asset.title} · ${t("assets.renameHint")}`}>
                                <h2 className="line-clamp-1 cursor-text text-sm font-semibold text-foreground" onDoubleClick={() => setRenaming(asset.title)}>
                                    {asset.title}
                                </h2>
                            </Tooltip>
                        )}
                        <Typography.Text type="secondary" className="mt-1 block text-xs">
                            {asset.source || t("assets.unknownSource")}
                            {asset.folder ? ` · ${asset.folder}` : ""}
                        </Typography.Text>
                    </div>
                    <Tag className="m-0 shrink-0 text-[11px]">{t(`assets.kinds.${asset.kind}`)}</Tag>
                </div>
                <button type="button" className="block w-full text-left" onClick={onOpen}>
                    <Typography.Paragraph type="secondary" ellipsis={{ rows: 3 }} className="!mb-0 !mt-2 !text-xs !leading-5">
                        {summary}
                    </Typography.Paragraph>
                </button>
                <div className="mt-3 flex flex-wrap gap-1.5">
                    {(asset.tags || []).slice(0, 3).map((tag) => (
                        <Tag key={tag} className="m-0 text-[11px]">
                            {tag}
                        </Tag>
                    ))}
                    {!asset.tags?.length ? <Tag className="m-0 text-[11px]">{t("assets.noTags")}</Tag> : null}
                </div>
            </div>
            <div className="flex items-center gap-2 px-4 pb-4">
                <Button size="small" onClick={onOpen}>
                    {t("common.view")}
                </Button>
                {asset.kind !== "video" ? (
                    <Button size="small" icon={<PencilLine className="size-3.5" />} onClick={onEdit}>
                        {t("common.edit")}
                    </Button>
                ) : null}
                {asset.kind === "text" ? (
                    <Button size="small" icon={<Copy className="size-3.5" />} onClick={() => void onCopy(asset)}>
                        {t("common.copy")}
                    </Button>
                ) : null}
                {asset.kind !== "text" ? (
                    <Button size="small" icon={<Download className="size-3.5" />} onClick={() => onDownload(asset)}>
                        {t("common.download")}
                    </Button>
                ) : null}
                <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={onDelete}>
                    {t("common.delete")}
                </Button>
            </div>
        </Card>
    );
}

function AssetDrawer({ asset, onClose, onCopy, onDownload }: { asset: Asset | null; onClose: () => void; onCopy: (asset: Asset) => void; onDownload: (asset: Asset) => void }) {
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const cover = asset ? asset.coverUrl || (asset.kind === "image" ? asset.data.dataUrl : "") : "";
    return (
        <Drawer title={t("assets.details")} open={Boolean(asset)} size="large" onClose={onClose}>
            {asset ? (
                <div className="space-y-5">
                    {cover ? (
                        <Image src={assetCoverUrl(asset)} preview={{ src: cover }} alt={asset.title} className="rounded-2xl" />
                    ) : (
                        <div className="rounded-2xl border border-border bg-muted/60 p-5 text-sm leading-6 text-muted-foreground">{asset.kind === "text" ? asset.data.content : t("assets.noCover")}</div>
                    )}
                    <div>
                        <Typography.Title level={4} className="!mb-2">
                            {asset.title}
                        </Typography.Title>
                        <Space size={[4, 4]} wrap>
                            <Tag>{t(`assets.kinds.${asset.kind}`)}</Tag>
                            {(asset.tags || []).map((tag) => (
                                <Tag key={tag}>{tag}</Tag>
                            ))}
                        </Space>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-2xl border border-border p-4 text-xs">
                        <div>
                            <dt className="text-muted-foreground">{t("assets.detailFolder")}</dt>
                            <dd className="mt-0.5">{asset.folder || t("assets.folderUncategorized")}</dd>
                        </div>
                        <div>
                            <dt className="text-muted-foreground">{t("assets.detailSource")}</dt>
                            <dd className="mt-0.5">{asset.source || t("assets.unknownSource")}</dd>
                        </div>
                        <div>
                            <dt className="text-muted-foreground">{t("assets.detailCreated")}</dt>
                            <dd className="mt-0.5">{new Date(asset.createdAt).toLocaleString()}</dd>
                        </div>
                        <div>
                            <dt className="text-muted-foreground">{t("assets.detailUpdated")}</dt>
                            <dd className="mt-0.5">{new Date(asset.updatedAt).toLocaleString()}</dd>
                        </div>
                        {asset.kind !== "text" ? (
                            <div>
                                <dt className="text-muted-foreground">{t("assets.detailSize")}</dt>
                                <dd className="mt-0.5">
                                    {asset.kind === "audio" ? `${formatBytes(asset.data.bytes)} · ${asset.data.mimeType}` : `${asset.data.width}x${asset.data.height} · ${formatBytes(asset.data.bytes)} · ${asset.data.mimeType}`}
                                </dd>
                            </div>
                        ) : null}
                        {asset.kind === "video" || asset.kind === "audio" ? (
                            <div>
                                <dt className="text-muted-foreground">{t("assets.detailDuration")}</dt>
                                <dd className="mt-0.5">{formatDurationMs(asset.data.durationMs) || t("assets.durationUnknown")}</dd>
                            </div>
                        ) : null}
                    </dl>
                    <div className="rounded-2xl border border-border p-4">
                        <Typography.Text type="secondary" className="block text-xs">
                            {asset.kind === "audio" ? t("assets.audioContent") : t("assets.fields.textContent")}
                        </Typography.Text>
                        {asset.kind === "text" ? (
                            <Typography.Paragraph className="mt-2 whitespace-pre-wrap">{asset.data.content}</Typography.Paragraph>
                        ) : asset.kind === "video" ? (
                            <video src={asset.data.url} controls className="mt-2 aspect-video w-full rounded-2xl bg-black" />
                        ) : asset.kind === "audio" ? (
                            <audio src={asset.data.url} controls className="mt-2 w-full" />
                        ) : (
                            <Typography.Text className="mt-2 block">
                                {asset.data.width}x{asset.data.height} · {formatBytes(asset.data.bytes)} · {asset.data.mimeType}
                            </Typography.Text>
                        )}
                    </div>
                    {asset.note ? (
                        <div>
                            <Typography.Text type="secondary">{t("assets.fields.note")}</Typography.Text>
                            <Typography.Paragraph className="mt-1">{asset.note}</Typography.Paragraph>
                        </div>
                    ) : null}
                    <Space>
                        {asset.kind === "text" ? (
                            <Button type="primary" icon={<Copy className="size-4" />} onClick={() => onCopy(asset)}>
                                {t("assets.copyText")}
                            </Button>
                        ) : null}
                        {asset.kind !== "text" ? (
                            <Button type="primary" icon={<Download className="size-4" />} onClick={() => onDownload(asset)}>
                                {asset.kind === "video" ? t("assets.downloadVideo") : asset.kind === "audio" ? t("assets.downloadAudio") : t("assets.downloadImage")}
                            </Button>
                        ) : null}
                    </Space>
                </div>
            ) : null}
        </Drawer>
    );
}

async function readAssetMediaBlob(asset: Extract<Asset, { kind: "image" | "video" | "audio" }>) {
    const storageKey = asset.data.storageKey;
    if (storageKey) {
        const stored = asset.kind === "image" ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
        if (stored) return stored;
    }
    const url = asset.kind === "image" ? asset.data.dataUrl || asset.coverUrl : asset.data.url;
    if (!url) return null;
    const response = await fetch(url);
    return response.ok ? response.blob() : null;
}

function assetSummary(asset: Asset) {
    if (asset.kind === "text") return asset.data.content;
    if (asset.kind === "audio") return `${formatBytes(asset.data.bytes)} · ${asset.data.mimeType}`;
    return `${asset.data.width}x${asset.data.height} · ${formatBytes(asset.data.bytes)} · ${asset.data.mimeType}`;
}

function assetSearchText(asset: Asset) {
    return [asset.title, asset.source || "", asset.folder || "", asset.note || "", (asset.tags || []).join(" "), asset.kind === "text" ? asset.data.content : asset.data.mimeType].join(" ").toLowerCase();
}
