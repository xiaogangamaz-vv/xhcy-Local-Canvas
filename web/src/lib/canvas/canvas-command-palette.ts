/**
 * 命令面板（Ctrl/Cmd+K）纯逻辑：条目过滤、分组排序与键盘导航。
 * UI 在 components/canvas/canvas-command-palette.tsx，条目组装与执行在 project.tsx；
 * 本模块不碰 DOM，规则可假数据单测（差距表 M13/M14）。
 */

export type CommandPaletteIconId =
    | "tasks"
    | "stage"
    | "board"
    | "subjects"
    | "docs"
    | "history"
    | "inspiration"
    | "agent"
    | "timeline"
    | "sidebar"
    | "minimap"
    | "settings"
    | "plugins"
    | "customActions"
    | "shortcuts"
    | "search"
    | "image"
    | "video"
    | "audio"
    | "text"
    | "config"
    | "group"
    | "character"
    | "director3d"
    | "style"
    | "sequence"
    | "memo"
    | "panorama"
    | "undo"
    | "redo"
    | "tidy"
    | "fit"
    | "upload"
    | "export"
    | "toolSelect"
    | "toolPan"
    | "duplicate"
    | "node";

export type CommandPaletteItem = {
    id: string;
    /** 分组标题（已本地化文案，分组顺序按条目首次出现）。 */
    group: string;
    title: string;
    /** 右侧提示：快捷键、类型名或计数等真实信息，不编造。 */
    hint?: string;
    /** 额外可搜词（英文/拼音），空格分隔。 */
    keywords?: string;
    icon?: CommandPaletteIconId;
    disabled?: boolean;
    /** disabled 时右侧显示的原因（优先于 hint）。 */
    disabledReason?: string;
    /**
     * 已由宿主按查询预筛（如节点内容命中 searchCanvasNodes）：
     * 标题/关键词不含查询词也保留，避免内容命中被二次过滤掉。
     */
    preMatched?: boolean;
};

export type CommandPaletteGroup<T extends CommandPaletteItem = CommandPaletteItem> = {
    group: string;
    items: T[];
};

/** 命中分：标题前缀 0 < 标题包含 1 < 关键词包含 2 < 预筛命中 3；未命中 null。 */
function matchScore(item: CommandPaletteItem, needle: string): number | null {
    const title = item.title.toLowerCase();
    if (title.startsWith(needle)) return 0;
    if (title.includes(needle)) return 1;
    if ((item.keywords || "").toLowerCase().includes(needle)) return 2;
    if (item.preMatched) return 3;
    return null;
}

/**
 * 过滤并分组。空查询返回全部（原分组序、原条目序）；
 * 有查询时组内按命中分排序（同分保原序），分组按组内最佳分排序，
 * 这样搜节点名时「定位节点」组会浮到前面，而不是埋在动作组后面。
 */
export function filterCommandPaletteItems<T extends CommandPaletteItem>(items: T[], query: string): Array<CommandPaletteGroup<T>> {
    const needle = query.trim().toLowerCase();
    const groupOrder: string[] = [];
    const byGroup = new Map<string, Array<{ item: T; score: number; index: number }>>();
    items.forEach((item, index) => {
        const score = needle ? matchScore(item, needle) : 0;
        if (score === null) return;
        if (!byGroup.has(item.group)) {
            byGroup.set(item.group, []);
            groupOrder.push(item.group);
        }
        byGroup.get(item.group)!.push({ item, score, index });
    });
    const groups = groupOrder.map((group) => {
        const entries = byGroup.get(group)!;
        if (needle) entries.sort((a, b) => a.score - b.score || a.index - b.index);
        return { group, items: entries.map((entry) => entry.item), best: Math.min(...entries.map((entry) => entry.score)) };
    });
    if (needle) groups.sort((a, b) => a.best - b.best || groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group));
    return groups.map(({ group, items: groupItems }) => ({ group, items: groupItems }));
}

/** 扁平化分组结果，供键盘上下移动按一维下标走。 */
export function flattenCommandPaletteGroups<T extends CommandPaletteItem>(groups: Array<CommandPaletteGroup<T>>): T[] {
    return groups.flatMap((group) => group.items);
}

/**
 * 键盘上下移动：跳过 disabled 条目并环绕；全部 disabled 或空列表返回 -1。
 * current 不在可选项上（如刚过滤完）时从头/尾找第一个可选项。
 */
export function moveCommandPaletteIndex(items: CommandPaletteItem[], current: number, delta: 1 | -1): number {
    if (!items.length) return -1;
    for (let step = 1; step <= items.length; step += 1) {
        const next = (((current + delta * step) % items.length) + items.length) % items.length;
        if (!items[next].disabled) return next;
    }
    return -1;
}

/** 首个可执行条目下标（打开/过滤后默认高亮）；无可执行返回 -1。 */
export function firstEnabledCommandIndex(items: CommandPaletteItem[]): number {
    return items.findIndex((item) => !item.disabled);
}
