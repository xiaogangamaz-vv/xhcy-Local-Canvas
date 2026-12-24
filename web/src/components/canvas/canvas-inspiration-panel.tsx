import { useEffect, useMemo, useState } from "react";
import { App, Spin, Tooltip } from "antd";
import { Lightbulb, LayoutTemplate, Palette, Search, Sparkles, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PromptCard } from "@/components/prompts/prompt-card";
import { usePromptList } from "@/components/prompts/use-prompt-list";
import { EMPTY_CANVAS_TEMPLATE_IDS, type EmptyCanvasTemplateId } from "@/lib/canvas/empty-canvas-templates";
import { isInspirationFillTarget, type InspirationApplyRequest, type InspirationCategory, type InspirationItem, type InspirationLanding } from "@/lib/canvas/inspiration";
import { loadStyleTemplates, type StyleTemplate } from "@/lib/canvas/lane-a-image-tools";
import { STYLE_CHIPS, styleChipFragment } from "@/lib/canvas/style-chips";
import { STYLE_GRADING_PRESETS } from "@/lib/canvas/style-palette";
import { canvasThemes } from "@/lib/canvas-theme";
import { ALL_PROMPTS_OPTION } from "@/services/api/prompts";
import { useCanvasChromeStore } from "@/stores/use-canvas-chrome-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

type CategoryFilter = "all" | InspirationCategory;

const CATEGORY_TABS: Array<{ value: CategoryFilter; labelKey: string; labelDefault: string }> = [
    { value: "all", labelKey: "canvas.inspiration.tabAll", labelDefault: "全部" },
    { value: "prompt", labelKey: "canvas.inspiration.tabPrompt", labelDefault: "提示词" },
    { value: "style", labelKey: "canvas.inspiration.tabStyle", labelDefault: "风格" },
    { value: "template", labelKey: "canvas.inspiration.tabTemplate", labelDefault: "模板" },
];

/**
 * 灵感面板（UI 换新泳道 C）：灯泡入口展开，提示词/风格/模板卡片网格可筛选，
 * 点选按落点切换填入选中节点或新建文本节点带连线，Esc/遮罩/关闭按钮关闭。
 *
 * 数据全部来自既有来源，不编造素材：
 * - 提示词：既有提示词库 usePromptList（与提示词库弹窗同源，含封面/标签/分页）；
 * - 风格：STYLE_CHIPS 风格/特效芯片 + STYLE_GRADING_PRESETS 调色预设 + 用户自定义风格模板；
 * - 模板：EMPTY_CANVAS_TEMPLATE_IDS 空画布连线模板（插入节点组，不走落点切换，不自动生成）。
 *
 * 触发接口约定（供泳道 A 壳层顶栏集成）：本组件内联渲染灯泡胶囊触发按钮（不自带定位），
 * 父级摆放即可；面板本体 fixed 浮层。宿主需传 selectedNode（单选节点或 null）、
 * onApply（落点执行，返回 ok/message，成功后面板自动关闭）、onInsertTemplate（模板插入）。
 */
