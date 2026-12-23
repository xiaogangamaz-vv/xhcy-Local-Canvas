import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Ban, Palette, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { DIRECTOR_PRESETS, type DirectorPreset } from "@/lib/canvas/director-presets";
import { isChipActive, toggleStyleChip, type StyleChip } from "@/lib/canvas/style-chips";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { isFloatingLayerTarget } from "@/lib/canvas/floating-layer";

/**
 * 色彩预设网格（UI 换新泳道 B，图4）：分类胶囊 + 搜索 + 缩略卡网格 + 卡底色板条。
 * 数据源是既有导演风格预设（director-presets，每条带真实 palette hex 与 palette 维度文案），
 * 不新造预设库。现有预设无 genre 分类字段，分类按 palette 色温派生（暖/冷/中性），
 * 是真实可算的分组而非编造标签。卡面用 palette 色带本身示意（无现成效果图，不冒充）。
 * 点选语义与风格芯片一致：palette 维度文案拼入/移出提示词（toggle），不自动生成；
 * 「无调色」清除提示词中全部预设 palette 片段。新建色板在配置节点风格面，面板内不做假入口。
 */

type Temperature = "warm" | "cool" | "neutral";

function paletteTemperature(preset: DirectorPreset): Temperature {
    let warmth = 0;
    let counted = 0;
    for (const hex of preset.palette) {
        const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
        if (!match) continue;
        const value = parseInt(match[1], 16);
        warmth += ((value >> 16) & 0xff) - (value & 0xff);
        counted += 1;
    }
    if (!counted) return "neutral";
    const average = warmth / counted;
    return average > 18 ? "warm" : average < -18 ? "cool" : "neutral";
}

function paletteChip(preset: DirectorPreset): StyleChip {
    return { id: `director-palette-${preset.id}`, kind: "style", label: preset.name, fragment: preset.dimensions.palette };
}

