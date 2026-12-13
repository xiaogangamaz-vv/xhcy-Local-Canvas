import { normalizeSubjectFolder } from "@/lib/canvas/subject-library";

/**
 * 资产文件夹（#16）：与主体文件夹（subject-library 的 folder）是两套独立口径——
 * 主体 folder 组织「主体库」里的角色/场景主体，资产 folder 组织「我的资产」里的
 * 文本/图片/视频/音频资产，互不读写。路径规范化复用同一函数（嵌套路径、逐段 trim、
 * 全空 = 未分类），计数口径与主体侧一致：角标含全部子文件夹。
 */
export const normalizeAssetFolder = normalizeSubjectFolder;

export type AssetFolderNode = {
    path: string;
    name: string;
    depth: number;
    /** 角标计数：本文件夹 + 全部子文件夹里的资产数。 */
    count: number;
    directCount: number;
};

type FolderCarrier = { folder?: string };

/** 由资产身上的 folder 路径派生文件夹列表（扁平，父在子前、同层按路径字典序）；中间层即使无直属资产也出现。 */
export function listAssetFolders(assets: readonly FolderCarrier[]): AssetFolderNode[] {
    const direct = new Map<string, number>();
    for (const asset of assets) {
        const folder = normalizeAssetFolder(asset.folder);
        if (!folder) continue;
        const segments = folder.split("/");
        for (let depth = 1; depth <= segments.length; depth++) {
            const path = segments.slice(0, depth).join("/");
            if (!direct.has(path)) direct.set(path, 0);
        }
        direct.set(folder, (direct.get(folder) ?? 0) + 1);
    }
    const bySegments = (a: string, b: string) => {
        const left = a.split("/");
        const right = b.split("/");
        for (let index = 0; index < Math.min(left.length, right.length); index++) {
            if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
        }
        return left.length - right.length;
    };
    return [...direct.keys()].sort(bySegments).map((path) => {
        const prefix = `${path}/`;
        let count = 0;
        for (const [candidate, directCount] of direct) {
            if (candidate === path || candidate.startsWith(prefix)) count += directCount;
        }
        const segments = path.split("/");
        return { path, name: segments[segments.length - 1], depth: segments.length - 1, count, directCount: direct.get(path) ?? 0 };
    });
}

/** 资产是否落在某文件夹内（含子文件夹）；folder 为 undefined 表示未分类。 */
export function assetInFolder(asset: FolderCarrier, folder: string | undefined): boolean {
    const own = normalizeAssetFolder(asset.folder);
    if (folder === undefined) return own === undefined;
    return own === folder || (own?.startsWith(`${folder}/`) ?? false);
}

/**
 * 双击重命名的落位规则：trim 后为空 = 不改名并显形（返回 null，调用方提示）；
 * 与原名相同 = 无操作（返回原名，调用方不写 store）。
 */
export function resolveAssetRename(currentTitle: string, draft: string): string | null {
    const next = draft.trim();
    if (!next) return null;
    return next;
}

/** 媒体/生成时长（毫秒）→ m:ss；无有效时长返回 null（调用方显示「时长未知」或不显示，不编造 0:00）。 */
export function formatDurationMs(ms: number | undefined | null): string | null {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
    const totalSeconds = Math.round(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
