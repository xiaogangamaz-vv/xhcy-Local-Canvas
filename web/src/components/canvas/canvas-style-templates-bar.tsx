import { useEffect, useState } from "react";
import { App, Button, Input } from "antd";
import { BookmarkPlus, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
    addStyleTemplate,
    applyStyleTemplate,
    loadStyleTemplates,
    removeStyleTemplate,
    saveStyleTemplates,
    type StyleTemplate,
} from "@/lib/canvas/lane-a-image-tools";
import { applyBuiltinPromptTemplate, BUILTIN_PROMPT_TEMPLATES } from "@/lib/canvas/builtin-prompt-templates";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * 自定义风格模板栏（泳道 A）：把当前提示词存为命名模板（localforage 持久化），
 * 列表点选复用（片段拼到提示词尾）、可删除。存储损坏时只读保护并明示，
 * 保存失败带原文报错，不静默。
 */
export function CanvasStyleTemplatesBar({ prompt, onApply }: { prompt: string; onApply: (prompt: string) => void }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [templates, setTemplates] = useState<StyleTemplate[]>([]);
    const [corrupt, setCorrupt] = useState(false);
    const [name, setName] = useState("");
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        let cancelled = false;
        loadStyleTemplates()
            .then((result) => {
                if (cancelled) return;
                setTemplates(result.templates);
                setCorrupt(result.corrupt);
            })
            .catch((error) => {
                if (!cancelled) message.error(t("canvas.laneA.styleLoadFailed", { error: error instanceof Error ? error.message : String(error) }));
            });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const persist = async (next: StyleTemplate[], successText: string) => {
        if (corrupt) {
            message.warning(t("canvas.laneA.styleCorrupt"));
            return;
        }
        setSaving(true);
        try {
            await saveStyleTemplates(next);
            setTemplates(next);
            message.success(successText);
        } catch (error) {
            message.error(t("canvas.laneA.styleSaveFailed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            setSaving(false);
        }
    };

    const saveCurrent = async () => {
        let next: StyleTemplate[];
        try {
            next = addStyleTemplate(templates, name, prompt);
        } catch (error) {
            message.error(error instanceof Error ? error.message : String(error));
            return;
        }
        await persist(next, t("canvas.laneA.styleSaved", { name: name.trim() }));
        setName("");
    };

    const applyBuiltin = (template: (typeof BUILTIN_PROMPT_TEMPLATES)[number]) => {
        const replaced = Boolean(prompt.trim()) && prompt !== template.prompt;
        onApply(applyBuiltinPromptTemplate(template));
        message.success(t(replaced ? "canvas.laneA.builtinReplaced" : "canvas.laneA.builtinApplied", { name: template.name }));
    };

    return (
        <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px]" style={{ color: theme.node.muted }}>
                {t("canvas.laneA.builtinTemplates")}
            </span>
            {BUILTIN_PROMPT_TEMPLATES.map((template) => (
                <span key={template.id} className="inline-flex items-center rounded-full border text-[11px]" style={{ borderColor: theme.toolbar.border, color: theme.node.text }}>
                    <button
                        type="button"
                        className="px-2 py-0.5 transition hover:opacity-80"
                        title={`${t("canvas.laneA.builtinApplyTitle")}${template.note ? `（${template.note}${template.aspectRatio ? `，${template.aspectRatio}` : ""}）` : ""}：${template.prompt.slice(0, 200)}…`}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => applyBuiltin(template)}
                    >
                        {template.name}
                    </button>
                </span>
            ))}
            <span className="text-[11px]" style={{ color: theme.node.muted }}>
                {t("canvas.laneA.styleTemplates")}
            </span>
            {templates.map((template) => (
                <span key={template.id} className="inline-flex items-center rounded-full border text-[11px]" style={{ borderColor: theme.toolbar.border, color: theme.node.text }}>
                    <button
                        type="button"
                        className="px-2 py-0.5 transition hover:opacity-80"
                        title={`${t("canvas.laneA.styleApplyTitle")}：${template.prompt}`}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => onApply(applyStyleTemplate(prompt, template))}
                    >
                        {template.name}
                    </button>
                    <button
                        type="button"
                        aria-label={`${t("canvas.laneA.styleDelete")} ${template.name}`}
                        className="pr-1.5 transition hover:opacity-80"
                        style={{ color: theme.node.muted }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => void persist(removeStyleTemplate(templates, template.id), t("canvas.laneA.styleDeleted", { name: template.name }))}
                    >
                        <X className="size-3" />
                    </button>
                </span>
            ))}
            {!templates.length && !corrupt ? (
                <span className="text-[11px]" style={{ color: theme.node.muted, opacity: 0.75 }}>
                    {t("canvas.laneA.styleEmpty")}
                </span>
            ) : null}
            {corrupt ? (
                <span className="text-[11px]" style={{ color: theme.node.muted }}>
                    {t("canvas.laneA.styleCorrupt")}
                </span>
            ) : (
                <>
                    <Input
                        size="small"
                        className="!w-36"
                        value={name}
                        placeholder={t("canvas.laneA.styleNamePlaceholder")}
                        onMouseDown={(event) => event.stopPropagation()}
                        onChange={(event) => setName(event.target.value)}
                        onPressEnter={() => void saveCurrent()}
                    />
                    <Button size="small" type="text" icon={<BookmarkPlus className="size-3.5" />} loading={saving} disabled={!name.trim() || !prompt.trim()} onMouseDown={(event) => event.stopPropagation()} onClick={() => void saveCurrent()}>
                        {t("canvas.laneA.styleSave")}
                    </Button>
                </>
            )}
        </div>
    );
}
