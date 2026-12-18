import { useEffect, useRef } from "react";
import type { MouseEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Zap } from "lucide-react";

import i18n from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import type { SlashCommand, SlashCommandId } from "@/lib/canvas/slash-commands";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];

/**
 * Slash 指令菜单（生成面板提示词框共用）：节点面板走光标 rect 的 fixed
 * portal，配置 composer 走编辑器下方的 absolute（rect 为 null）。
 * 只预填提示词/参数，不自动生成——选中回调由各面板执行 applySlashCommand。
 */
export function SlashMenu({ commands, activeIndex, theme, rect, onSelect }: { commands: SlashCommand[]; activeIndex: number; theme: Theme; rect?: DOMRect | null; onSelect: (id: SlashCommandId) => void }) {
    const selectedRef = useRef(false);
    const activeItemRef = useRef<HTMLButtonElement | null>(null);
    const lang = i18n.language.toLowerCase().startsWith("en") ? "en" : "zh";

    useEffect(() => {
        activeItemRef.current?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, commands]);

    const select = (id: SlashCommandId) => {
        if (selectedRef.current) return;
        selectedRef.current = true;
        onSelect(id);
    };
    const stop = (event: PointerEvent | MouseEvent) => event.stopPropagation();

    const menuWidth = 288;
    const maxMenuHeight = 280;
    const gap = 6;
    const anchor = rect || null;
    const left = anchor ? Math.min(Math.max(anchor.left, 8), Math.max(8, window.innerWidth - menuWidth - 8)) : 8;
    const showAbove = anchor ? anchor.bottom + gap + maxMenuHeight > window.innerHeight && anchor.top - gap - maxMenuHeight >= 0 : false;
    const top = anchor ? (showAbove ? anchor.top - gap - maxMenuHeight : anchor.bottom + gap) : undefined;

    const menu = (
        <div
            data-canvas-slash-menu="true"
            className={anchor ? "fixed z-[1100] max-h-72 w-72 overflow-y-auto rounded-xl border p-1 shadow-2xl backdrop-blur-md" : "absolute left-2 top-[calc(100%+6px)] z-[90] max-h-72 w-72 overflow-y-auto rounded-xl border p-1 shadow-2xl"}
            style={{ ...(anchor ? { left, top } : {}), background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={stop}
            onMouseDown={stop}
            onClick={(event) => event.stopPropagation()}
        >
            <div className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] opacity-60">
                <Zap className="size-3.5" />
                {i18n.t("canvas.slash.title", { defaultValue: "快捷指令（只预填，不自动生成）" })}
            </div>
            {!commands.length ? <div className="px-2 py-2 text-xs opacity-55">{i18n.t("canvas.slash.noMatch", { defaultValue: "没有匹配的指令" })}</div> : null}
            {commands.map((command, index) => (
                <button
                    key={command.id}
                    ref={index === activeIndex ? activeItemRef : undefined}
                    type="button"
                    className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition"
                    style={{ background: index === activeIndex ? theme.toolbar.activeBg : "transparent", color: index === activeIndex ? theme.toolbar.activeText : theme.node.text }}
                    onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        select(command.id);
                    }}
                    onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        select(command.id);
                    }}
                >
                    <span className="min-w-0 flex-1">
                        <span className="block font-medium">/{command.label[lang]}</span>
                        <span className="block truncate opacity-65">{command.hint[lang]}</span>
                    </span>
                </button>
            ))}
        </div>
    );
    return anchor ? createPortal(menu, document.body) : menu;
}
