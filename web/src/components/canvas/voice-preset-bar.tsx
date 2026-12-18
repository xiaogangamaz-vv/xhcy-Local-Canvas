import { useCallback, useEffect, useState } from "react";
import { App, Button, Input, Popconfirm, Select } from "antd";
import { Check, Mic, Pencil, Play, Plus, Star, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { audioVoiceLabel } from "@/lib/audio-generation";
import { getMediaBlob } from "@/services/file-storage";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { createVoicePreset, loadVoiceLibrary, removeVoicePreset, saveVoiceLibrary, updateVoicePreset, voicePresetConfig, type VoiceLibraryLoad, type VoicePreset, type VoicePresetConfig } from "@/lib/canvas/voice-library";
import { filterVoices, loadVoiceFavorites, saveVoiceFavorites, toggleVoiceFavorite } from "@/lib/canvas/voice-favorites";
import { CanvasAudioUnlockDialog } from "./canvas-audio-unlock-dialog";
import { CanvasRecordVoiceDialog } from "./canvas-record-voice-dialog";

/**
 * 音色库的读写 hook：先加载已保存音色、加载完成前不许写（#12b），变更即落盘
 * （损坏态只读、绝不覆盖原文，与主体库同一纪律）。
 * 预设条与配音弹窗共用这一个状态源，避免两处列表各自漂移。
 * 加载完成前 presets 是空占位：此时 create/update/remove 若放行，commit 会把
 * 已保存的整份音色库覆盖成空基线上的新列表——故写操作一律等 loaded；
 * 加载本身失败（存储读不到）显形为 loadError 并同样禁写，不静默当空库。
 */
/** 音色库变更广播：音频节点「存为音色」与预设条是不同 hook 实例，靠此事件同步刷新。 */
export const VOICE_LIBRARY_CHANGED_EVENT = "xhcy:voice-library-changed";

export function useVoiceLibrary() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const [state, setState] = useState<VoiceLibraryLoad>({ presets: [], corrupt: false });
    const [loaded, setLoaded] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        const load = () =>
            loadVoiceLibrary().then(
                (next) => {
                    if (!live) return;
                    setState(next);
                    setLoaded(true);
                },
                (error: unknown) => {
                    if (!live) return;
                    setLoadError(error instanceof Error ? error.message : String(error));
                },
            );
        void load();
        const onChanged = () => void load();
        window.addEventListener(VOICE_LIBRARY_CHANGED_EVENT, onChanged);
        return () => {
            live = false;
            window.removeEventListener(VOICE_LIBRARY_CHANGED_EVENT, onChanged);
        };
    }, []);

    const commit = useCallback(
        (next: VoicePreset[]) => {
            setState((current) => ({ ...current, presets: next }));
            void saveVoiceLibrary(next).then(
                () => window.dispatchEvent(new Event(VOICE_LIBRARY_CHANGED_EVENT)),
                () => message.error(t("settingsPanels.audio.presets.saveFailed")),
            );
        },
        [message, t],
    );

    const create = useCallback(
        (input: Parameters<typeof createVoicePreset>[0]) => {
            if (!loaded || loadError || state.corrupt) return null;
            const preset = createVoicePreset(input);
            commit([preset, ...state.presets]);
            return preset;
        },
        [commit, loaded, loadError, state.corrupt, state.presets],
    );

    const update = useCallback(
        (id: string, patch: Partial<Omit<VoicePreset, "id" | "createdAt">>) => {
            if (!loaded || loadError || state.corrupt) return;
            const next = updateVoicePreset(state.presets, id, patch);
            if (next !== state.presets) commit(next);
        },
        [commit, loaded, loadError, state.corrupt, state.presets],
    );

    const remove = useCallback(
        (id: string) => {
            if (!loaded || loadError || state.corrupt) return;
            const next = removeVoicePreset(state.presets, id);
            if (next !== state.presets) commit(next);
        },
        [commit, loaded, loadError, state.corrupt, state.presets],
    );

    return { presets: state.presets, corrupt: state.corrupt, loaded, loadError, create, update, remove };
}

export type VoiceLibraryApi = ReturnType<typeof useVoiceLibrary>;

type VoicePresetBarProps = {
    theme: CanvasTheme;
    library: VoiceLibraryApi;
    /** 当前参数组（「存为预设」时取这组值落库）。 */
    current: VoicePresetConfig;
    /** 选中预设时把参数组交给宿主应用（宿主决定 model 是否跟随）。 */
    onApply: (config: VoicePresetConfig, preset: VoicePreset) => void;
};

/**
 * 音色预设条：选预设即应用、当前参数可存为新预设、管理态可改名/删除。
 * 挂在音频设置面板与配音弹窗两处，宿主不同、库是同一份。
 */
