import { useState } from "../runtime-react";
import type { CanvasNodeContext } from "../../../sdk/src/types";
import { buildShotCardOps, buildShotResultOps, indexDownstreamBySlot, reviewPlanJson, runShots, shotMapBySlot } from "../pipeline";
import { formatCost, getApiKey, getPricing } from "../settings";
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
            setErr("请先粘贴策划 JSON。");
            return;
        }
        setBusy(true);
        setMsg("正在调用 ComfyUI Skill 节点审阅 JSON...");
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
                statusMessage: res.ok ? "JSON 审阅通过！" : "JSON 存在阻断问题，请修正。",
            });
            setMsg(res.ok ? "审阅通过！" : "存在阻断问题");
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
                    ? `【质量门】最低 ${gate.lowest} 分，${gate.pass ? "五项过线" : "未过线，慎用"}`
                    : "【质量门】未评估",
                gate && gate.blockers.length ? `硬性阻断 ${gate.blockers.length} 条，见《自审记录.txt》` : "",
                "",
                "【注意】图片内容仍需人工核验：产品外观是否与实物一致、有无乱码文字、平台规则是否满足。",
            ]
                .filter((line) => line !== undefined)
                .join("\n");

            entries.push({ name: "策划.json", data: textBytes(rawPlanJson || "{}") });
            if (gate?.selfReview) entries.push({ name: "自审记录.txt", data: textBytes(gate.selfReview) });
            entries.push({ name: "交付说明.txt", data: textBytes(info) });

            const zip = createZip(entries);
            downloadBlob(zip, `${safeFileBase(brief.productName)}_套图_${count}张.zip`);
            setMsg(`已导出 ${count} 张图 + 策划 + 自审记录。`);
        } catch (error) {
            setErr(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    const handleSpawnShotCards = () => {
        if (!plan?.shots?.length) {
            setErr("当前没有可派生的镜头策划。");
            return;
        }
        // 五维质量门：未过 80 分线先拦一次（可以强推，但要自己认）
        const gate = rawMeta.quality;
        if (gate && !gate.pass) {
            const detail = gate.dimensions.map((d) => `${d.label} ${d.score}`).join(" / ");
            const ok = window.confirm(
                `质量门没过（最低 ${gate.lowest} 分，交付线 80）：${detail}\n${gate.blockers.length ? `硬性阻断 ${gate.blockers.length} 条。\n` : ""}仍然要派生卡片吗？（建议先在「自审」里按提示改）`,
            );
            if (!ok) return;
        }

        const existingByIndex = indexDownstreamBySlot(ctx, "ecommerce:shot-card");
        const { ops } = buildShotCardOps({
            planNodeId: ctx.node.id,
            planNodePosition: ctx.node.position,
            planNodeWidth: ctx.node.width,
            plan,
            rawPlanJson,
            brief,
            existingByIndex,
        });

        ctx.applyOps(ops);
        setMsg(`已派生/更新 ${plan.shots.length} 张设计卡片到右侧画布。`);
    };

    const handleBatchGenerate = async (onlySlotIndex?: number) => {
        setErr("");
        if (!plan?.shots?.length || !ok || blockingProblems.length > 0) {
            setErr("策划未通过审阅，已阻断付费生图。");
            return;
        }
        const targetSlots = onlySlotIndex
            ? [onlySlotIndex]
            : plan.shots.map((_, idx) => idx + 1);

        const pricing = getPricing();
        const costLine = formatCost([{ label: "生图", count: targetSlots.length, unit: pricing.imagePrice }]);
        const confirmText = onlySlotIndex
            ? `确认向 ComfyUI 提交第 ${onlySlotIndex} 张图（${plan.shots[onlySlotIndex - 1]?.role || ""}）的付费生图队列吗？\n本次：${costLine}`
            : `确认向 ComfyUI 提交全套 ${targetSlots.length} 张图的付费生图队列吗？\n本次：${costLine}\n（建议先测试单张附图确认风格后再批量生成）`;

        if (!window.confirm(confirmText)) return;

        setBusy(true);
        setMsg("正在准备上传参考图与提交队列...");
        try {
            const shotBySlot = shotMapBySlot(ctx, "ecommerce:shot-card");
            const { outcomes } = await runShots({
                ctx,
                comfyUrl: brief.comfyUrl,
                brief,
                planJson: rawPlanJson,
                slots: targetSlots,
                apiKey: getApiKey(),
                shotBySlot,
                onEvent: (e) => setMsg(e.message),
            });

            // 回写每张卡片的出图结果（保留用户改过的文案/提示词）
            const downstream = indexDownstreamBySlot(ctx, "ecommerce:shot-card");
            const cardIdBySlot: Record<number, string> = {};
            downstream.forEach((id, slot) => {
                cardIdBySlot[slot] = id;
            });
            const ops = buildShotResultOps({ cardIdBySlot, shotBySlot, outcomes });
            if (ops.length) ctx.applyOps(ops);

            const done = outcomes.filter((item) => item.ok).length;
            setMsg(`生图完成 (${done}/${targetSlots.length} 张)！请逐张人工核验产品外观与文字。`);
        } catch (error) {
            setErr(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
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
                <div className="ec-title">📋 策划审阅总控 ({plan?.shots?.length || 0} 张)</div>
                <span className={`ec-badge ${ok && blockingProblems.length === 0 ? "ec-badge-ok" : "ec-badge-err"}`}>
                    {ok && blockingProblems.length === 0 ? "审阅通过" : `阻断 (${blockingProblems.length})`}
                </span>
            </div>

            {rawMeta.quality && (
                <div className={`ec-gate ${rawMeta.quality.pass ? "ec-gate-pass" : "ec-gate-fail"}`}>
                    <div className="ec-gate-head" onClick={() => setShowGate(!showGate)}>
                        <span>
                            质量门：
                            {rawMeta.quality.pass ? "五项过线" : `未过线（最低 ${rawMeta.quality.lowest} 分 / 交付线 80）`}
                        </span>
                        <span style={{ opacity: 0.65 }}>{showGate ? "收起" : "展开"}</span>
                    </div>
                    {rawMeta.driver && (
                        <div className="ec-gate-driver">
                            成交驱动力：{driverLabel(rawMeta.driver.primary)}
                            {rawMeta.driver.secondary ? ` + ${driverLabel(rawMeta.driver.secondary)}` : ""}
                        </div>
                    )}
                    {showGate && (
                        <>
                            <div className="ec-gate-dims">
                                {rawMeta.quality.dimensions.map((dim) => (
                                    <div key={dim.key} className="ec-gate-dim">
                                        <span>{dim.label}</span>
                                        <span style={{ color: dim.score >= 80 ? "#10b981" : "#ef4444", fontWeight: 600 }}>{dim.score}</span>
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
                        ["shots", "分镜列表"],
                        ["style", "风格锁定"],
                        ["evidence", "事实账本"],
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
                        <strong>阻断问题（禁止提交生图）：</strong>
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
                                左边「商品资料」节点点一下 🚀 按钮，这里就会出现 8 张图各自讲什么。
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
                                        <div style={{ fontSize: 11, color: "#3b82f6" }}>文案：{s.copy.title}</div>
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
                            <div style={{ opacity: 0.6 }}>暂无证据账本记录</div>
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
                            placeholder="粘贴 ComfyUI-EcommerceSkill 策划 JSON..."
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

            <div className="ec-footer" style={{ flexWrap: "wrap" }}>
                <button
                    type="button"
                    className="ec-btn ec-btn-primary"
                    onClick={handleSpawnShotCards}
                    disabled={!plan?.shots?.length || busy}
                >
                    {plan?.shots?.length ? `② 生成 ${plan.shots.length} 张卡片` : "② 生成卡片"}
                </button>
                <div style={{ display: "flex", gap: 4 }}>
                    <button type="button" className="ec-btn" title="导出 zip：图片 + 策划 + 自审记录" onClick={() => void handleExportPack()} disabled={busy}>
                        导出交付包
                    </button>
                    <button
                        type="button"
                        className="ec-btn"
                        title="P1: 先生成第2张附图验证风格"
                        onClick={() => handleBatchGenerate(2)}
                        disabled={!ok || blockingProblems.length > 0 || !plan?.shots?.length || busy}
                    >
                        先试 1 张（省钱）
                    </button>
                    <button
                        type="button"
                        className="ec-btn"
                        onClick={() => handleBatchGenerate()}
                        disabled={!ok || blockingProblems.length > 0 || !plan?.shots?.length || busy}
                    >
                        全部出图
                    </button>
                </div>
            </div>
        </div>
    );
}
