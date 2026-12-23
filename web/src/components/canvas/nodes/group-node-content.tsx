import { useTranslation } from "react-i18next";

import { sanitizeGroupColor } from "@/lib/canvas/group-actions";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";

/**
 * 分组卡面（批2 GR03/GR04）：组名只在框外标题行，卡内不再重复标题；
 * 只留颜色点 + 成员计数，空组明示可拖入。pointer-events-none 不挡成员操作。
 */
export function GroupNodeContent({ node, theme, groupChildCount }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    const groupColor = sanitizeGroupColor(node.metadata?.groupColor);
    return (
        <div className="pointer-events-none flex h-full w-full items-start p-3">
            <div className="flex h-7 max-w-full items-center gap-2 px-1 text-[11px]" style={{ color: theme.node.muted }}>
                {groupColor ? <span className="size-2.5 shrink-0 rounded-full" style={{ background: groupColor }} /> : null}
                <span className="shrink-0 tabular-nums">{t("canvas.node.nodeCount", { count: groupChildCount })}</span>
                {groupChildCount === 0 ? <span className="truncate">{t("canvas.node.groupEmptyHint", { defaultValue: "把节点拖进来成组" })}</span> : null}
            </div>
        </div>
    );
}
