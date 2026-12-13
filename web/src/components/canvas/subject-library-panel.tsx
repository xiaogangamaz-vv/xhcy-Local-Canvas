import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ArrowLeft, ChevronDown, Clapperboard, Folder, ImagePlus, LayoutGrid, Pencil, PersonStanding, Plus, Rocket, Sparkles, Trash2, UserPlus, Users, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { CHARACTER_VIEW_SLOTS, groupLockImagesBySlot, setLockImageSlot, summarizeCharacterUsage, type CharacterSheetKind, type CharacterViewSlotId } from "@/lib/canvas/character-studio";
import {
    createSubject,
    createSubjectFromTheme,
    listSubjectFolders,
    loadAvailableSceneThemes,
    loadSubjectLibrary,
    removeSubject,
    saveSubjectLibrary,
    subjectInFolder,
    subjectReferenceList,
    updateSubject,
    SUBJECT_KINDS,
    type SceneThemeLike,
    type Subject,
    type SubjectKind,
    type SubjectLockImage,
    type SubjectReference,
} from "@/lib/canvas/subject-library";
import { SUBJECTS_CHANGED_EVENT } from "@/lib/canvas/subject-library-agent";
import { assetCoverUrl, useAssetStore, type ImageAsset } from "@/stores/use-asset-store";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useAgentStore } from "@/stores/use-agent-store";

type SubjectLibraryPanelProps = {
    /** 点「用于生成」时把主体与拼好的参考图引用清单交出去，集成方决定落点（建参考节点/喂给生成面板）。缺省不渲染该按钮。 */
    onUseSubject?: (subject: Subject, references: SubjectReference[]) => void;
    /** 角色工作室「一键落画布」：把角色（按当前编辑态组装）交出去成套落画布。缺省不渲染该按钮。 */
    onDeployCharacter?: (subject: Subject) => void;
    /** 表情表/三视图一键派生：把角色（按当前编辑态组装）与设定表类型交出去落生成配置节点。缺省不渲染该入口。 */
    onDeriveCharacterSheet?: (subject: Subject, kind: CharacterSheetKind) => void;
    /** 受控弹出层：是否展开由外部 chrome（左轨）控制，关闭走 onClose。 */
    open: boolean;
    onClose: () => void;
};

type Draft = {
    name: string;
    kind: SubjectKind;
    /** 素材文件夹嵌套路径（"电商/模特"），空串 = 未分类；新建子菜单选夹即预填这里。 */
    folder: string;
    appearance: string;
    outfit: string;
    personality: string;
    tagsText: string;
    lockImages: SubjectLockImage[];
};

const emptyDraft = (folder = ""): Draft => ({ name: "", kind: "character", folder, appearance: "", outfit: "", personality: "", tagsText: "", lockImages: [] });

const draftOf = (subject: Subject): Draft => ({
    name: subject.name,
    kind: subject.kind,
    folder: subject.folder ?? "",
    appearance: subject.profile.appearance,
    outfit: subject.profile.outfit,
    personality: subject.profile.personality,
    tagsText: subject.tags.join(", "),
    lockImages: subject.lockImages,
});

/**
 * 主体库面板（D1）：跨项目的主体（角色/场景/道具）列表 + 新建/编辑/删除，
 * 锁定图组从资产库挑图片资产引用（不复制字节）。数据走 subject-library 的
 * localforage 存储；存档损坏时面板转只读，绝不覆盖原文。
 */
