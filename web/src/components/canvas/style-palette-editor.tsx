import { useRef, useState } from "react";
import { ImagePlus, Pipette, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { extractPaletteFromPixels, getStyleGradingPreset, sanitizeStylePalette, STYLE_GRADING_PRESETS, STYLE_PALETTE_MAX_COLORS, type RgbaPixel } from "@/lib/canvas/style-palette";
import { useThemeStore } from "@/stores/use-theme-store";

/**
 * 配色编辑器（配置节点导演区与风格节点共用）：自建配色（取色器逐个加）、
 * 从图片提取配色（选本地图或用上游连入图，前端取色算法见 style-palette）、
 * 调色分级预设（提示词口径；数值倾向只展示不下发，文案明示）。
 * 本组件只改结构化字段，生成定稿时才拼后缀，不自动生成。
 */
export type StylePaletteEditorProps = {
    palette: string[];
    gradingId?: string;
    onPaletteChange: (palette: string[]) => void;
    onGradingChange: (gradingId: string | undefined) => void;
    /** 上游连入图片的地址（风格节点有图连入时提供）；有值才显示「从连入图提取」。 */
    upstreamImageUrl?: string;
};

async function pixelsFromImageUrl(url: string): Promise<RgbaPixel[]> {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("image load failed"));
        img.src = url;
    });
    const scale = Math.min(1, 128 / Math.max(image.naturalWidth, image.naturalHeight, 1));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d unavailable");
    ctx.drawImage(image, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    const pixels: RgbaPixel[] = [];
    for (let i = 0; i < data.length; i += 4) pixels.push({ r: data[i], g: data[i + 1], b: data[i + 2], a: data[i + 3] });
    return pixels;
}

export function StylePaletteEditor({ palette, gradingId, onPaletteChange, onGradingChange, upstreamImageUrl }: StylePaletteEditorProps) {
    const { t, i18n } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const fileRef = useRef<HTMLInputElement | null>(null);
    const [error, setError] = useState("");
    const [extracting, setExtracting] = useState(false);
    const zh = i18n.language?.startsWith("zh") ?? true;
    const colors = sanitizeStylePalette(palette);
    const grading = getStyleGradingPreset(gradingId);

    const flatButton = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50";

    const extractFrom = async (url: string) => {
        setExtracting(true);
        setError("");
        try {
            const extracted = extractPaletteFromPixels(await pixelsFromImageUrl(url), 5);
            if (!extracted.length) throw new Error(t("director.paletteExtractEmpty"));
            onPaletteChange(extracted);
        } catch (err) {
            setError(err instanceof Error && err.message !== "image load failed" ? err.message : t("director.paletteExtractFailed"));
        } finally {
            setExtracting(false);
        }
    };

    return (
        <div className="mt-2 flex flex-col gap-1.5 border-t pt-2" style={{ borderColor: theme.node.stroke }}>
            <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium">{t("director.customPalette")}</span>
                <span className="flex items-center gap-1">
                    {upstreamImageUrl ? (
                        <button type="button" className={flatButton} disabled={extracting} onClick={() => void extractFrom(upstreamImageUrl)}>
                            <Pipette className="size-3.5" />
                            {t("director.paletteFromUpstream")}
                        </button>
                    ) : null}
                    <button type="button" className={flatButton} disabled={extracting} onClick={() => fileRef.current?.click()}>
                        <ImagePlus className="size-3.5" />
                        {t("director.paletteFromImage")}
                    </button>
                    <input
                        ref={fileRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";
                            if (!file) return;
                            const url = URL.createObjectURL(file);
                            void extractFrom(url).finally(() => URL.revokeObjectURL(url));
                        }}
                    />
                </span>
            </div>
            {colors.length ? (
                <div className="flex flex-wrap items-center gap-1">
                    {colors.map((color) => (
                        <span key={color} className="group relative inline-flex items-center gap-1 rounded-md border px-1 py-0.5 text-[10px]" style={{ borderColor: theme.node.stroke }}>
                            <span className="size-3 rounded-sm" style={{ background: color }} aria-hidden />
                            {color}
                            <button type="button" aria-label={t("director.paletteRemove", { color })} className="opacity-60 transition hover:opacity-100" onClick={() => onPaletteChange(colors.filter((item) => item !== color))}>
                                <X className="size-3" />
                            </button>
                        </span>
                    ))}
                    <button type="button" className={flatButton} onClick={() => onPaletteChange([])}>
                        {t("director.paletteClear")}
                    </button>
                </div>
            ) : (
                <p className="text-[11px]" style={{ color: theme.node.muted }}>
                    {t("director.paletteEmpty")}
                </p>
            )}
            {colors.length < STYLE_PALETTE_MAX_COLORS ? (
                <label className="flex w-fit cursor-pointer items-center gap-1 text-[11px] transition hover:opacity-80">
                    <input
                        type="color"
                        className="size-5 cursor-pointer rounded border-0 bg-transparent p-0"
                        defaultValue="#ff6b35"
                        aria-label={t("director.paletteAdd")}
                        onChange={(event) => onPaletteChange(sanitizeStylePalette([...colors, event.target.value]))}
                    />
                    {t("director.paletteAdd")}
                </label>
            ) : null}
            {error ? (
                <p className="text-[11px]" role="alert" style={{ color: theme.node.muted }}>
                    {error}
                </p>
            ) : null}

            <span className="mt-1 text-[11px] font-medium">{t("director.grading")}</span>
            <div className="flex flex-wrap gap-1">
                <button
                    type="button"
                    className="rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                    style={!grading ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : { color: theme.node.muted }}
                    onClick={() => onGradingChange(undefined)}
                >
                    {t("director.gradingNone")}
                </button>
                {STYLE_GRADING_PRESETS.map((preset) => {
                    const active = grading?.id === preset.id;
                    return (
                        <button
                            key={preset.id}
                            type="button"
                            className="rounded-md px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={active ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : { color: theme.node.muted }}
                            onClick={() => onGradingChange(active ? undefined : preset.id)}
                        >
                            {zh ? preset.name.zh : preset.name.en}
                        </button>
                    );
                })}
            </div>
            {grading ? (
                <p className="text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                    {t("director.gradingTendency", { contrast: grading.tendency.contrast, saturation: grading.tendency.saturation, temperature: grading.tendency.temperature })}
                </p>
            ) : null}
            <p className="text-[11px] leading-relaxed" style={{ color: theme.node.faint }}>
                {t("director.gradingNote")}
            </p>
        </div>
    );
}
