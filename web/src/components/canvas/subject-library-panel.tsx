import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ArrowLeft, ChevronDown, Clapperboard, ImagePlus, Pencil, Plus, Rocket, Sparkles, Trash2, UserPlus, Users, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { CHARACTER_VIEW_SLOTS, groupLockImagesBySlot, setLockImageSlot, summarizeCharacterUsage, type CharacterViewSlotId } from "@/lib/canvas/character-studio";
import {
    createSubject,
    createSubjectFromTheme,
    loadAvailableSceneThemes,
    loadSubjectLibrary,
    removeSubject,
    saveSubjectLibrary,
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

type SubjectLibraryPanelProps = {
    /** 点「用于生成」时把主体与拼好的参考图引用清单交出去，集成方决定落点（建参考节点/喂给生成面板）。缺省不渲染该按钮。 */
    onUseSubject?: (subject: Subject, references: SubjectReference[]) => void;
    /** 角色工作室「一键落画布」：把角色（按当前编辑态组装）交出去成套落画布。缺省不渲染该按钮。 */
    onDeployCharacter?: (subject: Subject) => void;
    /** 可选：覆盖浮层定位（默认右上；同屏与其他面板共存时由挂载方错开）。 */
    style?: CSSProperties;
};

type Draft = {
    name: string;
    kind: SubjectKind;
    appearance: string;
    outfit: string;
    personality: string;
    tagsText: string;
    lockImages: SubjectLockImage[];
};

const emptyDraft = (): Draft => ({ name: "", kind: "character", appearance: "", outfit: "", personality: "", tagsText: "", lockImages: [] });

const draftOf = (subject: Subject): Draft => ({
    name: subject.name,
    kind: subject.kind,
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
export function SubjectLibraryPanel({ onUseSubject, onDeployCharacter, style }: SubjectLibraryPanelProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const assets = useAssetStore((state) => state.assets);
    const projects = useCanvasStore((state) => state.projects);
    const [collapsed, setCollapsed] = useState(false);
    const [subjects, setSubjects] = useState<Subject[] | null>(null);
    const [corrupt, setCorrupt] = useState(false);
    const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
    const [studio, setStudio] = useState<{ id: string | null; draft: Draft } | null>(null);
    const [picking, setPicking] = useState(false);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [sceneThemes, setSceneThemes] = useState<SceneThemeLike[]>([]);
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
        const fields = { name: studioSubject.name, kind: "character" as SubjectKind, profile: studioSubject.profile, tags: studioSubject.tags, lockImages: studioSubject.lockImages };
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

    if (collapsed) {
        return (
            <div className="absolute right-4 top-[76px] z-40" style={style} {...stop}>
                <button
                    type="button"
                    className="flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs shadow-lg backdrop-blur transition hover:opacity-80"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={() => setCollapsed(false)}
                    aria-label={t("subjects.expand")}
                >
                    <Users className="size-3.5" />
                    {t("subjects.title")}
                    <ChevronDown className="size-3.5" style={{ color: theme.node.muted }} />
                </button>
            </div>
        );
    }

    return (
        <div className={`absolute right-4 top-[76px] z-40 flex max-h-[70vh] flex-col rounded-xl border shadow-xl backdrop-blur ${studio ? "w-[26rem]" : "w-80"}`} style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, ...style }} {...stop}>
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
                            <button type="button" className={flatButton} onClick={() => setEditing({ id: null, draft: emptyDraft() })}>
                                <Plus className="size-3.5" />
                                {t("subjects.add")}
                            </button>
                        </>
                    ) : null}
                    <button type="button" className={flatButton} onClick={() => setCollapsed(true)} aria-label={t("subjects.title")}>
                        <ChevronDown className="size-3.5 rotate-180" />
                    </button>
                </span>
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
                    <ul className="flex flex-col gap-1 pt-1">
                        {subjects.map((subject) => (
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
                        {t("subjects.empty")}
                    </p>
                )}
            </div>
        </div>
    );
}