export function SubjectLibraryPanel({ onUseSubject, onDeployCharacter, onDeriveCharacterSheet, open, onClose }: SubjectLibraryPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const assets = useAssetStore((state) => state.assets);
    const projects = useCanvasStore((state) => state.projects);
    const effectiveConfig = useEffectiveConfig();
    // 主体弹窗打开时加载 Agent 状态（ComfyReel #10）：直接订阅 store，连接变化实时反映；
    // 智能描述按钮在 Agent 未连接时禁用并明示原因，连接时只预填指令、不自动发送。
    const agentConnected = useAgentStore((state) => state.connected);
    const agentEnabled = useAgentStore((state) => state.enabled);
    const openAgentPanel = useAgentStore((state) => state.openPanel);
    const setAgentState = useAgentStore((state) => state.setAgentState);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    // 设定表派生只组装配置节点、不发生成调用；渠道未配置时在入口处明示（与生成面板同一 isAiConfigReady 口径），不拦组装。
    const sheetChannelReady = isAiConfigReady(effectiveConfig, effectiveConfig.imageModel || effectiveConfig.model);
    const [subjects, setSubjects] = useState<Subject[] | null>(null);
    const [corrupt, setCorrupt] = useState(false);
    const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
    const [studio, setStudio] = useState<{ id: string | null; draft: Draft } | null>(null);
    const [picking, setPicking] = useState(false);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [sceneThemes, setSceneThemes] = useState<SceneThemeLike[]>([]);
    /** 新建主体子菜单（选素材文件夹）是否展开。 */
    const [newMenuOpen, setNewMenuOpen] = useState(false);
    /** 列表文件夹筛选："all" 全部 / "" 未分类 / 具体路径（含子文件夹）。 */
    const [folderFilter, setFolderFilter] = useState<string>("all");
    const [themeError, setThemeError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        void loadSubjectLibrary().then((loaded) => {
            if (cancelled) return;
            setSubjects(loaded.subjects);
            setCorrupt(loaded.corrupt);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    // Agent 经 subjects_save 写入主体库后会广播变更事件：重新 load 对齐本地状态，刚存的条目不用刷新页面就出现。
    // 正在编辑的草稿是独立 state，不受这次对齐影响；与挂载时的首读共用同一套 load 口径。
    useEffect(() => {
        let cancelled = false;
        const onSubjectsChanged = () => {
            void loadSubjectLibrary().then((loaded) => {
                if (cancelled) return;
                setSubjects(loaded.subjects);
                setCorrupt(loaded.corrupt);
            });
        };
        window.addEventListener(SUBJECTS_CHANGED_EVENT, onSubjectsChanged);
        return () => {
            cancelled = true;
            window.removeEventListener(SUBJECTS_CHANGED_EVENT, onSubjectsChanged);
        };
    }, []);

    useEffect(() => {
        let cancelled = false;
        void loadAvailableSceneThemes()
            .then((themes) => {
                if (!cancelled) setSceneThemes(themes);
            })
            .catch(() => {
                // 场景主题契约模块未就绪时「从主题新建场景」入口不显示，不影响主体库其余功能。
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const imageAssets = useMemo(() => assets.filter((asset): asset is ImageAsset => asset.kind === "image"), [assets]);
    const folders = useMemo(() => listSubjectFolders(subjects ?? []), [subjects]);
    const visibleSubjects = useMemo(() => {
        if (!subjects) return [];
        if (folderFilter === "all") return subjects;
        return subjects.filter((subject) => subjectInFolder(subject, folderFilter || undefined));
    }, [subjects, folderFilter]);
    const uncategorizedCount = useMemo(() => (subjects ?? []).filter((subject) => subjectInFolder(subject, undefined)).length, [subjects]);
    const stop = { onMouseDown: (event: React.MouseEvent) => event.stopPropagation(), onPointerDown: (event: React.PointerEvent) => event.stopPropagation() };
    const flatButton = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10";
    const inputStyle: CSSProperties = { background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text };
    const inputClass = "w-full rounded-md border px-2 py-1 text-xs outline-none";

    const mutate = (next: Subject[]) => {
        if (corrupt) return;
        setSubjects(next);
        void saveSubjectLibrary(next);
    };

    const createFromTheme = (themeId: string) => {
        if (!themeId || corrupt) return;
        setThemeError(null);
        void (async () => {
            try {
                const created = await createSubjectFromTheme(themeId);
                const loaded = await loadSubjectLibrary();
                setSubjects(loaded.subjects);
                setCorrupt(loaded.corrupt);
                // 选中新建条目：直接打开它的编辑表单，便于补锁定图、核对主题档案。
                setEditing({ id: created.id, draft: draftOf(created) });
            } catch (error) {
                setThemeError(error instanceof Error ? error.message : String(error));
            }
        })();
    };

    const saveDraft = () => {
        if (!editing || !subjects) return;
        const { id, draft } = editing;
        const fields = {
            name: draft.name.trim() || t("subjects.untitled"),
            kind: draft.kind,
            folder: draft.folder,
            profile: { appearance: draft.appearance, outfit: draft.outfit, personality: draft.personality },
            tags: draft.tagsText.split(/[,，]/),
            lockImages: draft.lockImages,
        };
        mutate(id ? updateSubject(subjects, id, fields) : [createSubject(fields), ...subjects]);
        setEditing(null);
        setPicking(false);
    };

    const toggleAsset = (asset: ImageAsset) => {
        if (!editing) return;
        const exists = editing.draft.lockImages.some((image) => image.assetId === asset.id);
        const lockImages = exists
            ? editing.draft.lockImages.filter((image) => image.assetId !== asset.id)
            : [...editing.draft.lockImages, { assetId: asset.id, storageKey: asset.data.storageKey, url: asset.data.dataUrl }];
        setEditing({ ...editing, draft: { ...editing.draft, lockImages } });
    };

    /* 角色工作室（D2）：在主体库之上给 character 主体的生产视图——设定三段 + 视图槽位 +
       一致性检查 + 一键落画布。草稿与通用编辑表单同 Draft 形状，保存走同一写路径（kind 固定 character）。 */
    const studioSubject = useMemo<Subject | null>(() => {
        if (!studio) return null;
        const { draft } = studio;
        return {
            id: studio.id ?? "draft",
            name: draft.name.trim() || t("subjects.untitled"),
            kind: "character",
            folder: draft.folder.trim() || undefined,
            profile: { appearance: draft.appearance, outfit: draft.outfit, personality: draft.personality },
            lockImages: draft.lockImages,
            tags: draft.tagsText.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
            createdAt: "",
            updatedAt: "",
        };
    }, [studio, t]);

    const studioUsage = useMemo(() => (studioSubject ? summarizeCharacterUsage(studioSubject, projects) : null), [studioSubject, projects]);
    const studioSlotGroups = useMemo(() => (studio ? groupLockImagesBySlot(studio.draft.lockImages) : null), [studio]);

    const saveStudio = () => {
        if (!studio || !subjects || !studioSubject) return;
        const fields = { name: studioSubject.name, kind: "character" as SubjectKind, folder: studio.draft.folder, profile: studioSubject.profile, tags: studioSubject.tags, lockImages: studioSubject.lockImages };
        mutate(studio.id ? updateSubject(subjects, studio.id, fields) : [createSubject(fields), ...subjects]);
        setStudio(null);
        setPicking(false);
    };

    const toggleStudioAsset = (asset: ImageAsset) => {
        if (!studio) return;
        const exists = studio.draft.lockImages.some((image) => image.assetId === asset.id);
        const lockImages = exists
            ? studio.draft.lockImages.filter((image) => image.assetId !== asset.id)
            : [...studio.draft.lockImages, { assetId: asset.id, storageKey: asset.data.storageKey, url: asset.data.dataUrl }];
        setStudio({ ...studio, draft: { ...studio.draft, lockImages } });
    };

    const lockThumb = (image: SubjectLockImage) => {
        const asset = image.assetId ? imageAssets.find((item) => item.id === image.assetId) : undefined;
        return asset ? assetCoverUrl(asset) : image.url || "";
    };

    const smartDescribeRow = (name: string) => (
        <span className="flex items-center gap-1.5">
            <button
                type="button"
                data-smart-describe
                className={flatButton}
                disabled={!agentConnected || !name.trim()}
                style={!agentConnected || !name.trim() ? { color: theme.node.faint } : undefined}
                title={agentConnected ? t("subjects.smartDescribeHint") : t("subjects.smartDescribeNeedAgent")}
                onClick={() => {
                    setAgentState({ prompt: t("subjects.smartDescribePrompt", { name: name.trim() }) });
                    openAgentPanel();
                }}
            >
                <Sparkles className="size-3.5" />
                {t("subjects.smartDescribe")}
            </button>
            {!agentConnected ? (
                <span className="text-[11px]" style={{ color: theme.node.faint }}>
                    {t("subjects.smartDescribeNeedAgent")}
                </span>
            ) : null}
        </span>
    );

    if (!open) return null;

    return (
        <div className={`absolute left-[60px] top-[52px] z-40 flex max-h-[70vh] flex-col rounded-xl border shadow-xl backdrop-blur ${studio ? "w-[26rem]" : "w-80"}`} style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} {...stop}>
            <div className="flex items-center justify-between px-3 pb-1 pt-2.5">
                <span className="flex items-center gap-1.5 text-xs font-medium">
                    <Users className="size-3.5" />
                    {t("subjects.title")}
                </span>
                <span className="flex items-center">
                    {!corrupt && !editing && !studio ? (
                        <>
                            <button type="button" className={flatButton} onClick={() => setStudio({ id: null, draft: { ...emptyDraft(), kind: "character" } })}>
                                <UserPlus className="size-3.5" />
                                {t("subjects.newCharacter")}
                            </button>
                            <span className="relative">
                                <button type="button" className={flatButton} aria-haspopup="menu" aria-expanded={newMenuOpen} onClick={() => setNewMenuOpen((value) => !value)}>
                                    <Plus className="size-3.5" />
                                    {t("subjects.add")}
                                    <ChevronDown className="size-3" />
                                </button>
                                {newMenuOpen ? (
                                    <span role="menu" aria-label={t("subjects.newInFolder")} className="absolute right-0 top-full z-10 mt-1 flex w-52 flex-col rounded-lg border py-1 shadow-lg" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }}>
                                        <span className="px-2.5 pb-1 pt-1.5 text-[10px] font-medium" style={{ color: theme.node.muted }}>
                                            {t("subjects.newInFolder")}
                                        </span>
                                        <button
                                            type="button"
                                            role="menuitem"
                                            className="flex items-center gap-1.5 px-2.5 py-1 text-left text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                                            onClick={() => {
                                                setNewMenuOpen(false);
                                                setEditing({ id: null, draft: emptyDraft() });
                                            }}
                                        >
                                            <Folder className="size-3.5 shrink-0" />
                                            <span className="min-w-0 flex-1 truncate">{t("subjects.uncategorized")}</span>
                                            <span className="shrink-0 rounded-full border px-1 text-[10px]" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                                {uncategorizedCount}
                                            </span>
                                        </button>
                                        {folders.map((folder) => (
                                            <button
                                                key={folder.path}
                                                type="button"
                                                role="menuitem"
                                                className="flex items-center gap-1.5 py-1 pr-2.5 text-left text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                                                style={{ paddingLeft: `${10 + folder.depth * 12}px` }}
                                                title={folder.path}
                                                aria-label={t("subjects.folderBadge", { name: folder.path, count: folder.count })}
                                                onClick={() => {
                                                    setNewMenuOpen(false);
                                                    setEditing({ id: null, draft: emptyDraft(folder.path) });
                                                }}
                                            >
                                                <Folder className="size-3.5 shrink-0" />
                                                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                                                <span className="shrink-0 rounded-full border px-1 text-[10px]" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                                    {folder.count}
                                                </span>
                                            </button>
                                        ))}
                                        <button
                                            type="button"
                                            role="menuitem"
                                            className="flex items-center gap-1.5 border-t px-2.5 py-1 text-left text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                                            style={{ borderColor: theme.node.stroke }}
                                            onClick={() => {
                                                setNewMenuOpen(false);
                                                setEditing({ id: null, draft: emptyDraft() });
                                            }}
                                        >
                                            <Plus className="size-3.5 shrink-0" />
                                            {t("subjects.newFolder")}
                                        </button>
                                    </span>
                                ) : null}
                            </span>
                        </>
                    ) : null}
                    <button type="button" className={flatButton} onClick={onClose} aria-label={t("subjects.title")}>
                        <X className="size-3.5" />
                    </button>
                </span>
            </div>

            <div data-agent-status={agentConnected ? "connected" : agentEnabled ? "connecting" : "off"} className="flex items-center gap-1.5 px-3 pb-1 text-[11px]" style={{ color: theme.node.muted }}>
                <span className="size-1.5 rounded-full" style={{ background: agentConnected ? "#16a34a" : agentEnabled ? "#d97706" : theme.node.faint }} />
                {t(agentConnected ? "subjects.agentConnected" : agentEnabled ? "subjects.agentConnecting" : "subjects.agentOff")}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
                {corrupt ? (
                    <p className="rounded-md px-2 py-1.5 text-[11px] leading-relaxed" style={{ color: theme.error.strong }}>
                        {t("subjects.corrupt")}
                    </p>
                ) : null}

                {/* 「从主题新建场景」入口（M1）：文案走 subjects.createFromTheme。 */}
                {!corrupt && !editing && !studio && subjects !== null && sceneThemes.length ? (
                    <div className="pt-1">
                        <select className={inputClass} style={inputStyle} value="" aria-label={t("subjects.createFromTheme")} onChange={(event) => createFromTheme(event.target.value)}>
                            <option value="">{t("subjects.createFromTheme")}</option>
                            {sceneThemes.map((theme) => (
                                <option key={theme.id} value={theme.id}>
                                    {theme.name}
                                </option>
                            ))}
                        </select>
                    </div>
                ) : null}
                {themeError ? (
                    <p className="rounded-md px-2 py-1.5 text-[11px] leading-relaxed" style={{ color: theme.error.strong }}>
                        {themeError}
                    </p>
                ) : null}

                <datalist id="subject-folder-options">
                    {folders.map((folder) => (
                        <option key={folder.path} value={folder.path} />
                    ))}
                </datalist>

                {subjects === null ? (
                    <p className="px-1 py-2 text-[11px]" style={{ color: theme.node.muted }}>
                        {t("subjects.loading")}
                    </p>
                ) : studio && studioSubject && studioSlotGroups ? (
                    <div className="flex flex-col gap-2 pt-1">
                        <span className="flex items-center gap-1.5">
                            <button
                                type="button"
                                className={flatButton}
                                onClick={() => {
                                    setStudio(null);
                                    setPicking(false);
                                }}
                            >
                                <ArrowLeft className="size-3.5" />
                                {t("subjects.studio.back")}
                            </button>
                            <span className="text-xs font-medium">{t("subjects.studio.title")}</span>
                        </span>
                        <input className={inputClass} style={inputStyle} value={studio.draft.name} placeholder={t("subjects.namePlaceholder")} aria-label={t("subjects.name")} onChange={(event) => setStudio({ ...studio, draft: { ...studio.draft, name: event.target.value } })} />
                        {smartDescribeRow(studio.draft.name)}
                        {(
                            [
                                ["appearance", "subjects.appearance", "subjects.appearancePlaceholder"],
                                ["outfit", "subjects.outfit", "subjects.outfitPlaceholder"],
                                ["personality", "subjects.personality", "subjects.personalityPlaceholder"],
                            ] as const
                        ).map(([field, labelKey, placeholderKey]) => (
                            <label key={field} className="flex flex-col gap-0.5 text-[11px]" style={{ color: theme.node.muted }}>
                                {t(labelKey)}
                                <textarea className={`${inputClass} min-h-12 resize-y`} style={inputStyle} value={studio.draft[field]} placeholder={t(placeholderKey)} onChange={(event) => setStudio({ ...studio, draft: { ...studio.draft, [field]: event.target.value } })} />
                            </label>
                        ))}
                        <input className={inputClass} style={inputStyle} value={studio.draft.tagsText} placeholder={t("subjects.tagsPlaceholder")} aria-label={t("subjects.tags")} onChange={(event) => setStudio({ ...studio, draft: { ...studio.draft, tagsText: event.target.value } })} />
                        <input className={inputClass} style={inputStyle} value={studio.draft.folder} placeholder={t("subjects.folderPlaceholder")} aria-label={t("subjects.folder")} list="subject-folder-options" onChange={(event) => setStudio({ ...studio, draft: { ...studio.draft, folder: event.target.value } })} />

                        <div className="flex flex-col gap-1.5">
                            <span className="flex items-center justify-between text-[11px]" style={{ color: theme.node.muted }}>
                                {t("subjects.studio.slots")}
                                <button type="button" className={flatButton} onClick={() => setPicking((value) => !value)}>
                                    <ImagePlus className="size-3.5" />
                                    {t("subjects.addFromAssets")}
                                </button>
                            </span>
                            <p className="text-[11px] leading-relaxed" style={{ color: theme.node.faint }}>
                                {t("subjects.studio.slotHint")}
                            </p>
                            {CHARACTER_VIEW_SLOTS.map(({ id: slotId }) => {
                                const items = studioSlotGroups[slotId];
                                if (!items.length) return null;
                                return (
                                    <div key={slotId} className="flex flex-col gap-1">
                                        <span className="text-[11px] font-medium" style={{ color: theme.node.muted }}>
                                            {t(`subjects.studio.slot.${slotId}`)} · {items.length}
                                        </span>
                                        {items.map(({ image, index }) => (
                                            <div key={`${image.assetId ?? image.storageKey}-${index}`} className="flex items-center gap-2">
                                                {lockThumb(image) ? <img src={lockThumb(image)} alt="" className="size-8 rounded object-cover" /> : null}
                                                <select
                                                    className={`${inputClass} flex-1`}
                                                    style={inputStyle}
                                                    value={slotId}
                                                    aria-label={t("subjects.studio.slots")}
                                                    onChange={(event) => setStudio({ ...studio, draft: { ...studio.draft, lockImages: setLockImageSlot(studio.draft.lockImages, index, event.target.value as CharacterViewSlotId) } })}
                                                >
                                                    {CHARACTER_VIEW_SLOTS.map(({ id: optionId }) => (
                                                        <option key={optionId} value={optionId}>
                                                            {t(`subjects.studio.slot.${optionId}`)}
                                                        </option>
                                                    ))}
                                                </select>
                                                <button type="button" className={flatButton} aria-label={t("subjects.removeImage")} onClick={() => setStudio({ ...studio, draft: { ...studio.draft, lockImages: studio.draft.lockImages.filter((_, i) => i !== index) } })}>
                                                    <X className="size-3.5" />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                );
                            })}
                            {!studio.draft.lockImages.length ? (
                                <p className="text-[11px]" style={{ color: theme.node.faint }}>
                                    {t("subjects.lockImagesEmpty")}
                                </p>
                            ) : null}
                            {picking ? (
                                imageAssets.length ? (
                                    <div className="grid grid-cols-4 gap-1.5">
                                        {imageAssets.map((asset) => {
                                            const selected = studio.draft.lockImages.some((image) => image.assetId === asset.id);
                                            return (
                                                <button
                                                    key={asset.id}
                                                    type="button"
                                                    className="overflow-hidden rounded-md border"
                                                    style={{ borderColor: selected ? theme.node.activeStroke : theme.node.stroke, opacity: selected ? 1 : 0.75 }}
                                                    onClick={() => toggleStudioAsset(asset)}
                                                    aria-label={asset.title}
                                                >
                                                    <img src={assetCoverUrl(asset)} alt={asset.title} className="aspect-square w-full object-cover" />
                                                </button>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <p className="text-[11px]" style={{ color: theme.node.faint }}>
                                        {t("subjects.noImageAssets")}
                                    </p>
                                )
                            ) : null}
                        </div>

                        {studioUsage ? (
                            <div className="flex flex-col gap-1 border-t pt-2" style={{ borderColor: theme.node.stroke }}>
                                <span className="text-[11px] font-medium" style={{ color: theme.node.muted }}>
                                    {t("subjects.studio.usage")}
                                </span>
                                <p className="text-[11px] leading-relaxed" style={{ color: theme.node.faint }}>
                                    {t("subjects.studio.usageScope")}
                                </p>
                                {studioUsage.projects.length ? (
                                    <>
                                        <p className="text-[11px]" style={{ color: theme.node.muted }}>
                                            {t("subjects.studio.usageAnchor", { count: studioUsage.totals.anchor })} · {t("subjects.studio.usageReference", { count: studioUsage.totals.reference })} · {t("subjects.studio.usageOwned", { count: studioUsage.totals.owned })} · {t("subjects.studio.usageDownstream", { count: studioUsage.totals.downstream })}
                                        </p>
                                        {studioUsage.projects.map((project) => (
                                            <p key={project.projectId} className="truncate text-[11px]" style={{ color: theme.node.muted }}>
                                                {project.projectTitle}：{t("subjects.studio.usageAnchor", { count: project.anchors.length })} · {t("subjects.studio.usageReference", { count: project.referenceUses.length })} · {t("subjects.studio.usageOwned", { count: project.ownedResults.length })} · {t("subjects.studio.usageDownstream", { count: project.downstream.length })}
                                            </p>
                                        ))}
                                    </>
                                ) : (
                                    <p className="text-[11px]" style={{ color: theme.node.faint }}>
                                        {t("subjects.studio.usageEmpty")}
                                    </p>
                                )}
                            </div>
                        ) : null}

                        {onDeriveCharacterSheet ? (
                            <div className="flex flex-col gap-1 border-t pt-2" style={{ borderColor: theme.node.stroke }}>
                                <span className="text-[11px] font-medium" style={{ color: theme.node.muted }}>
                                    {t("subjects.studio.sheetTitle")}
                                </span>
                                <p className="text-[11px] leading-relaxed" style={{ color: theme.node.faint }}>
                                    {t("subjects.studio.sheetHint")}
                                </p>
                                <div className="flex items-center gap-1">
                                    {(
                                        [
                                            ["expression", LayoutGrid, "subjects.studio.sheetExpression"],
                                            ["turnaround", PersonStanding, "subjects.studio.sheetTurnaround"],
                                        ] as const
                                    ).map(([kind, Icon, labelKey]) => {
                                        const hasUsableImage = studioSubject.lockImages.some((image) => image.url || image.storageKey);
                                        return (
                                            <button
                                                key={kind}
                                                type="button"
                                                className={flatButton}
                                                disabled={!hasUsableImage}
                                                style={!hasUsableImage ? { color: theme.node.faint } : undefined}
                                                title={hasUsableImage ? undefined : t("subjects.studio.sheetNeedImage")}
                                                onClick={() => onDeriveCharacterSheet(studioSubject, kind)}
                                            >
                                                <Icon className="size-3.5" />
                                                {t(labelKey)}
                                            </button>
                                        );
                                    })}
                                </div>
                                {!sheetChannelReady ? (
                                    <p className="text-[11px] leading-relaxed" style={{ color: theme.error.text }}>
                                        {t("subjects.studio.sheetChannelHint")}
                                    </p>
                                ) : null}
                            </div>
                        ) : null}

                        <div className="flex items-center justify-end gap-1 pt-1">
                            {onDeployCharacter ? (
                                <button
                                    type="button"
                                    className={flatButton}
                                    disabled={!studioSubject.lockImages.some((image) => image.url || image.storageKey)}
                                    style={!studioSubject.lockImages.some((image) => image.url || image.storageKey) ? { color: theme.node.faint } : undefined}
                                    title={t("subjects.studio.deployNeedImage")}
                                    onClick={() => onDeployCharacter(studioSubject)}
                                >
                                    <Rocket className="size-3.5" />
                                    {t("subjects.studio.deploy")}
                                </button>
                            ) : null}
                            <button
                                type="button"
                                className={flatButton}
                                onClick={() => {
                                    setStudio(null);
                                    setPicking(false);
                                }}
                            >
                                {t("subjects.cancel")}
                            </button>
                            <button type="button" className={`${flatButton} font-medium`} style={{ background: theme.toolbar.activeBg, color: theme.toolbar.activeText }} onClick={saveStudio}>
                                {t("subjects.save")}
                            </button>
                        </div>
                    </div>
                ) : editing ? (
                    <div className="flex flex-col gap-2 pt-1">
                        <input className={inputClass} style={inputStyle} value={editing.draft.name} placeholder={t("subjects.namePlaceholder")} aria-label={t("subjects.name")} onChange={(event) => setEditing({ ...editing, draft: { ...editing.draft, name: event.target.value } })} />
                        {smartDescribeRow(editing.draft.name)}
                        <select className={inputClass} style={inputStyle} value={editing.draft.kind} aria-label={t("subjects.kindLabel")} onChange={(event) => setEditing({ ...editing, draft: { ...editing.draft, kind: event.target.value as SubjectKind } })}>
                            {SUBJECT_KINDS.map((kind) => (
                                <option key={kind} value={kind}>
                                    {t(`subjects.kind.${kind}`)}
                                </option>
                            ))}
                        </select>
                        {(
                            [
                                ["appearance", "subjects.appearance", "subjects.appearancePlaceholder"],
                                ["outfit", "subjects.outfit", "subjects.outfitPlaceholder"],
                                ["personality", "subjects.personality", "subjects.personalityPlaceholder"],
                            ] as const
                        ).map(([field, labelKey, placeholderKey]) => (
                            <label key={field} className="flex flex-col gap-0.5 text-[11px]" style={{ color: theme.node.muted }}>
                                {t(labelKey)}
                                <textarea className={`${inputClass} min-h-12 resize-y`} style={inputStyle} value={editing.draft[field]} placeholder={t(placeholderKey)} onChange={(event) => setEditing({ ...editing, draft: { ...editing.draft, [field]: event.target.value } })} />
                            </label>
                        ))}
                        <input className={inputClass} style={inputStyle} value={editing.draft.tagsText} placeholder={t("subjects.tagsPlaceholder")} aria-label={t("subjects.tags")} onChange={(event) => setEditing({ ...editing, draft: { ...editing.draft, tagsText: event.target.value } })} />
                        <input className={inputClass} style={inputStyle} value={editing.draft.folder} placeholder={t("subjects.folderPlaceholder")} aria-label={t("subjects.folder")} list="subject-folder-options" onChange={(event) => setEditing({ ...editing, draft: { ...editing.draft, folder: event.target.value } })} />

                        <div className="flex flex-col gap-1.5">
                            <span className="flex items-center justify-between text-[11px]" style={{ color: theme.node.muted }}>
                                {t("subjects.lockImages")}
                                <button type="button" className={flatButton} onClick={() => setPicking((value) => !value)}>
                                    <ImagePlus className="size-3.5" />
                                    {t("subjects.addFromAssets")}
                                </button>
                            </span>
                            {editing.draft.lockImages.length ? (
                                <div className="flex flex-col gap-1">
                                    {editing.draft.lockImages.map((image, index) => (
                                        <div key={`${image.assetId ?? image.storageKey}-${index}`} className="flex items-center gap-2">
                                            {lockThumb(image) ? <img src={lockThumb(image)} alt="" className="size-8 rounded object-cover" /> : null}
                                            <input
                                                className={`${inputClass} flex-1`}
                                                style={inputStyle}
                                                value={image.role ?? ""}
                                                placeholder={t("subjects.rolePlaceholder")}
                                                aria-label={t("subjects.lockImages")}
                                                onChange={(event) =>
                                                    setEditing({ ...editing, draft: { ...editing.draft, lockImages: editing.draft.lockImages.map((item, i) => (i === index ? { ...item, role: event.target.value || undefined } : item)) } })
                                                }
                                            />
                                            <button type="button" className={flatButton} aria-label={t("subjects.removeImage")} onClick={() => setEditing({ ...editing, draft: { ...editing.draft, lockImages: editing.draft.lockImages.filter((_, i) => i !== index) } })}>
                                                <X className="size-3.5" />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <p className="text-[11px]" style={{ color: theme.node.faint }}>
                                    {t("subjects.lockImagesEmpty")}
                                </p>
                            )}
                            {picking ? (
                                imageAssets.length ? (
                                    <div className="grid grid-cols-4 gap-1.5">
                                        {imageAssets.map((asset) => {
                                            const selected = editing.draft.lockImages.some((image) => image.assetId === asset.id);
                                            return (
                                                <button
                                                    key={asset.id}
                                                    type="button"
                                                    className="overflow-hidden rounded-md border"
                                                    style={{ borderColor: selected ? theme.node.activeStroke : theme.node.stroke, opacity: selected ? 1 : 0.75 }}
                                                    onClick={() => toggleAsset(asset)}
                                                    aria-label={asset.title}
                                                >
                                                    <img src={assetCoverUrl(asset)} alt={asset.title} className="aspect-square w-full object-cover" />
                                                </button>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <p className="text-[11px]" style={{ color: theme.node.faint }}>
                                        {t("subjects.noImageAssets")}
                                    </p>
                                )
                            ) : null}
                        </div>

                        <div className="flex justify-end gap-1 pt-1">
                            <button
                                type="button"
                                className={flatButton}
                                onClick={() => {
                                    setEditing(null);
                                    setPicking(false);
                                }}
                            >
                                {t("subjects.cancel")}
                            </button>
                            <button type="button" className={`${flatButton} font-medium`} style={{ background: theme.toolbar.activeBg, color: theme.toolbar.activeText }} onClick={saveDraft}>
                                {t("subjects.save")}
                            </button>
                        </div>
                    </div>
                ) : subjects.length ? (
                    <div className="flex flex-col gap-1 pt-1">
                        {folders.length ? (
                            <div className="flex flex-wrap items-center gap-1 pb-1" role="group" aria-label={t("subjects.folder")}>
                                <button
                                    type="button"
                                    className={flatButton}
                                    style={folderFilter === "all" ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : undefined}
                                    onClick={() => setFolderFilter("all")}
                                >
                                    {t("common.all")}
                                    <span className="rounded-full border px-1 text-[10px]" style={{ borderColor: theme.node.stroke }}>
                                        {subjects.length}
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    className={flatButton}
                                    style={folderFilter === "" ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : undefined}
                                    onClick={() => setFolderFilter("")}
                                >
                                    <Folder className="size-3" />
                                    {t("subjects.uncategorized")}
                                    <span className="rounded-full border px-1 text-[10px]" style={{ borderColor: theme.node.stroke }}>
                                        {uncategorizedCount}
                                    </span>
                                </button>
                                {folders.map((folder) => (
                                    <button
                                        key={folder.path}
                                        type="button"
                                        className={flatButton}
                                        style={{
                                            marginLeft: `${folder.depth * 10}px`,
                                            ...(folderFilter === folder.path ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : {}),
                                        }}
                                        title={folder.path}
                                        aria-label={t("subjects.folderBadge", { name: folder.path, count: folder.count })}
                                        onClick={() => setFolderFilter(folderFilter === folder.path ? "all" : folder.path)}
                                    >
                                        <Folder className="size-3" />
                                        {folder.name}
                                        <span className="rounded-full border px-1 text-[10px]" style={{ borderColor: theme.node.stroke }}>
                                            {folder.count}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        ) : null}
                        {visibleSubjects.length ? (
                    <ul className="flex flex-col gap-1">
                        {visibleSubjects.map((subject) => (
                            <li key={subject.id} className="rounded-lg border px-2 py-1.5" style={{ borderColor: theme.node.stroke }}>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="min-w-0 truncate text-xs font-medium">
                                        {subject.name}
                                        <span className="ml-1.5 font-normal" style={{ color: theme.node.muted }}>
                                            {t(`subjects.kind.${subject.kind}`)}
                                        </span>
                                    </span>
                                    <span className="flex shrink-0 items-center">
                                        {subject.kind === "character" && !corrupt ? (
                                            <button type="button" className={flatButton} onClick={() => setStudio({ id: subject.id, draft: draftOf(subject) })}>
                                                <Clapperboard className="size-3.5" />
                                                {t("subjects.openStudio")}
                                            </button>
                                        ) : null}
                                        {onUseSubject ? (
                                            <button type="button" className={flatButton} onClick={() => onUseSubject(subject, subjectReferenceList(subject))}>
                                                <Sparkles className="size-3.5" />
                                                {t("subjects.use")}
                                            </button>
                                        ) : null}
                                        {!corrupt ? (
                                            <>
                                                <button type="button" className={flatButton} aria-label={t("subjects.edit")} onClick={() => setEditing({ id: subject.id, draft: draftOf(subject) })}>
                                                    <Pencil className="size-3.5" />
                                                </button>
                                                <button
                                                    type="button"
                                                    className={flatButton}
                                                    style={confirmDeleteId === subject.id ? { color: theme.error.strong } : undefined}
                                                    onClick={() => {
                                                        if (confirmDeleteId === subject.id) {
                                                            mutate(removeSubject(subjects, subject.id));
                                                            setConfirmDeleteId(null);
                                                        } else {
                                                            setConfirmDeleteId(subject.id);
                                                        }
                                                    }}
                                                >
                                                    <Trash2 className="size-3.5" />
                                                    {confirmDeleteId === subject.id ? t("subjects.confirmDelete") : null}
                                                </button>
                                            </>
                                        ) : null}
                                    </span>
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px]" style={{ color: theme.node.muted }}>
                                    <span>{t("subjects.lockCount", { count: subject.lockImages.length })}</span>
                                    {subject.folder ? (
                                        <span className="flex items-center gap-0.5 rounded border px-1" style={{ borderColor: theme.node.stroke }} title={subject.folder}>
                                            <Folder className="size-3" />
                                            {subject.folder}
                                        </span>
                                    ) : null}
                                    {subject.tags.map((tag) => (
                                        <span key={tag} className="rounded border px-1" style={{ borderColor: theme.node.stroke }}>
                                            {tag}
                                        </span>
                                    ))}
                                </div>
                                {subject.lockImages.length ? (
                                    <div className="mt-1 flex gap-1">
                                        {subject.lockImages.slice(0, 6).map((image, index) =>
                                            lockThumb(image) ? <img key={index} src={lockThumb(image)} alt={image.role ?? ""} className="size-8 rounded object-cover" /> : null,
                                        )}
                                    </div>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                        ) : (
                            <p className="px-1 py-2 text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                                {t("subjects.folderEmpty")}
                            </p>
                        )}
                    </div>
                ) : (
                    <p className="px-1 py-2 text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                        {t("subjects.empty")}
                    </p>
                )}
            </div>
        </div>
    );
}
