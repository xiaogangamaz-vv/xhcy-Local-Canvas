import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, Inbox } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

// 次级面板共享语言（批3a）：深色中性 Hercules 定版的语义 token 口径。
// 颜色只走 globals.css 的双主题变量（card/muted/border/primary…），
// 组件里不写 stone/white/black 硬编码；彩色只留给状态（error/success/warning）与选中态。
export const panelCardClass = "rounded-2xl border border-border bg-card text-card-foreground";
export const panelInsetClass = "rounded-2xl border border-border bg-muted/40";
export const panelMutedClass = "text-muted-foreground";
export const panelHoverClass = "transition-colors hover:bg-accent hover:text-accent-foreground";
export const panelFocusClass = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

/** 筛选/排序胶囊：选中 = primary 实底（深色下白底黑字），未选 = 灰阶描边。 */
export function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            aria-pressed={active}
            onClick={onClick}
            // antd 全局 reset 的 button{color:inherit} 无层级、压过 Tailwind utilities 层，
            // 选中/未选文字色必须走内联 style 才能落到语义 token 上（画布既有浮层同口径）。
            style={{ color: active ? "var(--primary-foreground)" : "var(--muted-foreground)" }}
            className={cn(
                "inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border px-3 text-xs transition-colors",
                panelFocusClass,
                active ? "border-primary bg-primary font-medium text-primary-foreground" : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            )}
        >
            {children}
        </button>
    );
}

/** 状态/类型小标签：neutral 灰阶，error/success/warning 才上色。 */
export function StatusTag({ tone = "neutral", title, children }: { tone?: "neutral" | "error" | "success" | "warning"; title?: string; children: ReactNode }) {
    return (
        <span
            title={title}
            className={cn(
                "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] leading-4",
                tone === "neutral" && "border-border bg-muted/60 text-muted-foreground",
                tone === "error" && "border-destructive/40 bg-destructive/10 text-destructive",
                tone === "success" && "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                tone === "warning" && "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
            )}
        >
            {children}
        </span>
    );
}

/** 空状态：虚线大圆角框 + 图标圆 + 文案（替代 antd Empty 插图）。 */
export function PanelEmpty({ title, description, action, className }: { title: string; description?: string; action?: ReactNode; className?: string }) {
    return (
        <div className={cn("flex flex-col items-center justify-center rounded-3xl border border-dashed border-border bg-muted/30 px-6 py-12 text-center", className)}>
            <span className="grid size-11 place-items-center rounded-full bg-muted text-muted-foreground">
                <Inbox className="size-5" />
            </span>
            <p className="mt-3 text-sm font-medium text-foreground">{title}</p>
            {description ? <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{description}</p> : null}
            {action ? <div className="mt-4">{action}</div> : null}
        </div>
    );
}

/** 分页页码窗口：首尾常驻，中间围绕当前页，缺口用省略号（-1）。 */
export function pageWindow(page: number, totalPages: number): number[] {
    if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);
    const pages = [...new Set([1, 2, page - 1, page, page + 1, totalPages - 1, totalPages].filter((value) => value >= 1 && value <= totalPages))].sort((a, b) => a - b);
    const windowed: number[] = [];
    pages.forEach((value, index) => {
        if (index && value - pages[index - 1] > 1) windowed.push(-1);
        windowed.push(value);
    });
    return windowed;
}

/** 自绘分页（替代 antd Pagination）：胶囊页码，当前页 primary 实底。 */
export function PanelPagination({ page, pageSize, total, onChange }: { page: number; pageSize: number; total: number; onChange: (page: number) => void }) {
    const { t } = useTranslation();
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (totalPages <= 1) return null;
    const buttonClass = cn(
        "grid size-7 cursor-pointer place-items-center rounded-full border border-border text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-40",
        panelFocusClass,
    );
    return (
        <nav className="flex items-center justify-center gap-1.5" aria-label={t("common.pagination", { defaultValue: "分页" })}>
            <button type="button" className={buttonClass} disabled={page <= 1} onClick={() => onChange(page - 1)} aria-label={t("common.prevPage", { defaultValue: "上一页" })}>
                <ChevronLeft className="size-3.5" />
            </button>
            {pageWindow(page, totalPages).map((value, index) =>
                value === -1 ? (
                    <span key={`gap-${index}`} className="px-0.5 text-xs text-muted-foreground">
                        …
                    </span>
                ) : (
                    <button
                        key={value}
                        type="button"
                        aria-current={value === page ? "page" : undefined}
                        onClick={() => onChange(value)}
                        style={{ color: value === page ? "var(--primary-foreground)" : "var(--muted-foreground)" }}
                        className={cn(buttonClass, value === page && "border-primary bg-primary font-medium text-primary-foreground hover:bg-primary hover:text-primary-foreground")}
                    >
                        {value}
                    </button>
                ),
            )}
            <button type="button" className={buttonClass} disabled={page >= totalPages} onClick={() => onChange(page + 1)} aria-label={t("common.nextPage", { defaultValue: "下一页" })}>
                <ChevronRight className="size-3.5" />
            </button>
        </nav>
    );
}

/** 胶囊页签（替代 antd Tabs 下划线形态）：灰阶轨道 + 选中 primary 实底，只渲染当前页。 */
export function PanelTabs({ activeKey, onChange, items }: { activeKey: string; onChange: (key: string) => void; items: Array<{ key: string; label: ReactNode; children?: ReactNode }> }) {
    const active = items.find((item) => item.key === activeKey) || items[0];
    return (
        <div>
            <div role="tablist" className="mb-4 flex flex-wrap gap-1 rounded-full border border-border bg-muted/50 p-1">
                {items.map((item) => (
                    <button
                        key={item.key}
                        type="button"
                        role="tab"
                        aria-selected={item.key === active?.key}
                        onClick={() => onChange(item.key)}
                        style={{ color: item.key === active?.key ? "var(--primary-foreground)" : "var(--muted-foreground)" }}
                        className={cn(
                            "h-8 cursor-pointer rounded-full px-4 text-sm transition-colors",
                            panelFocusClass,
                            item.key === active?.key ? "bg-primary font-medium text-primary-foreground" : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                        )}
                    >
                        {item.label}
                    </button>
                ))}
            </div>
            <div role="tabpanel">{active?.children}</div>
        </div>
    );
}
