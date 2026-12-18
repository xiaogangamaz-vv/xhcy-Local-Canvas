import { useCallback, useEffect, useRef, useState } from "react";
import { Link2, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { AUTOLINK_MAX_PER_PROMPT, buildAutoLinkCandidates, matchAutoLink, type AutoLinkMatch } from "@/lib/canvas/autolink";
import { loadSubjectLibrary, type Subject } from "@/lib/canvas/subject-library";
import type { CanvasNodeData } from "@/types/canvas";

const ENABLED_KEY = "xhcy-autolink-enabled";

type UseAutoLinkOptions = {
    nodeId: string;
    prompt: string;
    nodes: CanvasNodeData[];
    /** 已连入本面板的参考节点 id（提及表/配置输入），这些不再自动引用。 */
    linkedIds: ReadonlySet<string>;
    /** 真建连线并返回要追加到提示词尾的提及 token（标签或 @[node:id]）；失败返回 null。 */
    onLink?: (sourceNodeId: string) => string | null;
    /** 逐个移除：断开连线（页面层删线改写会同步清掉提示词里的芯片/标签）。 */
    onUnlink?: (sourceNodeId: string) => void;
    /** 把 token 追加进提示词（面板的 updatePrompt / composer 的 onChange）。 */
    appendPrompt: (nextPrompt: string) => void;
};

type LinkedEntry = AutoLinkMatch & { token: string };

/**
 * AutoLink 智能引用接线（节点提示词面板与配置 composer 共用）：
 * 输入停顿后按名称/主体/标签匹配画布素材，命中即真建连线 + 尾部追加
 * 提及 token（芯片形态复用既有提及结构）。可关闭（localStorage 记忆）、
 * 可逐个移除（移除后本会话不再自动引用同一素材）；手动删芯片同样视为
 * 移除，不会反复加回。面板刚打开时的存量提示词不触发，只认打开后的输入。
 */
export function useAutoLink({ nodeId, prompt, nodes, linkedIds, onLink, onUnlink, appendPrompt }: UseAutoLinkOptions) {
    const [enabled, setEnabledState] = useState(() => {
        try {
            return window.localStorage.getItem(ENABLED_KEY) !== "off";
        } catch {
            return true;
        }
    });
    const [subjects, setSubjects] = useState<Subject[]>([]);
    const [linked, setLinked] = useState<LinkedEntry[]>([]);
    const dismissedRef = useRef<Set<string>>(new Set());
    const initialPromptRef = useRef<{ nodeId: string; prompt: string } | null>(null);
    const promptRef = useRef(prompt);
    promptRef.current = prompt;
    const appendRef = useRef(appendPrompt);
    appendRef.current = appendPrompt;
    const onLinkRef = useRef(onLink);
    onLinkRef.current = onLink;

    useEffect(() => {
        let cancelled = false;
        void loadSubjectLibrary()
            .then((loaded) => {
                if (!cancelled && !loaded.corrupt) setSubjects(loaded.subjects);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, []);

    // 切节点重置会话状态（已引用/忽略清单只属于当前面板会话）。
    useEffect(() => {
        dismissedRef.current = new Set();
        setLinked([]);
        initialPromptRef.current = { nodeId, prompt: promptRef.current };
    }, [nodeId]);

    const setEnabled = useCallback((next: boolean) => {
        setEnabledState(next);
        try {
            window.localStorage.setItem(ENABLED_KEY, next ? "on" : "off");
        } catch {
            // 本地存储不可用时只影响记忆，不挡开关本身。
        }
    }, []);

    // 手动删芯片/断线后：自动引用条目随之消失并记入忽略，避免下一轮又加回来。
    useEffect(() => {
        setLinked((current) => {
            const kept = current.filter((entry) => linkedIds.has(entry.nodeId) && prompt.includes(entry.token));
            if (kept.length === current.length) return current;
            for (const entry of current) if (!kept.includes(entry)) dismissedRef.current.add(entry.nodeId);
            return kept;
        });
    }, [linkedIds, prompt]);

    useEffect(() => {
        if (!enabled || !onLinkRef.current) return;
        if (initialPromptRef.current?.nodeId === nodeId && prompt === initialPromptRef.current.prompt) return;
        const timer = window.setTimeout(() => {
            const currentPrompt = promptRef.current;
            const exclude = new Set<string>([nodeId, ...linkedIds, ...linked.map((entry) => entry.nodeId)]);
            const candidates = buildAutoLinkCandidates(nodes, subjects, exclude);
            const room = AUTOLINK_MAX_PER_PROMPT - linked.length;
            if (room <= 0) return;
            const matches = matchAutoLink(currentPrompt, candidates, { max: room, dismissed: dismissedRef.current });
            if (!matches.length) return;
            let nextPrompt = currentPrompt;
            const added: LinkedEntry[] = [];
            for (const match of matches) {
                const token = onLinkRef.current?.(match.nodeId);
                if (!token) {
                    // 建连线失败/无标签：记入忽略防重试刷屏，失败不冒充已引用。
                    dismissedRef.current.add(match.nodeId);
                    continue;
                }
                nextPrompt = `${nextPrompt.replace(/\s+$/, "")} ${token} `;
                added.push({ ...match, token });
            }
            if (!added.length) return;
            setLinked((current) => [...current, ...added]);
            appendRef.current(nextPrompt);
        }, 700);
        return () => window.clearTimeout(timer);
        // linked 变化会重跑一轮：已引用在 exclude 里，不会重复加。
    }, [enabled, linked, linkedIds, nodeId, nodes, prompt, subjects]);

    const remove = useCallback(
        (entry: LinkedEntry) => {
            dismissedRef.current.add(entry.nodeId);
            setLinked((current) => current.filter((item) => item.nodeId !== entry.nodeId));
            onUnlink?.(entry.nodeId);
        },
        [onUnlink],
    );

    return { enabled, setEnabled, linked, remove };
}

/** AutoLink 状态条：开关 + 本次自动引用的素材（逐个可移除，命中词显形）。 */
export function AutoLinkBar({ autoLink, theme }: { autoLink: ReturnType<typeof useAutoLink>; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const { t } = useTranslation();
    return (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]" style={{ color: theme.node.muted }}>
            <button
                type="button"
                aria-pressed={autoLink.enabled}
                className="flex items-center gap-1 rounded-full border px-2 py-0.5 transition hover:opacity-80"
                style={{ borderColor: autoLink.enabled ? theme.selection.stroke : theme.toolbar.border, color: autoLink.enabled ? theme.selection.stroke : theme.node.muted, background: autoLink.enabled ? theme.toolbar.activeBg : "transparent" }}
                title={t("canvas.autoLink.hint", { defaultValue: "输入提示词时按名称/主体/标签自动引用画布上的相关素材（真连线+提及芯片），可逐个移除" })}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={() => autoLink.setEnabled(!autoLink.enabled)}
            >
                <Link2 className="size-3" />
                {t("canvas.autoLink.label", { defaultValue: "智能引用" })}
                {autoLink.enabled ? t("canvas.autoLink.on", { defaultValue: "开" }) : t("canvas.autoLink.off", { defaultValue: "关" })}
            </button>
            {autoLink.linked.map((entry) => (
                <span
                    key={entry.nodeId}
                    className="flex max-w-56 items-center gap-1 rounded-full border px-2 py-0.5"
                    style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                    title={t("canvas.autoLink.matched", { keyword: entry.keyword, title: entry.title, defaultValue: "命中「{{keyword}}」自动引用了「{{title}}」" })}
                >
                    <span className="truncate">
                        {entry.title}
                        <span className="opacity-55"> · {entry.keyword}</span>
                    </span>
                    <button
                        type="button"
                        aria-label={t("canvas.autoLink.remove", { title: entry.title, defaultValue: "移除自动引用「{{title}}」" })}
                        className="grid size-4 shrink-0 place-items-center rounded-full transition hover:bg-black/10 dark:hover:bg-white/10"
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => autoLink.remove(entry)}
                    >
                        <X className="size-3" />
                    </button>
                </span>
            ))}
        </div>
    );
}
