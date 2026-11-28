// 姿势 / 服装 / 人像参考库（本地图库 vendor/ai-pose-gallery-zh，通过 /pose-gallery 静态访问）
// 选中的图会作为参考图喂给电商单张图（customRefDataUrl），不需要手动存图再上传。
import { useEffect, useState } from "../runtime-react";
import type { CanvasNodeContext } from "../../../sdk/src/types";

type LibKind = "pose" | "costume" | "portrait";

type GalleryItem = {
    id: string;
    kind: LibKind;
    title: string;
    category: string;
    detail: string;
    thumb: string;
    full: string;
    searchText: string;
};

type RawRecord = Record<string, unknown>;

const LIB_META: Record<LibKind, { file: string; label: string; icon: string }> = {
    pose: { file: "pose-zh.json", label: "姿势", icon: "🧍" },
    costume: { file: "costume-zh.json", label: "服装", icon: "👗" },
    portrait: { file: "portrait-zh.json", label: "人像", icon: "🙂" },
};

// 安全模式：默认隐藏成人向分类（与上游图库默认一致）
const SFW_BLOCK = new Set(["全身单人・性感系", "双人缠绵", "内衣・睡衣", "泳装・度假", "性感穿搭"]);

const cache = new Map<LibKind, GalleryItem[]>();
const PAGE_SIZE = 36;

function str(value: unknown): string {
    return typeof value === "string" ? value : value == null ? "" : String(value);
}

function normalize(kind: LibKind, raw: RawRecord): GalleryItem | null {
    const thumbPath = str(raw["缩略图"]);
    const fullPath = str(raw["原图"]) || str(raw["预览图"]) || thumbPath;
    if (!thumbPath) return null;
    if (kind === "pose") {
        return {
            id: str(raw["id"]),
            kind,
            title: str(raw["姿势名称"]) || str(raw["id"]),
            category: str(raw["体系"]),
            detail: [str(raw["分类"]), str(raw["角度"])].filter(Boolean).join(" · "),
            thumb: `/pose-gallery/${thumbPath}`,
            full: `/pose-gallery/${fullPath}`,
            searchText: str(raw["检索"]).toLowerCase(),
        };
    }
    if (kind === "costume") {
        return {
            id: str(raw["id"]),
            kind,
            title: str(raw["服装名称"]) || str(raw["id"]),
            category: str(raw["分类"]),
            detail: Array.isArray(raw["标签"]) ? (raw["标签"] as string[]).slice(0, 4).join(" · ") : "",
            thumb: `/pose-gallery/${thumbPath}`,
            full: `/pose-gallery/${fullPath}`,
            searchText: str(raw["检索"]).toLowerCase(),
        };
    }
    return {
        id: str(raw["id"]),
        kind,
        title: str(raw["标题"]) || str(raw["发型名称"]) || str(raw["id"]),
        category: str(raw["分区"]),
        detail: str(raw["发长"]),
        thumb: `/pose-gallery/${thumbPath}`,
        full: `/pose-gallery/${fullPath}`,
        searchText: str(raw["检索"]).toLowerCase(),
    };
}

