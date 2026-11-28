import { useState } from "../runtime-react";
import type { CanvasNodeContext } from "../../../sdk/src/types";
import { reviewPlanJson } from "../pipeline";
import { driverLabel } from "../local-skill";
import { createZip, downloadBlob, fetchImageBytes, imageName, safeFileBase, textBytes } from "../pack";
import { DEFAULT_BRIEF, type EcommercePlan, type PlanMasterMetadata, type ReviewProblem, type ShotCardMetadata } from "../types";

export function PlanMasterNodeContent({ ctx }: { ctx: CanvasNodeContext }) {
    const rawMeta = (ctx.node.metadata || {}) as Partial<PlanMasterMetadata>;
    const brief = { ...DEFAULT_BRIEF, ...(rawMeta.brief || {}) };
    const plan: EcommercePlan | null = rawMeta.plan || null;
    const rawPlanJson = rawMeta.rawPlanJson || (plan ? JSON.stringify(plan, null, 2) : "");
    const problems: ReviewProblem[] = rawMeta.problems || [];
    const ok = Boolean(rawMeta.ok);

    const [tab, setTab] = useState<"shots" | "style" | "evidence" | "json">("shots");
    const [showGate, setShowGate] = useState(false);
    const [jsonDraft, setJsonDraft] = useState(rawPlanJson);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState(rawMeta.statusMessage || "");
    const [err, setErr] = useState("");

    const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

    const blockingProblems = problems.filter((p) => p.severity !== "hint");
    const hintProblems = problems.filter((p) => p.severity === "hint");

    const updateMeta = (patch: Partial<PlanMasterMetadata>) => {
        ctx.updateMetadata(patch as unknown as Record<string, unknown>);
    };

    const handleReReviewJson = async () => {
        setErr("");
        if (!jsonDraft.trim()) {
            setErr("请先粘贴方案 JSON。");
            return;
        }
        setBusy(true);
        setMsg("正在调用 ComfyUI Skill 节点确认 JSON...");
        try {
            const res = await reviewPlanJson({
                comfyUrl: brief.comfyUrl,
                brief,
                planJson: jsonDraft,
                onEvent: (e) => setMsg(e.message),
            });
            updateMeta({
                plan: res.plan,
                rawPlanJson: res.rawPlanJson,
                problems: res.problems,
                ok: res.ok,
                reviewText: res.reviewText,
                driver: res.driver ?? rawMeta.driver ?? null,
                quality: res.quality ?? null,
                status: res.ok ? "ready" : "error",
                statusMessage: res.ok ? "JSON 确认通过！" : "JSON 存在阻断问题，请修正。",
            });
            setMsg(res.ok ? "确认通过！" : "存在阻断问题");
            setTab("shots");
        } catch (error) {
            setErr(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    const handleExportPack = async () => {
        setErr("");
        setBusy(true);
        setMsg("正在打包交付文件...");
        try {
            const cards = ctx
                .getNodes()
                .filter((node) => node.type === "ecommerce:shot-card")
                .sort((a, b) => ((a.metadata as ShotCardMetadata)?.slotIndex || 0) - ((b.metadata as ShotCardMetadata)?.slotIndex || 0));
            const entries: Array<{ name: string; data: Uint8Array }> = [];
            const mapping: string[] = [];
            let count = 0;
            for (const card of cards) {
                const meta = (card.metadata || {}) as ShotCardMetadata;
                const url = meta?.shot?.generatedImageUrl;
                if (!url) continue;
                count += 1;
                const name = imageName(meta.slotIndex || count, meta.shot?.role);
                entries.push({ name: `images/${name}`, data: await fetchImageBytes(url) });
                mapping.push(`${name}  ← 第${meta.slotIndex || count}张 ${meta.shot?.role || ""} ${meta.shot?.copy?.title || ""}`.trim());
            }
            if (!count) throw new Error("还没有已生成的图片，先出图再导出。");

            const gate = rawMeta.quality;
            const info = [
                `商品：${brief.productName || "未命名"}`,
                `平台：${brief.platform}　用途：${brief.placement}　张数：${count}`,
                `生成引擎：${brief.engine === "comfy" ? "ComfyUI 技能包" : "画布渠道（直连）"}`,
                `导出时间：${new Date().toLocaleString()}`,
                "",
                "【文件命名对照】",
                ...mapping,
                "",
                gate
                    ? `【出图前检查】${gate.pass ? "五项全部通过" : "有项目未通过，慎用"}`
                    : "【出图前检查】未评估",
                gate && gate.blockers.length ? `硬性阻断 ${gate.blockers.length} 条，见《检查记录.txt》` : "",
                "",
                "【注意】图片内容仍需人工核验：产品外观是否与实物一致、有无乱码文字、平台规则是否满足。",
            ]
                .filter((line) => line !== undefined)
                .join("\n");

            entries.push({ name: "方案.json", data: textBytes(rawPlanJson || "{}") });
            if (gate?.selfReview) entries.push({ name: "检查记录.txt", data: textBytes(gate.selfReview) });
            entries.push({ name: "交付说明.txt", data: textBytes(info) });

            const zip = createZip(entries);
            downloadBlob(zip, `${safeFileBase(brief.productName)}_套图_${count}张.zip`);
            setMsg(`已导出 ${count} 张图 + 方案 + 检查记录。`);
        } catch (error) {
            setErr(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    // A 版链路：本节点只负责“确认”，下一步生成独立的「每张图安排」节点，出图在单张图节点上逐张进行。
    const handleSpawnImageList = () => {
        if (!plan?.shots?.length) {
            setErr("当前还没有方案，先在「商品信息」节点出方案。");
            return;
        }
        if (blockingProblems.length > 0) {
            setErr("还有必须先改的问题，改好前不能进入下一步。");
            return;
        }
        // 出图前检查：没全过先拦一次（可以强推，但要自己认）
        const gate = rawMeta.quality;
        if (gate && !gate.pass) {
            const failing = gate.dimensions.filter((d) => d.score < 80).map((d) => d.label).join("、");
            const okConfirm = window.confirm(
                `出图前检查没全过：${failing || "有项目未通过"} 还没通过。\n${gate.blockers.length ? `另有 ${gate.blockers.length} 条必须先改的问题。\n` : ""}仍然要继续吗？（建议先按上面提示改好再继续）`,
            );
            if (!okConfirm) return;
        }

        const existing = ctx.getDownstream().find((node) => node.type === "ecommerce:image-list");
        const listMeta: PlanMasterMetadata = {
            brief,
            plan,
            rawPlanJson,
            problems,
            ok,
            reviewText: rawMeta.reviewText || "",
            driver: rawMeta.driver ?? null,
            quality: rawMeta.quality ?? null,
            status: "ready",
            statusMessage: "逐张来：点某一行的「建这张图」，在单张图节点上改好文字和画面描述，再只生成这一张。",
        };
        if (existing) {
            ctx.applyOps([{ type: "update_node", id: existing.id, metadata: listMeta as unknown as Record<string, unknown> }]);
            setMsg("右侧「每张图安排」已更新。在那里逐张建图、出图。");
            return;
        }
        const listId = `ecom-list-${Date.now()}`;
        ctx.applyOps([
            {
                type: "add_node",
                id: listId,
                nodeType: "ecommerce:image-list",
                title: `每张图安排 · ${brief.productName || "未命名商品"}`,
                x: ctx.node.position.x + ctx.node.width + 60,
                y: ctx.node.position.y,
                width: 400,
                height: 540,
                metadata: listMeta as unknown as Record<string, unknown>,
            },
            { type: "connect_nodes", fromNodeId: ctx.node.id, toNodeId: listId },
        ]);
        setMsg("已生成右侧「每张图安排」节点。在那里逐张建图、出图，这里不用再操作了。");
    };

    const handleExportJson = () => {
        const blob = new Blob([rawPlanJson], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${plan?.product_name || "ecommerce_plan"}.json`;
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="ec-node" data-canvas-no-zoom style={{ color: ctx.theme.node.text }}>
            <div className="ec-header">
                <div className="ec-title">📋 方案确认 ({plan?.shots?.length || 0} 张)</div>
                <span className={`ec-badge ${ok && blockingProblems.length === 0 ? "ec-badge-ok" : "ec-badge-err"}`}>
                    {ok && blockingProblems.length === 0 ? "确认通过" : `阻断 (${blockingProblems.length})`}
                </span>
            </div>

            {rawMeta.quality && (
                <div className={`ec-gate ${rawMeta.quality.pass ? "ec-gate-pass" : "ec-gate-fail"}`}>
                    <div className="ec-gate-head" onClick={() => setShowGate(!showGate)}>
                        <span>
                            出图前检查：
                            {rawMeta.quality.pass ? "五项全部通过" : `有 ${rawMeta.quality.dimensions.filter((d) => d.score < 80).length} 项要改`}
                        </span>
                        <span style={{ opacity: 0.65 }}>{showGate ? "收起" : "展开"}</span>
                    </div>
                    {rawMeta.driver && (
                        <div className="ec-gate-driver">
                            这套图主要打：{driverLabel(rawMeta.driver.primary)}
                            {rawMeta.driver.secondary ? ` + ${driverLabel(rawMeta.driver.secondary)}` : ""}
                        </div>
                    )}
                    {showGate && (
                        <>
                            <div className="ec-gate-dims">
                                {rawMeta.quality.dimensions.map((dim) => (
                                    <div key={dim.key} className="ec-gate-dim">
                                        <span>{dim.label}</span>
                                        <span style={{ color: dim.score >= 80 ? "#10b981" : "#ef4444", fontWeight: 600 }}>{dim.score >= 80 ? "通过" : "要改"}</span>
                                    </div>
                                ))}
                            </div>
                            {rawMeta.driver?.top3?.length ? (
                                <ol className="ec-gate-top3">
                                    {rawMeta.driver.top3.map((reason, index) => (
                                        <li key={index}>
                                            {reason.feature}
                                            {reason.benefit ? ` → ${reason.benefit}` : ""}
                                        </li>
                                    ))}
                                </ol>
                            ) : null}
                            <pre className="ec-gate-review">{rawMeta.quality.selfReview}</pre>
                        </>
                    )}
                </div>
            )}

            {/* Tabs */}
            <div style={{ display: "flex", gap: 4 }}>
                {(
                    [
                        ["shots", "每张图安排"],
                        ["style", "全套统一要求"],
                        ["evidence", "卖点依据"],
                        ["json", "JSON导入/编辑"],
                    ] as const
                ).map(([k, label]) => (
                    <button
                        key={k}
                        type="button"
                        className={`ec-btn ${tab === k ? "ec-btn-primary" : ""}`}
                        style={{ flex: 1, padding: "4px 6px", fontSize: 11 }}
                        onClick={() => setTab(k)}
                    >
                        {label}
                    </button>
                ))}
            </div>

            <div className="ec-scroll" onWheel={stop}>
                {blockingProblems.length > 0 && (
                    <div className="ec-alert ec-alert-err">
                        <strong>必须先改的问题（改好前不能出图）：</strong>
                        {blockingProblems.map((p, i) => (
                            <div key={i}>• [{p.code}] {p.message}</div>
                        ))}
                    </div>
                )}

                {hintProblems.length > 0 && (
                    <div className="ec-alert ec-alert-warn">
                        <strong>提示：</strong>
                        {hintProblems.map((p, i) => (
                            <div key={i}>• [{p.code}] {p.message}</div>
                        ))}
                    </div>
                )}

                {tab === "shots" && (
                    <div className="ec-shot-list">
                        {!plan?.shots?.length ? (
                            <div style={{ opacity: 0.65, padding: 12, textAlign: "center" }}>
                                左边「商品信息」节点点「出方案」，这里就会出现每张图各自讲什么。
不满意的部分，回去改卖点再点一次就行（一次只花 1 次对话）。</div>
                        ) : (
                            plan.shots.map((s, idx) => (
                                <div key={s.id || idx} className="ec-shot-item">
                                    <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                                        <span>#{idx + 1} · {s.role} {s.purpose ? `(${s.purpose})` : ""}</span>
                                        <span style={{ fontSize: 10, opacity: 0.7 }}>{s.text_render}</span>
                                    </div>
                                    <div style={{ fontSize: 11, opacity: 0.85 }}>{s.task}</div>
                                    {s.copy?.title && (
                                        <div style={{ fontSize: 11, color: "#3b82f6" }}>图片上的文字：{s.copy.title}</div>
                                    )}
                                </div>
                            ))
                        )}
                    </div>
                )}

                {tab === "style" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {plan?.style_lock ? (
                            Object.entries(plan.style_lock).map(([k, v]) => (
                                <div key={k} className="ec-shot-item">
                                    <strong style={{ fontSize: 11 }}>{k}</strong>
                                    <div style={{ fontSize: 11, opacity: 0.85 }}>
                                        {Array.isArray(v) ? v.join("、") : String(v || "")}
                                    </div>
                                </div>
                            ))
                        ) : (
                            <div style={{ opacity: 0.6 }}>暂无 style_lock 字段</div>
                        )}
                    </div>
                )}

                {tab === "evidence" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {plan?.evidence_ledger?.length ? (
                            plan.evidence_ledger.map((ev, i) => (
                                <div key={i} className="ec-shot-item">
                                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                                        <strong>{ev.claim}</strong>
                                        <span className={`ec-badge ${ev.status === "confirmed" || ev.status === "supported" ? "ec-badge-ok" : "ec-badge-warn"}`}>
                                            {ev.status}
                                        </span>
                                    </div>
                                    <div style={{ fontSize: 10, opacity: 0.7 }}>来源：{ev.source}</div>
                                </div>
                            ))
                        ) : (
                            <div style={{ opacity: 0.6 }}>暂无卖点依据记录</div>
                        )}
                    </div>
                )}

                {tab === "json" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, height: "100%" }}>
                        <textarea
                            className="ec-textarea"
                            style={{ flex: 1, minHeight: 240, fontFamily: "monospace", fontSize: 11 }}
                            value={jsonDraft}
                            onChange={(e) => setJsonDraft(e.target.value)}
                            placeholder="粘贴 ComfyUI-EcommerceSkill 方案 JSON..."
                        />
                        <div style={{ display: "flex", gap: 6 }}>
                            <button type="button" className="ec-btn ec-btn-primary" style={{ flex: 1 }} onClick={handleReReviewJson} disabled={busy}>
                                校验并应用 JSON
                            </button>
                            <button type="button" className="ec-btn" onClick={handleExportJson} disabled={!rawPlanJson}>
                                导出 JSON
                            </button>
                        </div>
                    </div>
                )}

                {err && <div className="ec-alert ec-alert-err">{err}</div>}
                {msg && !err && <div className="ec-alert ec-alert-ok">{msg}</div>}
            </div>

            <div className="ec-footer" style={{ flexWrap: "wrap", gap: 6 }}>
                <button
                    type="button"
                    className="ec-btn ec-btn-primary"
                    style={{ flexBasis: "100%", padding: "9px 8px" }}
                    onClick={handleSpawnImageList}
                    disabled={!plan?.shots?.length || busy}
                >
                    下一步：生成「每张图安排」→
                </button>
                <div style={{ display: "flex", gap: 4, flexBasis: "100%" }}>
                    <button type="button" className="ec-btn" style={{ flex: 1 }} title="导出 zip：图片 + 方案 + 检查记录" onClick={() => void handleExportPack()} disabled={busy}>
                        导出成品包
                    </button>
                    <button type="button" className="ec-btn" style={{ flex: 1 }} onClick={handleExportJson} disabled={!rawPlanJson}>
                        导出方案 JSON
                    </button>
                </div>
                <div style={{ fontSize: 10, opacity: 0.65, flexBasis: "100%", lineHeight: 1.5 }}>
                    这个节点只做确认：卖点依据对不对、全套风格统不统一、出图前检查过没过。出图不在这里进行 — 下一步的「每张图安排」里逐张建图、逐张出图，一次只出 1 张。
                </div>
            </div>
        </div>
    );
}