export function CanvasColorPresetsPopover({ prompt, onApply }: { prompt: string; onApply: (prompt: string) => void }) {
    const { t, i18n } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const [category, setCategory] = useState<"all" | Temperature>("all");
    const [query, setQuery] = useState("");
    const lang = i18n.language.toLowerCase().startsWith("en") ? "en" : "zh";

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            if (isFloatingLayerTarget(target)) return;
            setOpen(false);
        };
        syncPosition();
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        return () => {
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
        };
    }, [open]);

    const activeIds = useMemo(() => new Set(DIRECTOR_PRESETS.filter((preset) => isChipActive(prompt, paletteChip(preset), lang)).map((preset) => preset.id)), [prompt, lang]);
    const visible = useMemo(() => {
        const needle = query.trim().toLowerCase();
        return DIRECTOR_PRESETS.filter((preset) => {
            if (category !== "all" && paletteTemperature(preset) !== category) return false;
            if (!needle) return true;
            return [preset.name.zh, preset.name.en, preset.tagline.zh, preset.tagline.en].some((text) => text.toLowerCase().includes(needle));
        });
    }, [category, query]);

    const clearAll = () => {
        let next = prompt;
        for (const preset of DIRECTOR_PRESETS) {
            if (isChipActive(next, paletteChip(preset), lang)) next = toggleStyleChip(next, paletteChip(preset), lang);
        }
        if (next !== prompt) onApply(next);
    };

    const categories: { id: "all" | Temperature; label: string }[] = [
        { id: "all", label: t("canvas.colorPresets.all", { defaultValue: "全部" }) },
        { id: "warm", label: t("canvas.colorPresets.warm", { defaultValue: "暖调" }) },
        { id: "cool", label: t("canvas.colorPresets.cool", { defaultValue: "冷调" }) },
        { id: "neutral", label: t("canvas.colorPresets.neutral", { defaultValue: "中性" }) },
    ];

    const width = 640;
    const margin = 12;
    const panel =
        open && buttonRect
            ? createPortal(
                  <div
                      ref={panelRef}
                      role="dialog"
                      aria-label={t("canvas.colorPresets.title", { defaultValue: "色彩预设" })}
                      className="thin-scrollbar"
                      style={{
                          position: "fixed",
                          zIndex: 1200,
                          width: Math.min(width, window.innerWidth - margin * 2),
                          left: Math.max(margin, Math.min(window.innerWidth - Math.min(width, window.innerWidth - margin * 2) - margin, buttonRect.left)),
                          bottom: window.innerHeight - buttonRect.top + 8,
                          maxHeight: Math.max(300, buttonRect.top - margin * 2),
                          overflowY: "auto",
                          background: theme.toolbar.panel,
                          border: `1px solid ${theme.toolbar.border}`,
                          borderRadius: 18,
                          boxShadow: "0 18px 54px rgba(28, 25, 23, 0.22)",
                          padding: 16,
                          color: theme.node.text,
                      }}
                      onPointerDown={(event) => event.stopPropagation()}
                      onMouseDown={(event) => event.stopPropagation()}
                      onWheel={(event) => event.stopPropagation()}
                  >
                      <div className="mb-3 flex items-center justify-between">
                          <span className="text-sm font-semibold">{t("canvas.colorPresets.title", { defaultValue: "色彩预设" })}</span>
                          <button type="button" aria-label={t("common.close", { defaultValue: "关闭" })} className="grid size-7 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10" onClick={() => setOpen(false)}>
                              <X className="size-4" />
                          </button>
                      </div>
                      <div className="mb-3 flex flex-wrap items-center gap-1.5">
                          {categories.map((item) => (
                              <button
                                  key={item.id}
                                  type="button"
                                  aria-pressed={category === item.id}
                                  className="h-7 rounded-full px-3 text-xs transition hover:opacity-85"
                                  style={{
                                      background: category === item.id ? theme.node.activeStroke : theme.toolbar.activeBg,
                                      color: category === item.id ? theme.node.panel : theme.node.text,
                                  }}
                                  onClick={() => setCategory(item.id)}
                              >
                                  {item.label}
                              </button>
                          ))}
                          <label className="ml-auto flex h-7 items-center gap-1.5 rounded-full px-2.5" style={{ background: theme.toolbar.activeBg }}>
                              <Search className="size-3.5 opacity-60" />
                              <input
                                  value={query}
                                  onChange={(event) => setQuery(event.target.value)}
                                  placeholder={t("canvas.colorPresets.search", { defaultValue: "搜索预设" })}
                                  className="w-24 bg-transparent text-xs outline-none"
                                  style={{ color: theme.node.text }}
                                  onMouseDown={(event) => event.stopPropagation()}
                              />
                          </label>
                      </div>
                      <div className="grid grid-cols-4 gap-3">
                          <button type="button" className="group text-left" onClick={clearAll} title={t("canvas.colorPresets.noneHint", { defaultValue: "清除提示词中已拼入的色彩预设文案" })}>
                              <span
                                  className="grid aspect-[16/10] w-full place-items-center rounded-xl border-2 transition group-hover:opacity-85"
                                  style={{ borderColor: activeIds.size === 0 ? theme.node.activeStroke : theme.toolbar.border, background: theme.node.fill, color: theme.node.muted }}
                              >
                                  <Ban className="size-6 opacity-60" />
                              </span>
                              <span className="mt-1.5 block truncate text-xs">{t("canvas.colorPresets.none", { defaultValue: "无调色" })}</span>
                          </button>
                          {visible.map((preset) => {
                              const active = activeIds.has(preset.id);
                              return (
                                  <button
                                      key={preset.id}
                                      type="button"
                                      aria-pressed={active}
                                      className="group text-left"
                                      title={`${preset.name[lang]}：${preset.dimensions.palette[lang]}`}
                                      onClick={() => onApply(toggleStyleChip(prompt, paletteChip(preset), lang))}
                                  >
                                      <span className="block overflow-hidden rounded-xl border-2 transition group-hover:opacity-90" style={{ borderColor: active ? theme.node.activeStroke : "transparent" }}>
                                          <span className="flex aspect-[16/10] w-full" aria-hidden="true">
                                              {preset.palette.slice(0, 3).map((hex, index) => (
                                                  <span key={index} style={{ background: hex, flexGrow: 3 - index }} />
                                              ))}
                                          </span>
                                          <span className="flex h-3 w-full" aria-hidden="true">
                                              {preset.palette.map((hex, index) => (
                                                  <span key={index} className="flex-1" style={{ background: hex }} />
                                              ))}
                                          </span>
                                      </span>
                                      <span className="mt-1.5 block truncate text-xs">{preset.name[lang]}</span>
                                  </button>
                              );
                          })}
                      </div>
                      {!visible.length ? (
                          <div className="py-8 text-center text-xs" style={{ color: theme.node.muted }}>
                              {t("canvas.colorPresets.empty", { defaultValue: "没有匹配的色彩预设" })}
                          </div>
                      ) : null}
                  </div>,
                  document.body,
              )
            : null;

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={open}
                title={t("canvas.colorPresets.title", { defaultValue: "色彩预设" })}
                aria-label={t("canvas.colorPresets.title", { defaultValue: "色彩预设" })}
                className="relative grid size-9 shrink-0 place-items-center rounded-xl transition hover:bg-black/5 dark:hover:bg-white/10"
                style={{ background: open ? theme.toolbar.activeBg : theme.node.fill, color: theme.node.text }}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={() => setOpen(!open)}
            >
                <Palette className="size-4" />
                {activeIds.size ? <span className="absolute right-1 top-1 size-1.5 rounded-full" style={{ background: theme.selection.stroke }} aria-hidden="true" /> : null}
            </button>
            {panel}
        </>
    );
}