export function VoicePresetBar({ theme, library, current, onApply }: VoicePresetBarProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
    const [saving, setSaving] = useState(false);
    const [draftName, setDraftName] = useState("");
    const [managing, setManaging] = useState(false);
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [onlyFavorites, setOnlyFavorites] = useState(false);
    const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
    const [favoritesCorrupt, setFavoritesCorrupt] = useState(false);
    const [recordOpen, setRecordOpen] = useState(false);
    const [unlockOpen, setUnlockOpen] = useState(false);
    useEffect(() => {
        let live = true;
        void loadVoiceFavorites().then(
            (loaded) => {
                if (!live) return;
                setFavoriteIds(loaded.ids);
                setFavoritesCorrupt(loaded.corrupt);
            },
            () => undefined,
        );
        return () => {
            live = false;
        };
    }, []);
    const toggleFavorite = (id: string) => {
        if (favoritesCorrupt) return;
        const next = toggleVoiceFavorite(favoriteIds, id);
        setFavoriteIds(next);
        void saveVoiceFavorites(next).catch(() => message.error(t("settingsPanels.audio.presets.saveFailed")));
    };
    const visiblePresets = filterVoices(
        library.presets.map((preset) => ({ id: preset.id, label: preset.name, preset })),
        { query, favorites: favoriteIds, onlyFavorites },
    ).map((item) => item.preset);
    const [renameText, setRenameText] = useState("");
    const muted = theme.node.muted;
    // 已保存音色加载完成前整条只读（#12b）：空占位列表不许被当成真空库操作。
    const unavailable = !library.loaded || Boolean(library.loadError) || library.corrupt;

    const applyPreset = (id: string) => {
        const preset = library.presets.find((item) => item.id === id);
        if (!preset) return;
        setSelectedId(id);
        onApply(voicePresetConfig(preset), preset);
    };

    const saveCurrent = () => {
        const name = draftName.trim();
        if (!name) return;
        const preset = library.create({ name, model: current.model, voice: current.audioVoice, format: current.audioFormat, speed: current.audioSpeed, instructions: current.audioInstructions });
        if (preset) {
            setSelectedId(preset.id);
            setSaving(false);
            setDraftName("");
            message.success(t("settingsPanels.audio.presets.saved"));
        }
    };

    return (
        <div className="space-y-2.5">
            <div className="flex items-center justify-between">
                <div className="text-xs font-medium" style={{ color: muted }}>
                    {t("settingsPanels.audio.presets.title")}
                </div>
                <div className="flex items-center gap-1">
                    <Button type="text" size="small" icon={<Plus className="size-3.5" />} disabled={unavailable} onClick={() => setSaving((value) => !value)}>
                        {t("settingsPanels.audio.presets.saveAs")}
                    </Button>
                    <Button type="text" size="small" icon={<Mic className="size-3.5" />} disabled={unavailable} onClick={() => setRecordOpen(true)}>
                        {t("canvas.recordVoice.entry")}
                    </Button>
                    <Button type="text" size="small" disabled={unavailable} onClick={() => setUnlockOpen(true)}>
                        {t("canvas.audioUnlock.entry", { defaultValue: "克隆/设计音色" })}
                    </Button>
                    <Button type="text" size="small" icon={<Pencil className="size-3.5" />} disabled={unavailable} onClick={() => setManaging((value) => !value)}>
                        {t("settingsPanels.audio.presets.manage")}
                    </Button>
                </div>
            </div>
            <div className="flex items-center gap-2">
                <Input size="small" value={query} placeholder={t("settingsPanels.audio.presets.searchPlaceholder")} onChange={(event) => setQuery(event.target.value)} allowClear className="min-w-0 flex-1" />
                <label className="flex shrink-0 cursor-pointer items-center gap-1 text-xs" style={{ color: muted }}>
                    <input type="checkbox" checked={onlyFavorites} onChange={(event) => setOnlyFavorites(event.target.checked)} />
                    {t("settingsPanels.audio.onlyFavorites")}
                </label>
            </div>
            <Select
                className="w-full"
                disabled={unavailable}
                loading={!library.loaded && !library.loadError}
                value={selectedId}
                placeholder={t("settingsPanels.audio.presets.selectPlaceholder")}
                options={visiblePresets.map((preset) => ({ value: preset.id, label: `${preset.name} · ${preset.clonedVoiceId ? t("canvas.audioUnlock.clonedBadge", { defaultValue: "真音色" }) : audioVoiceLabel(preset.voice)}${preset.sample ? ` · ${t("canvas.audioTools.voiceSampleBadge")}` : ""}` }))}
                onChange={applyPreset}
                allowClear
                onClear={() => setSelectedId(undefined)}
                notFoundContent={t("settingsPanels.audio.presets.empty")}
            />
            {saving ? (
                <div className="flex items-center gap-2">
                    <Input value={draftName} placeholder={t("settingsPanels.audio.presets.namePlaceholder")} onChange={(event) => setDraftName(event.target.value)} onPressEnter={saveCurrent} autoFocus />
                    <Button type="primary" size="small" icon={<Check className="size-3.5" />} disabled={!draftName.trim()} onClick={saveCurrent}>
                        {t("settingsPanels.audio.presets.save")}
                    </Button>
                    <Button size="small" icon={<X className="size-3.5" />} onClick={() => setSaving(false)} />
                </div>
            ) : null}
            {managing ? (
                <div className="space-y-1.5">
                    {visiblePresets.length ? (
                        visiblePresets.map((preset) => (
                            <div key={preset.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5" style={{ background: theme.node.fill }}>
                                {renamingId === preset.id ? (
                                    <>
                                        <Input
                                            size="small"
                                            value={renameText}
                                            onChange={(event) => setRenameText(event.target.value)}
                                            autoFocus
                                            onPressEnter={() => {
                                                if (renameText.trim()) library.update(preset.id, { name: renameText.trim() });
                                                setRenamingId(null);
                                            }}
                                        />
                                        <Button
                                            type="text"
                                            size="small"
                                            icon={<Check className="size-3.5" />}
                                            onClick={() => {
                                                if (renameText.trim()) library.update(preset.id, { name: renameText.trim() });
                                                setRenamingId(null);
                                            }}
                                        />
                                        <Button type="text" size="small" icon={<X className="size-3.5" />} onClick={() => setRenamingId(null)} />
                                    </>
                                ) : (
                                    <>
                                        <span className="min-w-0 flex-1 truncate text-sm">
                                            {preset.name}
                                            {preset.sample ? (
                                                <span className="ml-1.5 rounded px-1 py-0.5 text-[10px]" style={{ background: theme.toolbar.activeBg, color: muted }} title={t("canvas.audioTools.voiceSampleNote")}>
                                                    {t("canvas.audioTools.voiceSampleBadge")}
                                                </span>
                                            ) : null}
                                        </span>
                                        <Button
                                            type="text"
                                            size="small"
                                            icon={<Star className="size-3.5" fill={favoriteIds.includes(preset.id) ? "currentColor" : "none"} />}
                                            title={favoritesCorrupt ? t("settingsPanels.audio.favoritesCorrupt") : t(favoriteIds.includes(preset.id) ? "settingsPanels.audio.unfavoriteVoice" : "settingsPanels.audio.favoriteVoice")}
                                            disabled={favoritesCorrupt}
                                            onClick={() => toggleFavorite(preset.id)}
                                        />
                                        {!preset.sample ? (
                                            <Button type="text" size="small" icon={<Play className="size-3.5" />} disabled title={t("settingsPanels.audio.presets.previewGated")} />
                                        ) : null}
                                        {preset.sample ? (
                                            <Button
                                                type="text"
                                                size="small"
                                                icon={<Play className="size-3.5" />}
                                                title={t("canvas.audioTools.voiceSamplePlay")}
                                                onClick={() => {
                                                    void (async () => {
                                                        const sample = preset.sample!;
                                                        const src = sample.storageKey
                                                            ? await getMediaBlob(sample.storageKey)
                                                                  .then((blob) => (blob ? URL.createObjectURL(blob) : null))
                                                                  .catch(() => null)
                                                            : sample.content;
                                                        if (!src) return message.error(t("canvas.node.mediaSourceMissing"));
                                                        await new Audio(src).play().catch((error: unknown) => message.error(error instanceof Error ? error.message : String(error)));
                                                    })();
                                                }}
                                            />
                                        ) : null}
                                        <span className="shrink-0 text-xs" style={{ color: muted }}>
                                            {audioVoiceLabel(preset.voice)} · {preset.model || t("settingsPanels.audio.presets.modelCurrent")}
                                        </span>
                                        <Button
                                            type="text"
                                            size="small"
                                            icon={<Pencil className="size-3.5" />}
                                            disabled={unavailable}
                                            onClick={() => {
                                                setRenamingId(preset.id);
                                                setRenameText(preset.name);
                                            }}
                                        />
                                        <Popconfirm title={t("settingsPanels.audio.presets.deleteConfirm")} onConfirm={() => library.remove(preset.id)} okText={t("settingsPanels.audio.presets.delete")} cancelText={t("canvas.dubbing.close")}>
                                            <Button type="text" size="small" danger icon={<Trash2 className="size-3.5" />} disabled={unavailable} />
                                        </Popconfirm>
                                    </>
                                )}
                            </div>
                        ))
                    ) : (
                        <div className="text-xs" style={{ color: muted }}>
                            {t("settingsPanels.audio.presets.empty")}
                        </div>
                    )}
                </div>
            ) : null}
            {!library.loaded && !library.loadError ? (
                <div className="text-xs" style={{ color: muted }}>
                    {t("settingsPanels.audio.presets.loading")}
                </div>
            ) : null}
            {library.loadError ? (
                <div className="text-xs" style={{ color: theme.error.strong }}>
                    {t("settingsPanels.audio.presets.loadFailed", { error: library.loadError })}
                </div>
            ) : null}
            {library.corrupt ? (
                <div className="text-xs" style={{ color: theme.error.strong }}>
                    {t("settingsPanels.audio.presets.corrupt")}
                </div>
            ) : null}
            <div className="text-xs leading-5" style={{ color: muted }}>
                {t("settingsPanels.audio.presets.hint")}
            </div>
            <CanvasRecordVoiceDialog open={recordOpen} onClose={() => setRecordOpen(false)} library={library} />
            <CanvasAudioUnlockDialog open={unlockOpen} initialTab="clone" library={library} onClose={() => setUnlockOpen(false)} />
        </div>
    );
}
