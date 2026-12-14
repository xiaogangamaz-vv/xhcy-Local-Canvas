import { Camera } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { DirectorPreset } from "@/lib/canvas/director-presets";

/**
 * 风格程序化预览（无现成图资产时的示意，不引入外部图片、不编造效果图）：
 * - 构图示意图：按 preset.preview.frame 版式，用预设自身色板画主体/地平线/遮挡层；
 * - 节奏分镜图：按 preset.preview.rhythm 的格数与宽窄画一排分镜格；
 * - 相机徽标：preset.preview.gearBadge 文案。
 * 三者与实际拼后缀同源于同一预设条目；预览只示意结构，生效口径以提示词后缀为准（UI 明示）。
 */

const RHYTHM_CELLS: Record<DirectorPreset["preview"]["rhythm"], number[]> = {
    still: [3],
    lingering: [2.4, 0.7, 2.4],
    parallel: [1, 1, 1, 1],
    steady: [1, 1, 1],
    slow: [2.8, 1.6],
    chapter: [1.2, 0.5, 1.2, 0.5, 1.2],
    ritual: [1, 1, 1, 1, 1],
    pulse: [0.6, 1.4, 0.6, 1.4, 0.6],
    montage: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
    observational: [3.2, 1.1],
};

function FrameDiagram({ preset }: { preset: DirectorPreset }) {
    const [bg, main, accent, deep] = [preset.palette[4] || preset.palette[0], preset.palette[1] || preset.palette[0], preset.palette[2] || preset.palette[0], preset.palette[0]];
    const frame = preset.preview.frame;
    return (
        <svg viewBox="0 0 96 54" className="h-full w-full" aria-hidden role="presentation">
            <rect width="96" height="54" fill={bg} />
            <rect y="38" width="96" height="16" fill={accent} opacity="0.55" />
            {frame === "symmetry" ? (
                <>
                    <rect x="10" y="10" width="14" height="28" fill={deep} opacity="0.7" />
                    <rect x="72" y="10" width="14" height="28" fill={deep} opacity="0.7" />
                    <circle cx="48" cy="24" r="9" fill={main} />
                    <rect x="42" y="33" width="12" height="12" fill={main} />
                </>
            ) : frame === "center" ? (
                <>
                    <circle cx="48" cy="22" r="11" fill={main} />
                    <rect x="38" y="33" width="20" height="13" rx="3" fill={deep} />
                </>
            ) : frame === "offcenter" ? (
                <>
                    <rect x="0" y="0" width="26" height="54" fill={deep} opacity="0.75" />
                    <circle cx="66" cy="24" r="8" fill={main} />
                    <rect x="60" y="32" width="12" height="14" fill={main} />
                </>
            ) : frame === "wide" ? (
                <>
                    <path d="M0 38 L28 16 L48 32 L68 12 L96 38 Z" fill={deep} opacity="0.65" />
                    <circle cx="48" cy="42" r="2.6" fill={main} />
                </>
            ) : frame === "closeup" ? (
                <>
                    <circle cx="48" cy="30" r="20" fill={main} />
                    <circle cx="41" cy="26" r="2.4" fill={deep} />
                    <circle cx="55" cy="26" r="2.4" fill={deep} />
                    <path d="M40 40 Q48 45 56 40" stroke={deep} strokeWidth="2" fill="none" />
                </>
            ) : frame === "diagonal" ? (
                <>
                    <path d="M0 54 L96 8 L96 54 Z" fill={deep} opacity="0.6" />
                    <circle cx="34" cy="30" r="7" fill={main} />
                    <rect x="28" y="37" width="12" height="12" fill={main} />
                </>
            ) : frame === "layered" ? (
                <>
                    <rect x="4" y="6" width="30" height="42" fill={deep} opacity="0.45" />
                    <rect x="58" y="2" width="34" height="46" fill={accent} opacity="0.5" />
                    <circle cx="46" cy="26" r="8" fill={main} />
                    <rect x="40" y="34" width="12" height="13" fill={main} />
                </>
            ) : frame === "minimal" ? (
                <>
                    <circle cx="72" cy="14" r="5" fill={main} />
                    <rect x="18" y="40" width="3" height="7" fill={deep} />
                </>
            ) : frame === "grid" ? (
                <>
                    {[0, 1, 2].map((row) =>
                        [0, 1, 2].map((col) => <rect key={`${row}-${col}`} x={8 + col * 28} y={5 + row * 16} width="24" height="13" fill={(row + col) % 2 ? main : deep} opacity="0.8" />),
                    )}
                </>
            ) : (
                <>
                    <rect width="96" height="54" fill={deep} />
                    <ellipse cx="48" cy="27" rx="26" ry="17" fill={bg} opacity="0.9" />
                    <circle cx="48" cy="24" r="7" fill={main} />
                    <rect x="42" y="31" width="12" height="12" fill={main} />
                </>
            )}
        </svg>
    );
}

export function StylePreview({ preset }: { preset: DirectorPreset }) {
    const { t } = useTranslation();
    const cells = RHYTHM_CELLS[preset.preview.rhythm];
    return (
        <div className="flex items-stretch gap-1.5" title={t("director.previewNote")}>
            <div className="h-12 w-[86px] shrink-0 overflow-hidden rounded-md border border-black/10 dark:border-white/10">
                <FrameDiagram preset={preset} />
            </div>
            <div className="flex min-w-0 flex-1 flex-col justify-between gap-1">
                <div className="flex h-6 gap-0.5" aria-hidden>
                    {cells.map((weight, index) => (
                        <span key={index} className="rounded-sm" style={{ flexGrow: weight, background: preset.palette[index % preset.palette.length], opacity: 0.55 + (index % 3) * 0.15 }} />
                    ))}
                </div>
                <span className="inline-flex w-fit items-center gap-1 rounded-full border border-black/10 px-1.5 py-px text-[10px] leading-4 opacity-80 dark:border-white/15">
                    <Camera className="size-3" />
                    {preset.preview.gearBadge}
                </span>
            </div>
        </div>
    );
}
