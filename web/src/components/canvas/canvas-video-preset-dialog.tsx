import { useEffect, useMemo, useState } from "react";
import { App, Button, Input, Modal, Segmented } from "antd";
import { Clapperboard, Plus, Sparkles, Star, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
    VIDEO_CAMERA_PRESETS,
    VIDEO_EFFECT_PRESETS,
    addCustomVideoPreset,
    loadVideoPresetLibrary,
    removeCustomVideoPreset,
    saveVideoPresetLibrary,
    toggleVideoPresetFavorite,
    videoPresetName,
    videoPresetPrompt,
    videoPresetTagline,
    type VideoCameraPreset,
    type VideoPresetLibraryState,
} from "@/lib/canvas/video-camera-presets";

export type VideoPresetInsertMode = "append" | "replace";

type PresetTab = "effect" | "camera" | "mine" | "favorites";

/**
 * 特效镜头（16）+ 运镜（19）预设库弹窗：点选把提示词片段插入/追加到视频提示词，不自动生成。
 * 我的运镜可自建保存、收藏切换，持久化走 localforage（video-camera-presets）。
 * onInsertPrompt 未接线时降级为复制片段并明示，不假装已插入。
 */
export function CanvasVideoPresetDialog({
    open,
    onClose,
    onInsertPrompt,
}: {
    open: boolean;
    onClose: () => void;
    onInsertPrompt?: (fragment: string, mode: VideoPresetInsertMode) => boolean;
}) {
    const { t, i18n } = useTranslation();
    const { message } = App.useApp();
    const [tab, setTab] = useState<PresetTab>("camera");
    const [mode, setMode] = useState<VideoPresetInsertMode>("append");
    const [library, setLibrary] = useState<VideoPresetLibraryState>({ custom: [], favorites: [] });
    const [draftName, setDraftName] = useState("");
    const [draftPrompt, setDraftPrompt] = useState("");
    const language = i18n.language;

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        void loadVideoPresetLibrary().then((state) => {
            if (!cancelled) setLibrary(state);
        });
        return () => {
            cancelled = true;
        };
    }, [open]);

    const persist = (next: VideoPresetLibraryState) => {
        setLibrary(next);
        void saveVideoPresetLibrary(next).catch((error) => message.error(`${t("canvas.videoPresets.saveFailed")}：${error instanceof Error ? error.message : String(error)}`));
    };

    const insert = (fragment: string) => {
        if (onInsertPrompt) {
            const inserted = onInsertPrompt(fragment, mode);
            message[inserted ? "success" : "info"](t(inserted ? "canvas.videoPresets.inserted" : "canvas.videoPresets.alreadyInserted"));
            if (inserted) onClose();
            return;
        }
        void navigator.clipboard
            .writeText(fragment)
            .then(() => message.info(t("canvas.videoPresets.copiedFallback")))
            .catch((error) => message.error(`${t("canvas.videoPresets.copyFailed")}：${error instanceof Error ? error.message : String(error)}`));
    };

    const favoritePresets = useMemo(() => {
        const builtin = [...VIDEO_EFFECT_PRESETS, ...VIDEO_CAMERA_PRESETS].filter((preset) => library.favorites.includes(preset.id));
        const custom = library.custom.filter((preset) => library.favorites.includes(preset.id));
        return { builtin, custom };
    }, [library]);

    const renderBuiltin = (preset: VideoCameraPreset) => {
        const favorite = library.favorites.includes(preset.id);
        return (
            <div key={preset.id} className="flex items-start gap-2 rounded-xl border p-3" style={{ borderColor: "var(--ant-color-border-secondary, rgba(0,0,0,0.08))" }}>
                <button type="button" className="min-w-0 flex-1 cursor-pointer text-left" title={videoPresetPrompt(preset, language)} onClick={() => insert(videoPresetPrompt(preset, language))}>
                    <div className="text-sm font-medium">{videoPresetName(preset, language)}</div>
                    <div className="mt-0.5 text-xs opacity-60">{videoPresetTagline(preset, language)}</div>
                </button>
                <button
                    type="button"
                    aria-label={t(favorite ? "canvas.videoPresets.unfavorite" : "canvas.videoPresets.favorite")}
                    title={t(favorite ? "canvas.videoPresets.unfavorite" : "canvas.videoPresets.favorite")}
                    className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10"
                    onClick={() => persist(toggleVideoPresetFavorite(library, preset.id))}
                >
                    <Star className="size-4" fill={favorite ? "currentColor" : "none"} />
                </button>
            </div>
        );
    };

    const renderCustom = (preset: VideoPresetLibraryState["custom"][number]) => {
        const favorite = library.favorites.includes(preset.id);
        return (
            <div key={preset.id} className="flex items-start gap-2 rounded-xl border p-3" style={{ borderColor: "var(--ant-color-border-secondary, rgba(0,0,0,0.08))" }}>
                <button type="button" className="min-w-0 flex-1 cursor-pointer text-left" title={preset.prompt} onClick={() => insert(preset.prompt)}>
                    <div className="text-sm font-medium">{preset.name}</div>
                    <div className="mt-0.5 line-clamp-2 text-xs opacity-60">{preset.prompt}</div>
                </button>
                <button type="button" aria-label={t(favorite ? "canvas.videoPresets.unfavorite" : "canvas.videoPresets.favorite")} title={t(favorite ? "canvas.videoPresets.unfavorite" : "canvas.videoPresets.favorite")} className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => persist(toggleVideoPresetFavorite(library, preset.id))}>
                    <Star className="size-4" fill={favorite ? "currentColor" : "none"} />
                </button>
                <button type="button" aria-label={t("common.delete")} title={t("common.delete")} className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => persist(removeCustomVideoPreset(library, preset.id))}>
                    <Trash2 className="size-4" />
                </button>
            </div>
        );
    };

    const saveCustom = () => {
        if (!draftName.trim() || !draftPrompt.trim()) {
            message.warning(t("canvas.videoPresets.customRequired"));
            return;
        }
        persist(addCustomVideoPreset(library, { id: `mine-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name: draftName, prompt: draftPrompt, createdAt: Date.now() }));
        setDraftName("");
        setDraftPrompt("");
        message.success(t("canvas.videoPresets.customSaved"));
    };

    return (
        <Modal title={t("canvas.videoPresets.title")} open={open} onCancel={onClose} footer={null} width={760} centered destroyOnHidden transitionName="" maskTransitionName="">
            <div className="space-y-3" data-canvas-no-zoom>
                <p className="text-xs opacity-60">{t("canvas.videoPresets.hint")}</p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <Segmented
                        value={tab}
                        onChange={(value) => setTab(value as PresetTab)}
                        options={[
                            { label: t("canvas.videoPresets.tabCamera"), value: "camera", icon: <Clapperboard className="size-3.5" /> },
                            { label: t("canvas.videoPresets.tabEffect"), value: "effect", icon: <Sparkles className="size-3.5" /> },
                            { label: t("canvas.videoPresets.tabMine"), value: "mine" },
                            { label: t("canvas.videoPresets.tabFavorites"), value: "favorites" },
                        ]}
                    />
                    <Segmented
                        value={mode}
                        onChange={(value) => setMode(value as VideoPresetInsertMode)}
                        options={[
                            { label: t("canvas.videoPresets.modeAppend"), value: "append" },
                            { label: t("canvas.videoPresets.modeReplace"), value: "replace" },
                        ]}
                    />
                </div>
                <div className="thin-scrollbar grid max-h-[52vh] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                    {tab === "camera" ? VIDEO_CAMERA_PRESETS.map(renderBuiltin) : null}
                    {tab === "effect" ? VIDEO_EFFECT_PRESETS.map(renderBuiltin) : null}
                    {tab === "mine" ? library.custom.map(renderCustom) : null}
                    {tab === "favorites" ? (
                        <>
                            {favoritePresets.builtin.map(renderBuiltin)}
                            {favoritePresets.custom.map(renderCustom)}
                        </>
                    ) : null}
                    {tab === "mine" && !library.custom.length ? <p className="text-sm opacity-60">{t("canvas.videoPresets.mineEmpty")}</p> : null}
                    {tab === "favorites" && !favoritePresets.builtin.length && !favoritePresets.custom.length ? <p className="text-sm opacity-60">{t("canvas.videoPresets.favoritesEmpty")}</p> : null}
                </div>
                {tab === "mine" ? (
                    <div className="space-y-2 border-t pt-3" style={{ borderColor: "var(--ant-color-border-secondary, rgba(0,0,0,0.08))" }}>
                        <Input value={draftName} onChange={(event) => setDraftName(event.target.value)} placeholder={t("canvas.videoPresets.customNamePlaceholder")} maxLength={60} />
                        <Input.TextArea value={draftPrompt} onChange={(event) => setDraftPrompt(event.target.value)} placeholder={t("canvas.videoPresets.customPromptPlaceholder")} maxLength={2000} autoSize={{ minRows: 2, maxRows: 4 }} />
                        <div className="flex justify-end">
                            <Button type="primary" icon={<Plus className="size-4" />} onClick={saveCustom}>
                                {t("canvas.videoPresets.customSave")}
                            </Button>
                        </div>
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}
