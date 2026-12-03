/**
 * 多标签页互覆的乐观检查（纯函数）：整库单 key 落盘是后写覆盖先写，这里在写入前拿「存储里
 * 现在的版本」「本标签页上次同步到的版本（base）」「本标签页即将写出的版本」三方对账，
 * 找出被其他标签页改动过的项目。检出冲突时写路径会先拦下写入并向用户报警，由用户决定
 * 覆盖还是放弃本页修改重新加载；不做实时协同，也没有锁——两个标签页在同一瞬间先后
 * 读后写的窄竞态仍可能漏检，这是乐观检查的固有边界。
 */

export type ProjectRevisionRef = { id: string; updatedAt: string };

export function detectProjectSaveConflicts(input: {
    /** 存储里当前的项目版本（刚回读的）。 */
    stored: ProjectRevisionRef[];
    /** 存储里当前的删除墓碑项目 id 集。 */
    storedDeletedIds: ReadonlySet<string>;
    /** 本标签页即将写出的项目版本。 */
    outgoing: ProjectRevisionRef[];
    /** 本标签页的同步基线：projectId -> 上次同步（加载或成功写入）时的 updatedAt。 */
    base: ReadonlyMap<string, string>;
}): string[] {
    const conflicts = new Set<string>();
    const outgoingById = new Map(input.outgoing.map((project) => [project.id, project]));
    const storedIds = new Set(input.stored.map((project) => project.id));

    for (const storedProject of input.stored) {
        const baseRev = input.base.get(storedProject.id);
        const outgoingProject = outgoingById.get(storedProject.id);
        if (baseRev === undefined) {
            // 本页基线里没有这个项目：它是本页加载之后被其他标签页新建的（或本页从未见过）。
            // 写出集里没有它就会被整库覆盖抹掉；写出集里有但版本不同同样是双边分叉。
            if (!outgoingProject || outgoingProject.updatedAt !== storedProject.updatedAt) conflicts.add(storedProject.id);
            continue;
        }
        if (storedProject.updatedAt !== baseRev) {
            // 存储里的版本已经不是本页基线：其他标签页在本页基线之后改过它。
            // 本页写出的版本与存储一致（理论上的同写）不算冲突，其余（本页也改了、或本页删了）都算。
            if (!outgoingProject || outgoingProject.updatedAt !== storedProject.updatedAt) conflicts.add(storedProject.id);
        }
    }

    for (const outgoingProject of input.outgoing) {
        // 本页基线里有、存储里已没有且墓碑在：其他标签页删了它，本页写回等于让它复活。
        if (input.base.has(outgoingProject.id) && !storedIds.has(outgoingProject.id) && input.storedDeletedIds.has(outgoingProject.id)) {
            conflicts.add(outgoingProject.id);
        }
    }

    return [...conflicts];
}

/** 从一份持久化 payload（JSON 字符串）里抽出项目版本、墓碑集与标题表；解析失败按空库处理。 */
export function readPersistedRevisions(payload: string | null): { projects: ProjectRevisionRef[]; deletedIds: Set<string>; titles: Map<string, string> } {
    if (!payload) return { projects: [], deletedIds: new Set(), titles: new Map() };
    try {
        const parsed = JSON.parse(payload) as { state?: { projects?: unknown; deletedProjects?: unknown } };
        const rawProjects = Array.isArray(parsed.state?.projects) ? parsed.state.projects : [];
        const projects = rawProjects.filter((item): item is ProjectRevisionRef => Boolean(item) && typeof item === "object" && typeof (item as ProjectRevisionRef).id === "string" && typeof (item as ProjectRevisionRef).updatedAt === "string");
        const titles = new Map<string, string>();
        rawProjects.forEach((item) => {
            if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" && typeof (item as { title?: unknown }).title === "string") {
                titles.set((item as { id: string }).id, (item as { title: string }).title);
            }
        });
        const deletedIds = new Set(
            Array.isArray(parsed.state?.deletedProjects)
                ? parsed.state.deletedProjects.map((item) => (item && typeof item === "object" ? (item as { id?: unknown }).id : undefined)).filter((id): id is string => typeof id === "string")
                : [],
        );
        return { projects, deletedIds, titles };
    } catch {
        return { projects: [], deletedIds: new Set(), titles: new Map() };
    }
}
