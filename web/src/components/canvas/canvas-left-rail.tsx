import type { ReactNode } from "react";
import { useState } from "react";
import { Dropdown, Tooltip } from "antd";
import { Box, Clapperboard, FileText, Group, History as HistoryIcon, Image as ImageIcon, LayoutGrid, ListVideo, Music2, Plus, Settings2, Type, Upload, User, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasChromePanelId } from "@/stores/use-canvas-chrome-store";
import { CanvasNodeType } from "@/types/canvas";

const PANEL_BUTTONS: Array<{ id: CanvasChromePanelId; labelKey: string; icon: ReactNode }> = [
    { id: "stage", labelKey: "canvas.storyboardPanel.title", icon: <Clapperboard className="size-[18px]" /> },
    { id: "board", labelKey: "storyboard.board.title", icon: <LayoutGrid className="size-[18px]" /> },
    { id: "subjects", labelKey: "subjects.title", icon: <User className="size-[18px]" /> },
    { id: "docs", labelKey: "documents.title", icon: <FileText className="size-[18px]" /> },
    { id: "history", labelKey: "history.title", icon: <HistoryIcon className="size-[18px]" /> },
];

export function CanvasLeftRail({
    activePanel,
    onTogglePanel,
    timelineOpen,
    onToggleTimeline,
    onAddNode,
    onUpload,
}: {
    activePanel: CanvasChromePanelId | null;
    onTogglePanel: (id: CanvasChromePanelId) => void;
    timelineOpen: boolean;
    onToggleTimeline: () => void;
    onAddNode: (type: CanvasNodeType) => void;
    onUpload: () => void;
}) {
    const { t } = useTranslation();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];

    return (
        <div className="absolute bottom-0 left-0 top-0 z-40 flex w-[52px] flex-col items-center gap-1 border-r py-2" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }}>
            <Dropdown
                trigger={["click"]}
                menu={{
                    items: [
                        { key: "image", icon: <ImageIcon className="size-4" />, label: t("canvas.toolbar.image"), onClick: () => onAddNode(CanvasNodeType.Image) },
                        { key: "video", icon: <Video className="size-4" />, label: t("canvas.toolbar.video"), onClick: () => onAddNode(CanvasNodeType.Video) },
                        { key: "audio", icon: <Music2 className="size-4" />, label: t("canvas.toolbar.audio"), onClick: () => onAddNode(CanvasNodeType.Audio) },
                        { key: "text", icon: <Type className="size-4" />, label: t("canvas.toolbar.text"), onClick: () => onAddNode(CanvasNodeType.Text) },
                        { key: "config", icon: <Settings2 className="size-4" />, label: t("canvas.toolbar.config"), onClick: () => onAddNode(CanvasNodeType.Config) },
                        { key: "group", icon: <Group className="size-4" />, label: t("canvas.toolbar.group"), onClick: () => onAddNode(CanvasNodeType.Group) },
                        { key: "director3d", icon: <Box className="size-4" />, label: t("canvas.nodeTypes.director3d"), onClick: () => onAddNode(CanvasNodeType.Director3d) },
                        { type: "divider" },
                        { key: "upload", icon: <Upload className="size-4" />, label: t("canvas.toolbar.upload"), onClick: onUpload },
                    ],
                }}
            >
                <button
                    type="button"
                    aria-label={t("canvas.sidePanel.add")}
                    className="grid size-[38px] place-items-center rounded-[10px] transition hover:opacity-85"
                    style={{ background: theme.node.text, color: theme.node.panel }}
                >
                    <Plus className="size-5" />
                </button>
            </Dropdown>

            {PANEL_BUTTONS.map((panel) => (
                <RailButton key={panel.id} label={t(panel.labelKey)} active={activePanel === panel.id} onClick={() => onTogglePanel(panel.id)}>
                    {panel.icon}
                </RailButton>
            ))}

            <div className="mt-auto">
                <RailButton label={t("storyboard.timeline.title")} active={timelineOpen} onClick={onToggleTimeline}>
                    <ListVideo className="size-[18px]" />
                </RailButton>
            </div>
        </div>
    );
}

function RailButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const [hovered, setHovered] = useState(false);

    return (
        <Tooltip title={label} placement="right">
            <button
                type="button"
                aria-label={label}
                className="grid size-[38px] place-items-center rounded-[10px] transition"
                style={{
                    background: active ? theme.toolbar.activeBg : hovered ? theme.toolbar.itemHover : "transparent",
                    color: active ? theme.toolbar.activeText : theme.toolbar.item,
                }}
                onMouseEnter={() => setHovered(true)}
                onMouseLeave={() => setHovered(false)}
                onClick={onClick}
            >
                {children}
            </button>
        </Tooltip>
    );
}
