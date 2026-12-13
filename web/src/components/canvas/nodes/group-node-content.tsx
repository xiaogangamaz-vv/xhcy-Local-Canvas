import { Group } from "lucide-react";
import { useTranslation } from "react-i18next";

import { sanitizeGroupColor } from "@/lib/canvas/group-actions";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";

export function GroupNodeContent({ node, theme, groupChildCount }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    const groupColor = sanitizeGroupColor(node.metadata?.groupColor);
    return (
        <div className="pointer-events-none flex h-full w-full p-3">
            <div className="flex h-7 max-w-full items-center gap-2 px-1 text-xs font-medium" style={{ color: theme.node.text }}>
                {groupColor ? <span className="size-2.5 shrink-0 rounded-full" style={{ background: groupColor }} /> : <Group className="size-3.5 shrink-0" style={{ color: theme.node.muted }} />}
                <span className="truncate">{node.title || t("canvas.node.group")}</span>
                <span className="shrink-0 text-[11px] font-normal" style={{ color: theme.node.muted }}>
                    {t("canvas.node.nodeCount", { count: groupChildCount })}
                </span>
            </div>
        </div>
    );
}
