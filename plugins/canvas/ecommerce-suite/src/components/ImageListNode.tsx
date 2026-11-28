import { useState } from "../runtime-react";
import type { CanvasNodeContext } from "../../../sdk/src/types";
import { buildShotCardOps, indexDownstreamBySlot } from "../pipeline";
import { DEFAULT_BRIEF, type PlanMasterMetadata, type ShotCardMetadata } from "../types";

/**
 * A 版链路第 3 步：每张图安排。
 * 只做两件事：列出每张图（讲什么、图片上的文字是什么、出没出图），
 * 以及逐张建「单张图」节点。出图在单张图节点上进行，这里不提交任何生图。
 */
export function ImageListNodeContent({ ctx }: { ctx: CanvasNodeContext }) {
    const rawMeta = (ctx.node.metadata || {}) as Partial<PlanMasterMetadata>;
    const brief = { ...DEFAULT_BRIEF, ...(rawMeta.brief || {}) };
    const plan = rawMeta.plan || null;
    const rawPlanJson = rawMeta.rawPlanJson || (plan ? JSON.stringify(plan, null, 2) : "");
    const [msg, setMsg] = useState(rawMeta.statusMessage || "");
    const [err, setErr] = useState("");

    const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

    // 下游单张图节点的状态：建没建、出没出图
    const cardIdBySlot = indexDownstreamBySlot(ctx, "ecommerce:shot-card");
    const cardMetaBySlot = new Map<number, ShotCardMetadata>();
    for (const node of ctx.getDownstream()) {
        if (node.type !== "ecommerce:shot-card") continue;
        const meta = (node.metadata || {}) as ShotCardMetadata;
        if (typeof meta.slotIndex === "number") cardMetaBySlot.set(meta.slotIndex, meta);
    }
    const shots = plan?.shots || [];
    const doneCount = shots.filter((_, idx) => cardMetaBySlot.get(idx + 1)?.shot?.generatedImageUrl).length;

    const handleBuildOne = (slotIndex: number) => {
        setErr("");
        if (!plan?.shots?.length) {
            setErr("还没有方案数据，请回到「方案确认」节点重新生成本节点。");
            return;
        }
        const { ops } = buildShotCardOps({
            planNodeId: ctx.node.id,
            planNodePosition: ctx.node.position,
            planNodeWidth: ctx.node.width,
            plan,
            rawPlanJson,
            brief,
            existingByIndex: cardIdBySlot,
            onlySlotIndex: slotIndex,
        });
        ctx.applyOps(ops);
        setMsg(
            cardIdBySlot.has(slotIndex)
                ? `第 ${slotIndex} 张的单张图节点已更新（方案有改动时用它同步）。`
                : `已在右侧建好第 ${slotIndex} 张的单张图节点。在那张图上改文字和画面描述，确认后只生成这一张。`,
        );
    };

    return (
        <div className="ec-node" data-canvas-no-zoom style={{ color: ctx.theme.node.text }}>
            <div className="ec-header">
                <div className="ec-title">🗂️ 每张图安排 ({shots.length} 张)</div>
                <span className={`ec-badge ${doneCount === shots.length && shots.length > 0 ? "ec-badge-ok" : "ec-badge-warn"}`}>
                    已出图 {doneCount}/{shots.length}
                </span>
            </div>

            <div className="ec-scroll" onWheel={stop}>
                {!shots.length ? (
                    <div style={{ opacity: 0.65, padding: 12, textAlign: "center", lineHeight: 1.7 }}>
                        还没有安排。请先在「方案确认」节点点「下一步：生成每张图安排」。
                    </div>
                ) : (
                    shots.map((shot, idx) => {
                        const slotIndex = idx + 1;
                        const cardMeta = cardMetaBySlot.get(slotIndex);
                        const built = Boolean(cardMeta);
                        const done = Boolean(cardMeta?.shot?.generatedImageUrl);
                        return (
                            <div key={shot.id || idx} className="ec-shot-item" style={{ marginBottom: 6 }}>
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontWeight: 600 }}>
                                    <span>
                                        主图{slotIndex} · {shot.role || ""}
                                    </span>
                                    <span className={`ec-badge ${done ? "ec-badge-ok" : built ? "ec-badge-warn" : ""}`} style={{ fontSize: 10 }}>
                                        {done ? "已出图" : built ? "待出图" : "还没建"}
                                    </span>
                                </div>
                                <div style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>{shot.task}</div>
                                {shot.copy?.title && (
                                    <div style={{ fontSize: 11, color: "#3b82f6", marginTop: 2 }}>
                                        图片上的文字：{shot.copy.title}
                                        {shot.copy.tag ? `　${shot.copy.tag}` : ""}
                                    </div>
                                )}
                                <div style={{ fontSize: 10, opacity: 0.6, marginTop: 2 }}>
                                    文字做法：{shot.text_render === "no_added_text" ? "不让 AI 写字（后期加字）" : shot.text_render === "overlay_later" ? "先出干净画面，再加字" : shot.text_render}
                                </div>
                                <button
                                    type="button"
                                    className={`ec-btn ${built ? "" : "ec-btn-primary"}`}
                                    style={{ marginTop: 6, width: "100%" }}
                                    onClick={() => handleBuildOne(slotIndex)}
                                >
                                    {built ? `更新第 ${slotIndex} 张的单张图节点` : `建这张图 →`}
                                </button>
                            </div>
                        );
                    })
                )}
                {err && <div className="ec-alert ec-alert-err">{err}</div>}
                {msg && !err && <div className="ec-alert ec-alert-ok">{msg}</div>}
            </div>

            <div className="ec-footer">
                <div style={{ fontSize: 10, opacity: 0.65, lineHeight: 1.5 }}>
                    逐张来：建一张 → 在单张图节点上改文字和画面描述 → 只生成这一张 → 回这里建下一张。这里不会提交任何生图。全部出完后，回到「方案确认」节点导出成品包。
                </div>
            </div>
        </div>
    );
}
