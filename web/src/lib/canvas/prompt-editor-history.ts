// 提示词编辑器撤销/重做栈（ComfyReel 中项 #14）：contentEditable 原生撤销在芯片程序化插入/删除后
// 不可靠，两个提及编辑器（chip-input / config-composer）共用这份值快照栈。
// 连续打字在 coalesce 窗口内合并为一步；芯片插入/删除/拖拽等结构操作强制单独一步。
export type PromptHistory = {
    past: string[];
    future: string[];
    lastPushAt: number;
};

const MAX_ENTRIES = 100;
const COALESCE_MS = 800;

export function createPromptHistory(): PromptHistory {
    return { past: [], future: [], lastPushAt: 0 };
}

/** 记录一次变更：previous 是变更前的值。structural=true 时不与打字合并。 */
export function pushPromptHistory(history: PromptHistory, previous: string, now: number, structural = false) {
    if (history.past.at(-1) === previous) return;
    if (!structural && history.past.length && now - history.lastPushAt < COALESCE_MS) {
        // 合并窗口内只更新时间戳，保留窗口开始前的快照作为撤销落点。
        history.lastPushAt = now;
        history.future = [];
        return;
    }
    history.past.push(previous);
    if (history.past.length > MAX_ENTRIES) history.past.splice(0, history.past.length - MAX_ENTRIES);
    history.future = [];
    history.lastPushAt = now;
}

export function undoPromptHistory(history: PromptHistory, current: string): string | null {
    const previous = history.past.pop();
    if (previous === undefined) return null;
    history.future.push(current);
    history.lastPushAt = 0;
    return previous;
}

export function redoPromptHistory(history: PromptHistory, current: string): string | null {
    const next = history.future.pop();
    if (next === undefined) return null;
    history.past.push(current);
    history.lastPushAt = 0;
    return next;
}

/** @提及列表独立搜索过滤：菜单内搜索词与提示词里的 @ 查询取并集过滤（任一命中字段包含全部词）。 */
export function filterMentionCandidates<T>(items: T[], queries: string[], fields: (item: T) => string): T[] {
    const terms = queries.map((query) => query.trim().toLowerCase()).filter(Boolean);
    if (!terms.length) return items;
    return items.filter((item) => {
        const haystack = fields(item).toLowerCase();
        return terms.every((term) => haystack.includes(term));
    });
}