export function CanvasInspirationPanel({
    selectedNode,
    onApply,
    onInsertTemplate,
}: {
    selectedNode: CanvasNodeData | null;
    onApply: (request: InspirationApplyRequest) => { ok: boolean; message: string };
    onInsertTemplate: (templateId: EmptyCanvasTemplateId) => void;
}) {
    const { t, i18n } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    // 开关走面板互斥总线（批1）：打开灵感关其他浮层/时间线，空画布/命令面板也能召唤。
    const open = useCanvasChromeStore((state) => state.inspirationOpen);
    const toggleInspiration = useCanvasChromeStore((state) => state.toggleInspiration);
    const closeInspiration = useCanvasChromeStore((state) => state.closeInspiration);
    const [category, setCategory] = useState<CategoryFilter>("all");
    const [landing, setLanding] = useState<InspirationLanding>("new-node");
    const [keyword, setKeyword] = useState("");
    const [customTemplates, setCustomTemplates] = useState<StyleTemplate[]>([]);
    const [customTemplatesError, setCustomTemplatesError] = useState("");
    const fillEligible = isInspirationFillTarget(selectedNode);
    const locale = i18n.language.toLowerCase().startsWith("en") ? "en" : "zh";

    const showPrompts = category === "all" || category === "prompt";
    const showStyles = category === "all" || category === "style";
    const showTemplates = category === "all" || category === "template";
    const { query, items: promptItems } = usePromptList({ keyword, tags: [], category: ALL_PROMPTS_OPTION, enabled: open && showPrompts });

    // 打开时按当前选中决定默认落点：有可填入节点默认填入，否则新建文本节点。
    useEffect(() => {
        if (open) setLanding(fillEligible ? "fill" : "new-node");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    // 自定义风格模板每次打开重读（用户可能刚在节点面板里存了新模板）；失败显形不静默。
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        loadStyleTemplates()
            .then((result) => {
                if (cancelled) return;
                setCustomTemplates(result.templates);
                setCustomTemplatesError(result.corrupt ? t("canvas.inspiration.customTemplatesCorrupt", { defaultValue: "自定义风格模板数据损坏，已只读保护，未覆盖原文" }) : "");
            })
            .catch((error) => {
                if (!cancelled) setCustomTemplatesError(t("canvas.inspiration.customTemplatesLoadFailed", { defaultValue: "自定义风格模板读取失败：{{error}}", error: error instanceof Error ? error.message : String(error) }));
            });
        return () => {
            cancelled = true;
        };
    }, [open, t]);

    useEffect(() => {
        if (open && query.isError) message.error(query.error instanceof Error ? query.error.message : t("prompts.loadFailed"));
    }, [message, open, query.error, query.isError, t]);

    // Esc 关闭（捕获阶段，免得画布快捷键先消费）；遮罩点击关闭见下方 mask onClick。
    useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            closeInspiration();
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [closeInspiration, open]);

    const styleItems = useMemo<Array<InspirationItem & { source: string }>>(() => {
        const chips = STYLE_CHIPS.map((chip) => ({
            id: `chip-${chip.id}`,
            category: "style" as const,
            title: locale === "en" ? chip.label.en : chip.label.zh,
            text: styleChipFragment(chip, locale),
            applyMode: "append" as const,
            source: chip.kind === "style" ? t("canvas.inspiration.sourceStylePreset", { defaultValue: "风格预设" }) : t("canvas.inspiration.sourceEffectPreset", { defaultValue: "特效预设" }),
        }));
        const grading = STYLE_GRADING_PRESETS.map((preset) => ({
            id: `grading-${preset.id}`,
            category: "style" as const,
            title: locale === "en" ? preset.name.en : preset.name.zh,
            text: locale === "en" ? preset.prompt.en : preset.prompt.zh,
            applyMode: "append" as const,
            source: t("canvas.inspiration.sourceGradingPreset", { defaultValue: "调色预设" }),
        }));
        const custom = customTemplates.map((template) => ({
            id: `custom-${template.id}`,
            category: "style" as const,
            title: template.name,
            text: template.prompt,
            applyMode: "append" as const,
            source: t("canvas.inspiration.sourceCustomTemplate", { defaultValue: "我的风格模板" }),
        }));
        const all = [...custom, ...chips, ...grading];
        const kw = keyword.trim().toLowerCase();
        return kw ? all.filter((item) => `${item.title} ${item.text}`.toLowerCase().includes(kw)) : all;
    }, [customTemplates, keyword, locale, t]);

    const templateCards = useMemo(() => {
        const kw = keyword.trim().toLowerCase();
        return EMPTY_CANVAS_TEMPLATE_IDS.map((id) => ({ id, title: t(`canvas.emptyTemplates.${id}.title`), description: t(`canvas.emptyTemplates.${id}.description`) })).filter(
            (card) => !kw || `${card.title} ${card.description}`.toLowerCase().includes(kw),
        );
    }, [keyword, t]);

    const applyItem = (item: InspirationItem) => {
        const result = onApply({ item, landing });
        if (result.ok) closeInspiration();
    };

    const cardClass = "group flex min-w-0 flex-col gap-1.5 rounded-xl border p-3 text-left transition hover:opacity-90";
    const cardStyle = { background: theme.toolbar.surface, borderColor: theme.toolbar.border, color: theme.node.text } as const;

    return (
        <>
            <Tooltip title={t("canvas.inspiration.tooltip", { defaultValue: "灵感：提示词 / 风格 / 模板" })}>
                <button
                    type="button"
                    aria-label={t("canvas.inspiration.open", { defaultValue: "打开灵感面板" })}
                    aria-pressed={open}
                    onClick={toggleInspiration}
                    className="relative flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium shadow-sm transition hover:opacity-90"
                    style={{ background: open ? theme.toolbar.activeBg : theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                >
                    <Lightbulb className="size-4" />
                    <span>{t("canvas.inspiration.title", { defaultValue: "灵感" })}</span>
                </button>
            </Tooltip>

            {open ? (
                <div className="fixed inset-0 z-[65]" data-canvas-shortcuts-ignore>
                    <button type="button" aria-label={t("canvas.inspiration.close", { defaultValue: "关闭灵感面板" })} className="absolute inset-0 h-full w-full cursor-default" style={{ background: "rgba(0,0,0,.28)" }} onClick={closeInspiration} />
                    <section
                        role="dialog"
                        aria-label={t("canvas.inspiration.panel", { defaultValue: "灵感面板" })}
                        data-canvas-no-zoom
                        onWheelCapture={(event) => event.stopPropagation()}
                        className="absolute left-1/2 top-[108px] flex -translate-x-1/2 max-h-[calc(100dvh-124px)] w-[min(760px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border"
                        style={{ background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text, boxShadow: theme.toolbar.surfaceShadow }}
                    >
                        <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3" style={{ borderColor: theme.node.stroke }}>
                            <span className="flex items-center gap-1.5 text-sm font-semibold">
                                <Sparkles className="size-4" />
                                {t("canvas.inspiration.title", { defaultValue: "灵感" })}
                            </span>
                            <nav className="flex items-center gap-1" aria-label={t("canvas.inspiration.filterLabel", { defaultValue: "灵感分类筛选" })}>
                                {CATEGORY_TABS.map((tab) => (
                                    <button
                                        key={tab.value}
                                        type="button"
                                        aria-pressed={category === tab.value}
                                        onClick={() => setCategory(tab.value)}
                                        className="rounded-full px-2.5 py-1 text-[12px] transition hover:bg-black/5 dark:hover:bg-white/10"
                                        style={category === tab.value ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText, fontWeight: 600 } : { color: theme.node.muted }}
                                    >
                                        {t(tab.labelKey, { defaultValue: tab.labelDefault })}
                                    </button>
                                ))}
                            </nav>
                            <label className="ml-auto flex min-w-[160px] flex-1 items-center gap-1.5 rounded-full border px-2.5 py-1 sm:max-w-[220px]" style={{ borderColor: theme.toolbar.border }}>
                                <Search className="size-3.5 shrink-0" style={{ color: theme.node.muted }} />
                                <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder={t("canvas.inspiration.search", { defaultValue: "搜索灵感" })} aria-label={t("canvas.inspiration.search", { defaultValue: "搜索灵感" })} className="min-w-0 flex-1 bg-transparent text-[12px] outline-none" />
                            </label>
                            <button type="button" aria-label={t("canvas.inspiration.close", { defaultValue: "关闭灵感面板" })} onClick={closeInspiration} className="grid size-7 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.muted }}>
                                <X className="size-4" />
                            </button>
                        </header>

                        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2" style={{ borderColor: theme.node.stroke }}>
                            <span className="text-[12px]" style={{ color: theme.node.muted }}>
                                {t("canvas.inspiration.landing", { defaultValue: "点选落点" })}
                            </span>
                            <div className="flex items-center gap-1" role="group" aria-label={t("canvas.inspiration.landingSwitch", { defaultValue: "点选落点切换" })}>
                                <button
                                    type="button"
                                    aria-pressed={landing === "fill"}
                                    disabled={!fillEligible}
                                    title={fillEligible ? t("canvas.inspiration.fillTitle", { defaultValue: "填入「{{title}}」的提示词", title: selectedNode?.title }) : t("canvas.inspiration.fillNeedSelect", { defaultValue: "先选中一个文本/配置/图片/视频/音频节点" })}
                                    onClick={() => setLanding("fill")}
                                    className="rounded-full px-2.5 py-1 text-[12px] transition enabled:hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:enabled:hover:bg-white/10"
                                    style={landing === "fill" && fillEligible ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText, fontWeight: 600 } : { color: theme.node.muted }}
                                >
                                    {fillEligible ? t("canvas.inspiration.fillSelectedNamed", { defaultValue: "填入选中节点（{{title}}）", title: selectedNode?.title }) : t("canvas.inspiration.fillSelected", { defaultValue: "填入选中节点" })}
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={landing === "new-node"}
                                    onClick={() => setLanding("new-node")}
                                    className="rounded-full px-2.5 py-1 text-[12px] transition hover:bg-black/5 dark:hover:bg-white/10"
                                    style={landing === "new-node" ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText, fontWeight: 600 } : { color: theme.node.muted }}
                                >
                                    {t("canvas.inspiration.newTextNode", { defaultValue: "新建文本节点" })}
                                </button>
                            </div>
                            <span className="text-[11px]" style={{ color: theme.node.faint }}>
                                {landing === "fill" ? t("canvas.inspiration.landingFillHint", { defaultValue: "提示词整段替换，风格片段追加" }) : selectedNode ? t("canvas.inspiration.landingNewConnectedHint", { defaultValue: "新建后自动避让并连到「{{title}}」", title: selectedNode.title }) : t("canvas.inspiration.landingNewHint", { defaultValue: "未选中节点，新建后不连线" })}
                            </span>
                        </div>

                        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-3">
                            {showPrompts ? (
                                <div className="mb-4">
                                    <h3 className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: theme.node.muted }}>
                                        <Sparkles className="size-3.5" />
                                        {t("canvas.inspiration.promptLibrary", { defaultValue: "提示词库" })}
                                    </h3>
                                    {query.isLoading ? (
                                        <div className="flex h-24 items-center justify-center">
                                            <Spin />
                                        </div>
                                    ) : promptItems.length ? (
                                        <>
                                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                                                {promptItems.map((item) => (
                                                    <PromptCard
                                                        key={item.id}
                                                        item={item}
                                                        compact
                                                        onOpen={() => applyItem({ id: item.id, category: "prompt", title: item.title, text: item.prompt, applyMode: "replace" })}
                                                        onCopy={() => applyItem({ id: item.id, category: "prompt", title: item.title, text: item.prompt, applyMode: "replace" })}
                                                    />
                                                ))}
                                            </div>
                                            {query.hasNextPage ? (
                                                <button
                                                    type="button"
                                                    disabled={query.isFetchingNextPage}
                                                    onClick={() => void query.fetchNextPage()}
                                                    className="mt-2.5 w-full rounded-full py-1.5 text-[12px] transition hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"
                                                    style={{ color: theme.node.muted }}
                                                >
                                                    {query.isFetchingNextPage ? t("canvas.inspiration.loadingMore", { defaultValue: "加载中…" }) : t("canvas.inspiration.loadMorePrompts", { defaultValue: "加载更多提示词" })}
                                                </button>
                                            ) : null}
                                        </>
                                    ) : (
                                        <p className="py-3 text-[12px]" style={{ color: theme.node.muted }}>
                                            {query.isError ? t("canvas.inspiration.promptLoadFailed", { defaultValue: "提示词库加载失败，原因见上方提示；可先用下方风格与模板。" }) : t("canvas.inspiration.promptEmpty", { defaultValue: "提示词库暂无匹配内容（数据源未配置或搜索无结果），可先用下方风格与模板。" })}
                                        </p>
                                    )}
                                </div>
                            ) : null}

                            {showStyles ? (
                                <div className="mb-4">
                                    <h3 className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: theme.node.muted }}>
                                        <Palette className="size-3.5" />
                                        {t("canvas.inspiration.styleSection", { defaultValue: "风格" })}
                                    </h3>
                                    {customTemplatesError ? (
                                        <p className="mb-2 text-[12px]" style={{ color: theme.error.text }}>
                                            {customTemplatesError}
                                        </p>
                                    ) : null}
                                    {!customTemplates.length && !customTemplatesError ? (
                                        <p className="mb-2 text-[11px]" style={{ color: theme.node.faint }}>
                                            {t("canvas.inspiration.noCustomTemplates", { defaultValue: "暂无自定义风格模板（在节点提示词面板可把当前提示词存为模板）；下方为内置风格/调色预设。" })}
                                        </p>
                                    ) : null}
                                    {styleItems.length ? (
                                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                                            {styleItems.map((item) => (
                                                <button key={item.id} type="button" className={cardClass} style={cardStyle} title={item.text} onClick={() => applyItem(item)}>
                                                    <span className="flex items-center justify-between gap-2">
                                                        <span className="truncate text-[13px] font-medium">{item.title}</span>
                                                        <span className="shrink-0 text-[10px]" style={{ color: theme.node.faint }}>
                                                            {item.source}
                                                        </span>
                                                    </span>
                                                    <span className="line-clamp-3 text-[11px] leading-4" style={{ color: theme.node.muted }}>
                                                        {item.text}
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    ) : (
                                        <p className="py-3 text-[12px]" style={{ color: theme.node.muted }}>
                                            {t("canvas.inspiration.noStyleMatch", { defaultValue: "没有匹配的风格预设。" })}
                                        </p>
                                    )}
                                </div>
                            ) : null}

                            {showTemplates ? (
                                <div>
                                    <h3 className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: theme.node.muted }}>
                                        <LayoutTemplate className="size-3.5" />
                                        {t("canvas.inspiration.templateSection", { defaultValue: "连线模板（点选插入节点组，不自动生成）" })}
                                    </h3>
                                    {templateCards.length ? (
                                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                                            {templateCards.map((card) => (
                                                <button
                                                    key={card.id}
                                                    type="button"
                                                    className={cardClass}
                                                    style={cardStyle}
                                                    onClick={() => {
                                                        onInsertTemplate(card.id);
                                                        closeInspiration();
                                                    }}
                                                >
                                                    <span className="truncate text-[13px] font-medium">{card.title}</span>
                                                    <span className="line-clamp-3 text-[11px] leading-4" style={{ color: theme.node.muted }}>
                                                        {card.description}
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    ) : (
                                        <p className="py-3 text-[12px]" style={{ color: theme.node.muted }}>
                                            {t("canvas.inspiration.noTemplateMatch", { defaultValue: "没有匹配的模板。" })}
                                        </p>
                                    )}
                                </div>
                            ) : null}
                        </div>
                    </section>
                </div>
            ) : null}
        </>
    );
}
