import { useTranslation } from "react-i18next";
import { Palette } from "lucide-react";

import { sanitizeDirectorSelections } from "@/lib/canvas/director-presets";
import { sanitizeStylePalette } from "@/lib/canvas/style-palette";
import { CanvasNodeType } from "@/types/canvas";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";
import { DirectorPicker } from "../director-picker";

/**
 * 独立风格节点（ComfyReel 风格节点形态）：与配置节点内导演选择器共用同一份数据结构
 * （metadata.directorSelections / stylePalette / styleGrading），连到任意生成节点
 * （配置/图片/视频/音频/文本）后在生成定稿时拼提示词后缀，准入口径见 canvas-node-geometry。
 * 节点本身不产出资源、不接受连线输入；面上直接编辑勾选/配色/调色，不开下方提示词面板。
 */
export function StyleNodeContent({ node, theme, pluginContext, onMetadataChange }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    const selections = sanitizeDirectorSelections(node.metadata?.directorSelections);
    const palette = sanitizeStylePalette(node.metadata?.stylePalette);
    // 上游图片仅供「从连入图提取配色」取图：风格节点不接受连线输入，正常情况下为空；
    // 旧数据/异常连线里若有图片连入，顺手提供提取入口，不改变准入口径。
    const upstreamImage = pluginContext?.getUpstream().find((item) => item.type === CanvasNodeType.Image && item.metadata?.content);

    return (
        <div className="flex h-full w-full flex-col overflow-hidden" style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
            <div className="flex shrink-0 items-center gap-1.5 px-2.5 pt-2 text-[11px]" style={{ color: theme.node.muted }}>
                <Palette className="size-3.5" />
                <span className="min-w-0 flex-1 leading-snug">{t("director.styleNodeHint")}</span>
            </div>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-2.5 pb-2">
                <DirectorPicker
                    selections={selections}
                    onSelectionsChange={(next) => onMetadataChange?.(node.id, { directorSelections: next })}
                    defaultCollapsed={false}
                    palette={palette}
                    gradingId={node.metadata?.styleGrading}
                    onPaletteChange={(next) => onMetadataChange?.(node.id, { stylePalette: next })}
                    onGradingChange={(gradingId) => onMetadataChange?.(node.id, { styleGrading: gradingId })}
                    upstreamImageUrl={upstreamImage?.metadata?.content}
                />
            </div>
        </div>
    );
}