export function PoseReferenceNodeContent({ ctx }: { ctx: CanvasNodeContext }) {
    const meta = (ctx.node.metadata || {}) as {
        kind?: LibKind;
        keyword?: string;
        category?: string;
        sfw?: boolean;
        picked?: { id: string; title: string; full: string; thumb: string };
    };
    const kind: LibKind = meta.kind || "pose";
    const keyword = meta.keyword || "";
    const category = meta.category || "";
    const sfw = meta.sfw !== false;

    const [items, setItems] = useState<GalleryItem[]>(cache.get(kind) || []);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [page, setPage] = useState(0);
    const [msg, setMsg] = useState("");

    useEffect(() => {
        let cancelled = false;
        const cached = cache.get(kind);
        if (cached) {
            setItems(cached);
            return;
        }
        setLoading(true);
        setError("");
        fetch(`/pose-gallery/data/${LIB_META[kind].file}`, { cache: "force-cache" })
            .then((res) => {
                if (!res.ok) throw new Error(`读取图库失败 (${res.status})`);
                return res.json() as Promise<RawRecord[]>;
            })
            .then((list) => {
                if (cancelled) return;
                const normalized = list.map((raw) => normalize(kind, raw)).filter(Boolean) as GalleryItem[];
                cache.set(kind, normalized);
                setItems(normalized);
            })
            .catch((err) => {
                if (!cancelled) setError(err instanceof Error ? err.message : String(err));
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [kind]);

    const filtered = items.filter((item) => {
        if (sfw && SFW_BLOCK.has(item.category)) return false;
        if (category && item.category !== category) return false;
        if (keyword && !item.searchText.includes(keyword.toLowerCase())) return false;
        return true;
    });

    const categories = Array.from(new Set(items.map((item) => item.category).filter(Boolean)));
    const shown = filtered.slice(0, (page + 1) * PAGE_SIZE);

    const update = (patch: Record<string, unknown>) => {
        ctx.updateMetadata({ ...(ctx.node.metadata || {}), ...patch } as unknown as Record<string, unknown>);
    };

    const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

    const pick = (item: GalleryItem) => {
        update({ picked: { id: item.id, title: item.title, full: item.full, thumb: item.thumb } });
        setMsg(`已选：${item.title}`);
    };

    const applyToCards = () => {
        const picked = meta.picked;
        if (!picked) {
            setError("先选一张图。");
            return;
        }
        const cards = ctx.getNodes().filter((node) => node.type === "ecommerce:shot-card");
        if (!cards.length) {
            setError("画布上还没有单张图节点，先建一张图。");
            return;
        }
        const ok = window.confirm(`把这张参考图设到 ${cards.length} 张单张图的参考图位置？\n（会覆盖单张图原有的参考图，不影响已生成结果）`);
        if (!ok) return;
        const url = `${window.location.origin}${picked.full}`;
        ctx.applyOps(
            cards.map((card) => {
                const cardMeta = (card.metadata || {}) as { shot?: Record<string, unknown> };
                return {
                    type: "update_node" as const,
                    id: card.id,
                    metadata: {
                        shot: { ...(cardMeta.shot || {}), customRefDataUrl: url, customRefName: picked.title, dirty: true },
                        proposedRefName: picked.title,
                    } as unknown as Record<string, unknown>,
                };
            }),
        );
        setMsg(`已应用到 ${cards.length} 张单张图。`);
    };

    return (
        <div className="ec-node" data-canvas-no-zoom style={{ color: ctx.theme.node.text }}>
            <div className="ec-header">
                <div className="ec-title">
                    <span>🧍 参考图库</span>
                    <span className="ec-badge ec-badge-info">{LIB_META[kind].label}</span>
                </div>
                <span className="ec-badge ec-badge-info">{filtered.length} 张</span>
            </div>

            <div className="ec-scroll" onWheel={stop}>
                <div style={{ display: "flex", gap: 4 }}>
                    {(Object.keys(LIB_META) as LibKind[]).map((key) => (
                        <button
                            key={key}
                            type="button"
                            className={`ec-btn ${kind === key ? "ec-btn-primary" : ""}`}
                            style={{ flex: 1, padding: "3px 0", fontSize: 11 }}
                            onClick={() => {
                                update({ kind: key, category: "", picked: undefined });
                                setPage(0);
                            }}
                        >
                            {LIB_META[key].icon} {LIB_META[key].label}
                        </button>
                    ))}
                </div>

                <div className="ec-row">
                    <div className="ec-field">
                        <input
                            className="ec-input"
                            value={keyword}
                            placeholder="中文/英文关键词，如 站姿 / stand"
                            onChange={(e) => {
                                update({ keyword: e.target.value });
                                setPage(0);
                            }}
                        />
                    </div>
                    <div className="ec-field" style={{ maxWidth: 140 }}>
                        <select
                            className="ec-select"
                            value={category}
                            onChange={(e) => {
                                update({ category: e.target.value });
                                setPage(0);
                            }}
                        >
                            <option value="">全部分类</option>
                            {categories.map((name) => (
                                <option key={name} value={name}>{name}</option>
                            ))}
                        </select>
                    </div>
                </div>

                <label style={{ fontSize: 10, opacity: 0.75, display: "flex", alignItems: "center", gap: 4 }}>
                    <input type="checkbox" checked={sfw} onChange={(e) => update({ sfw: e.target.checked })} />
                    安全模式（隐藏成人向分类）
                </label>

                {loading && <div style={{ fontSize: 11, opacity: 0.7 }}>正在读取图库…（首次约 2-4 秒）</div>}
                {error && <div className="ec-alert ec-alert-err" style={{ fontSize: 10 }}>{error}</div>}

                <div className="ec-pose-grid">
                    {shown.map((item) => (
                        <button
                            key={item.id}
                            type="button"
                            className={`ec-pose-cell ${meta.picked?.id === item.id ? "is-picked" : ""}`}
                            title={`${item.title}｜${item.category}`}
                            onClick={() => pick(item)}
                        >
                            <img src={item.thumb} alt={item.title} loading="lazy" />
                            <span>{item.title}</span>
                        </button>
                    ))}
                </div>

                {shown.length < filtered.length && (
                    <button type="button" className="ec-btn" onClick={() => setPage(page + 1)}>
                        加载更多（还有 {filtered.length - shown.length} 张）
                    </button>
                )}

                {meta.picked && (
                    <div className="ec-field">
                        <div className="ec-label">已选</div>
                        <img src={meta.picked.thumb} alt={meta.picked.title} style={{ width: "100%", borderRadius: 6 }} />
                        <div style={{ fontSize: 11 }}>{meta.picked.title}</div>
                    </div>
                )}
            </div>

            {msg && <div style={{ fontSize: 10, opacity: 0.75, padding: "0 8px" }}>{msg}</div>}

            <div className="ec-footer" style={{ gap: 6 }}>
                <button type="button" className="ec-btn ec-btn-primary" style={{ flex: 1 }} disabled={!meta.picked} onClick={applyToCards}>
                    设为单张图参考图
                </button>
                <button
                    type="button"
                    className="ec-btn"
                    disabled={!meta.picked}
                    onClick={() => meta.picked && navigator.clipboard?.writeText(`${window.location.origin}${meta.picked.full}`)}
                >
                    复制地址
                </button>
            </div>
        </div>
    );
}
