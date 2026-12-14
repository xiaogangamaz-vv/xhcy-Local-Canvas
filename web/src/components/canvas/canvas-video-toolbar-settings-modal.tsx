import { useMemo, type ReactNode } from "react";
import { Button, Card, Checkbox, Modal, Space, Switch, Tag, Tooltip, Typography, theme as antdTheme } from "antd";
import { ChevronDown, ChevronUp, Ellipsis, RotateCcw, Settings2, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import type { VideoQuickToolId } from "@/lib/canvas/video-toolbar-tools";
import { useThemeStore } from "@/stores/use-theme-store";

export type VideoToolbarSettingsTool = {
    id: VideoQuickToolId;
    title: string;
    label: string;
    icon: ReactNode;
    danger?: boolean;
    disabled?: boolean;
};

/**
 * 视频工具栏自定义弹窗（仿第一批 ImageToolSettingsModal：勾选显隐/上移下移排序/
 * 显示文字/恢复默认，草稿态点保存才落盘）。禁用工具在预览中置灰，原因走 title。
 */
export function VideoToolSettingsModal({
    open,
    tools,
    selectedIds,
    showLabels,
    onToggle,
    onMove,
    onResetDefault,
    onShowLabelsChange,
    onCancel,
    onSave,
}: {
    open: boolean;
    tools: VideoToolbarSettingsTool[];
    selectedIds: VideoQuickToolId[];
    showLabels: boolean;
    onToggle: (id: VideoQuickToolId, visible: boolean) => void;
    onMove?: (id: VideoQuickToolId, direction: -1 | 1) => void;
    onResetDefault?: () => void;
    onShowLabelsChange: (value: boolean) => void;
    onCancel: () => void;
    onSave: () => void;
}) {
    const { t } = useTranslation();
    const { token } = antdTheme.useToken();
    const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
    const selectedTools = useMemo(() => {
        const byId = new Map(tools.map((tool) => [tool.id, tool]));
        return selectedIds.map((id) => byId.get(id)).filter((tool): tool is VideoToolbarSettingsTool => Boolean(tool));
    }, [selectedIds, tools]);

    const updateSelectedTools = (values: VideoQuickToolId[]) => {
        const next = new Set(values);
        tools.forEach((tool) => {
            const visible = next.has(tool.id);
            if (selected.has(tool.id) !== visible) onToggle(tool.id, visible);
        });
    };

    return (
        <Modal
            title={t("canvas.videoTools.customize")}
            open={open}
            centered
            width={760}
            onCancel={onCancel}
            destroyOnHidden
            transitionName=""
            maskTransitionName=""
            footer={
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <div className="flex items-center gap-2">
                            <span>{t("canvas.imageTools.showLabels")}</span>
                            <Switch checked={showLabels} onChange={onShowLabelsChange} />
                        </div>
                        {onResetDefault ? (
                            <Button type="text" icon={<RotateCcw className="size-3.5" />} onClick={onResetDefault}>
                                {t("canvas.imageTools.resetDefault")}
                            </Button>
                        ) : null}
                    </div>
                    <Space>
                        <Button onClick={onCancel}>{t("common.cancel")}</Button>
                        <Button type="primary" onClick={onSave}>
                            {t("common.save")}
                        </Button>
                    </Space>
                </div>
            }
        >
            <Typography.Paragraph type="secondary" className="!mb-4">
                {t("canvas.videoTools.description")}
            </Typography.Paragraph>
            <Card
                size="small"
                title={
                    <Space size={6}>
                        <Settings2 className="size-4" />
                        {t("canvas.imageTools.preview")}
                    </Space>
                }
                className="mb-4"
            >
                <div className="relative flex min-h-[220px] w-full justify-center pt-20 pb-9">
                    <div className="absolute left-2 right-2 top-3 z-10 flex h-12 items-center overflow-x-auto rounded-[18px] border px-1 text-[13px]" style={{ background: token.colorBgElevated, borderColor: token.colorBorderSecondary, boxShadow: token.boxShadowSecondary, color: token.colorText }}>
                        {selectedTools.map((tool) => (
                            <PreviewToolbarItem key={tool.id} tool={tool} showLabels={showLabels} />
                        ))}
                        <PreviewToolbarItem tool={{ id: "edit", title: t("canvas.videoTools.configure"), label: t("canvas.imageTools.more"), icon: <Ellipsis className="size-4" /> }} showLabels={showLabels} />
                    </div>
                    <div className="flex h-36 w-full max-w-[360px] flex-col items-center justify-center rounded-xl border" style={{ background: token.colorFillAlter, borderColor: token.colorBorderSecondary, color: token.colorTextSecondary }}>
                        <Video className="mb-2 size-8" />
                        <Typography.Text type="secondary">{t("canvas.videoTools.videoNode")}</Typography.Text>
                    </div>
                </div>
            </Card>
            <div className="space-y-3">
                <Space size={8}>
                    <span>{t("canvas.imageTools.quickTools")}</span>
                    <Tag className="m-0">
                        {selectedTools.length}/{tools.length}
                    </Tag>
                </Space>
                <Checkbox.Group value={selectedIds} className="grid w-full gap-3 md:grid-cols-3" onChange={(values) => updateSelectedTools(values as VideoQuickToolId[])}>
                    {tools.map((tool) => {
                        const orderIndex = selectedIds.indexOf(tool.id);
                        return (
                            <span key={tool.id} className="inline-flex items-center gap-1">
                                <Checkbox value={tool.id} className="m-0">
                                    <span className="inline-flex items-center gap-2">
                                        {tool.icon}
                                        {tool.label}
                                    </span>
                                </Checkbox>
                                {onMove && orderIndex >= 0 ? (
                                    <>
                                        <button type="button" title={t("canvas.imageTools.moveUp")} aria-label={`${tool.label} ${t("canvas.imageTools.moveUp")}`} disabled={orderIndex === 0} className="grid size-6 place-items-center rounded-md transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-30 dark:hover:bg-white/10" onClick={() => onMove(tool.id, -1)}>
                                            <ChevronUp className="size-3.5" />
                                        </button>
                                        <button type="button" title={t("canvas.imageTools.moveDown")} aria-label={`${tool.label} ${t("canvas.imageTools.moveDown")}`} disabled={orderIndex === selectedIds.length - 1} className="grid size-6 place-items-center rounded-md transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-30 dark:hover:bg-white/10" onClick={() => onMove(tool.id, 1)}>
                                            <ChevronDown className="size-3.5" />
                                        </button>
                                    </>
                                ) : null}
                            </span>
                        );
                    })}
                </Checkbox.Group>
            </div>
        </Modal>
    );
}

function PreviewToolbarItem({ tool, showLabels }: { tool: VideoToolbarSettingsTool; showLabels: boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <Tooltip title={tool.title}>
            <span className="flex h-12 shrink-0 items-center px-1.5" style={{ color: tool.danger ? theme.error.strong : undefined, opacity: tool.disabled ? 0.4 : 1 }}>
                <span className={`flex h-9 items-center rounded-lg px-2 ${showLabels ? "gap-2" : "justify-center"}`}>
                    {tool.icon}
                    {showLabels ? <span className="whitespace-nowrap">{tool.label}</span> : null}
                </span>
            </span>
        </Tooltip>
    );
}
