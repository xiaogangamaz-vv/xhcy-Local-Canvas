import { useState } from "../runtime-react";
import type { CanvasNodeContext } from "../../../sdk/src/types";
import { buildViewImageUrl, executeComfyPrompt, uploadDataUrlToComfy } from "../comfyui-client";
import { generateShotImageWithCanvas, inspectImage, sizeForRatio } from "../engine";
import { runQc } from "../pipeline";
import { formatCost, getApiKey, getPricing } from "../settings";
import { buildSingleShotPromptGraph, extractSaveImageOutput } from "../workflow-builder";
import {
    scanShotCopyIssues,
    type EcommercePlan,
    type ShotCardMetadata,
    type ShotSpec,
} from "../types";

function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
    });
}

export function ShotCardNodeContent({ ctx }: { ctx: CanvasNodeContext }) {
    const meta = (ctx.node.metadata || {}) as Partial<ShotCardMetadata>;
    const slotIndex = meta.slotIndex || 1;
    const comfyUrl = meta.comfyUrl || "http://127.0.0.1:8198";
    const shot: ShotSpec = meta.shot || {
        id: `shot_${slotIndex}`,
        role: "shot",
        task: "",
        composition: "",
        copy: { title: "", supports: [], tag: "" },
        text_render: "no_added_text",
        image_prompt: "",
        negative_prompt: "",
    };

    const [busy, setBusy] = useState(false);
    const [statusMsg, setStatusMsg] = useState(meta.statusMessage || "");
    const [errorMsg, setErrorMsg] = useState("");
    const [showPrompt, setShowPrompt] = useState(true);

    const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

    let platform = "Amazon";
    try {
        if (meta.planJson) {
            const p = JSON.parse(meta.planJson) as Partial<EcommercePlan>;
            if (p.platform) platform = p.platform;
        }
    } catch {
        // ignore
    }

    const copyIssues = scanShotCopyIssues(shot, platform, slotIndex);

    const updateShot = (patch: Partial<ShotSpec>) => {
        ctx.updateMetadata({
            shot: { ...shot, ...patch, dirty: true },
        } as unknown as Record<string, unknown>);
    };

    const handleUploadCustomRef = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const dataUrl = await readFileAsDataUrl(file);
        updateShot({ customRefDataUrl: dataUrl, customRefName: undefined });
    };

    const handleClearCustomRef = () => {
        updateShot({ customRefDataUrl: undefined, customRefName: undefined });
    };

    // 自动成图检查：拉回生成图 → 让对话模型对照这张图的要求挑错。1 次对话，不重新生图。
    const runQualityCheck = async (imageUrl: string, shotLike: ShotSpec) => {
        const engine = meta.engine ?? "canvas";
        if (engine === "canvas") {
            ctx.updateMetadata({ qc: { status: "checking", message: "正在检查客观项..." } } as unknown as Record<string, unknown>);
            setStatusMsg("正在检查客观项（尺寸/画幅/白底）...");
            const qc = await inspectImage(imageUrl, meta.aspectRatio);
            ctx.updateMetadata({
                qc: { status: qc.status, summary: qc.summary, issues: qc.issues, checkedAt: new Date().toLocaleTimeString() },
            } as unknown as Record<string, unknown>);
            setStatusMsg(qc.status === "pass" ? "客观项正常（内容仍需人工看）" : "客观项有提醒，请查看");
            return;
        }
        ctx.updateMetadata({ qc: { status: "checking", message: "正在成图检查..." } } as unknown as Record<string, unknown>);
        setStatusMsg("正在自动成图检查（看图对照每张图要求）...");
        try {
            const result = await runQc({
                comfyUrl,
                imageUrl,
                shot: shotLike,
                platform,
                isHero: slotIndex === 1,
                chatModel: meta.chatModel,
                apiKey: getApiKey(),
                onEvent: (evt) => setStatusMsg(evt.message),
            });
            ctx.updateMetadata({
                qc: {
                    status: result.verdict,
                    summary: result.summary,
                    issues: result.issues,
                    checkedAt: new Date().toLocaleTimeString(),
                },
            } as unknown as Record<string, unknown>);
            setStatusMsg(
                result.verdict === "pass" ? "成图检查通过" : result.verdict === "fail" ? "成图检查不合格，建议重做" : "成图检查有提醒，请查看",
            );
        } catch (err) {
            ctx.updateMetadata({
                qc: { status: "error", message: err instanceof Error ? err.message : String(err) },
            } as unknown as Record<string, unknown>);
            setStatusMsg("出图完成，但成图检查没跑起来（不影响图片本身）");
        }
    };

    type GenOverrides = {
        imagePrompt?: string;
        styleExtra?: string;
        copyTitle?: string;
        imageModel?: string;
        aspectRatio?: string;
        resolution?: string;
        skipConfirm?: boolean;
    };

    // 单张生成。overrides 用于「采纳修改建议」：修改建议里的提示词/风格/模型优先于单张图当前值。
    const runGeneration = async (overrides: GenOverrides = {}) => {
        setErrorMsg("");
        const effective: ShotSpec = {
            ...shot,
            image_prompt: overrides.imagePrompt ?? shot.image_prompt,
            style_extra: overrides.styleExtra ?? shot.style_extra,
            copy: { ...(shot.copy || { supports: [], tag: "", title: "" }), title: overrides.copyTitle ?? shot.copy?.title ?? "" },
        };
        const imageModel = overrides.imageModel || meta.imageModel || "gpt-image-2.5-flare";
        const aspectRatio = overrides.aspectRatio || meta.aspectRatio || "1:1";
        const resolution = overrides.resolution || meta.resolution || "1k";

        if (!effective.image_prompt.trim()) {
            setErrorMsg("画面描述不能为空。");
            return;
        }
        const issues = scanShotCopyIssues(effective, platform, slotIndex);
        if (issues.some((i) => i.includes("Amazon 搜索主图"))) {
            setErrorMsg("Amazon 主图规则校验未通过，请先清空主图叠字文案。");
            return;
        }
        if (!overrides.skipConfirm) {
            const pricing = getPricing();
            const cost = formatCost([
                { label: "生图", count: 1, unit: pricing.imagePrice },
                { label: "成图检查对话", count: 1, unit: pricing.chatPrice },
            ]);
            const confirmRun = window.confirm(
                `确认只重做第 ${slotIndex} 张 (${effective.role}) 吗？\n不会重新调用方案模型，也不会影响其他单张图。\n本次：${cost}`,
            );
            if (!confirmRun) return;
        }

        setBusy(true);
        setStatusMsg("正在准备单图重做...");
        try {
            // 画布直连引擎：不经过 ComfyUI，直接用画布「配置 → 渠道」里的生图模型
            if ((meta.engine ?? "canvas") === "canvas") {
                setStatusMsg("正在用画布渠道生图...");
                const dataUrl = await generateShotImageWithCanvas(ctx, {
                    prompt: [effective.image_prompt, effective.style_extra].filter(Boolean).join("\n"),
                    negativePrompt: effective.negative_prompt,
                    referenceDataUrl: effective.customRefDataUrl || meta.productImageDataUrl,
                    size: sizeForRatio(aspectRatio),
                    model: meta.canvasImageModel,
                });
                const stamp = new Date().toLocaleTimeString();
                ctx.updateMetadata({
                    status: "done",
                    statusMessage: `生成完成 (${stamp})`,
                    shot: {
                        ...effective,
                        generatedImageUrl: dataUrl,
                        generatedFilename: `canvas_shot_${String(slotIndex).padStart(2, "0")}.png`,
                        dirty: false,
                        lastUpdatedAt: stamp,
                    },
                } as unknown as Record<string, unknown>);
                setStatusMsg("生成完成，正在检查客观项...");
                await runQualityCheck(dataUrl, effective);
                return;
            }

            // Determine reference image for this card
            let refFilename = effective.customRefName || "";
            if (!refFilename && effective.customRefDataUrl) {
                setStatusMsg("正在上传单张参考图...");
                refFilename = await uploadDataUrlToComfy(
                    comfyUrl,
                    effective.customRefDataUrl,
                    `shot_${slotIndex}_ref.png`,
                );
            }
            if (!refFilename) {
                refFilename = meta.productImageName || "";
                if (!refFilename && meta.productImageDataUrl) {
                    setStatusMsg("正在上传商品主参考图...");
                    refFilename = await uploadDataUrlToComfy(
                        comfyUrl,
                        meta.productImageDataUrl,
                        "product_ref.png",
                    );
                }
            }
            if (!refFilename) {
                throw new Error("缺少参考图，请先上传商品图或本卡专用参考图。");
            }

            // Build updated planJson with only this shot edited
            let planObj: EcommercePlan;
            if (meta.planJson) {
                planObj = JSON.parse(meta.planJson) as EcommercePlan;
            } else {
                throw new Error("缺少方案 JSON，请先从方案总控派生单张图。");
            }
            if (Array.isArray(planObj.shots) && planObj.shots[slotIndex - 1]) {
                planObj.shots[slotIndex - 1] = {
                    ...planObj.shots[slotIndex - 1],
                    copy: effective.copy,
                    text_render: effective.text_render,
                    // 本卡风格补充追加在提示词末尾，只影响这一张
                    image_prompt: [effective.image_prompt, effective.style_extra].filter(Boolean).join("\n"),
                    negative_prompt: effective.negative_prompt,
                };
            }
            const updatedPlanJson = JSON.stringify(planObj, null, 2);

            const graph = buildSingleShotPromptGraph({
                editedPlanJson: updatedPlanJson,
                slotIndex,
                referenceImageFilename: refFilename,
                imageModel,
                aspectRatio,
                resolution,
                filenamePrefix: effective.save_tag || `ecom_shot_${String(slotIndex).padStart(2, "0")}`,
                apiKey: getApiKey(),
            });

            const res = await executeComfyPrompt(comfyUrl, graph, (evt) => {
                setStatusMsg(evt.message);
            });

            const imgOut = extractSaveImageOutput(res.outputs, "8");
            if (!imgOut) {
                throw new Error("ComfyUI 未返回生成图片 (SaveImage #8 输出为空)。");
            }
            const viewUrl = buildViewImageUrl(comfyUrl, imgOut.filename, imgOut.subfolder, imgOut.type);
            const prevHistory = meta.history || [];

            ctx.updateMetadata({
                planJson: updatedPlanJson,
                status: "done",
                statusMessage: `重做完成 (${new Date().toLocaleTimeString()})`,
                imageModel,
                aspectRatio,
                resolution,
                shot: {
                    ...effective,
                    customRefName: effective.customRefDataUrl ? refFilename : effective.customRefName,
                    generatedImageUrl: viewUrl,
                    generatedFilename: imgOut.filename,
                    dirty: false,
                    lastUpdatedAt: new Date().toLocaleTimeString(),
                },
                history: [
                    {
                        timestamp: new Date().toISOString(),
                        prompt: effective.image_prompt,
                        imageUrl: viewUrl,
                    },
                    ...prevHistory.slice(0, 9),
                ],
            } as unknown as Record<string, unknown>);
            setStatusMsg("单图重做完成，开始成图检查...");
            await runQualityCheck(viewUrl, effective);
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy(false);
        }
    };

    const handleRedoThisShot = () => void runGeneration();

    // agent 修改建议：先写进 metadata.proposal，用户点「采纳并生成」才真正花钱。
    const proposal = meta.proposal;
    const adoptProposal = async (andGenerate: boolean) => {
        if (!proposal) return;
        if (andGenerate) {
            const price = getPricing();
            const cost = formatCost([
                { label: "生图", count: 1, unit: price.imagePrice },
                { label: "成图检查对话", count: 1, unit: price.chatPrice },
            ]);
            const ok = window.confirm(
                `采纳修改建议并生成第 ${slotIndex} 张？\n模型 ${proposal.imageModel || meta.imageModel || "-"} · ${proposal.aspectRatio || meta.aspectRatio || "-"} · ${
                    proposal.resolution || meta.resolution || "-"
                }\n本次：${cost}`,
            );
            if (!ok) return;
        }
        const nextShot: ShotSpec = {
            ...shot,
            image_prompt: proposal.imagePrompt ?? shot.image_prompt,
            style_extra: proposal.styleExtra ?? shot.style_extra,
            copy: { ...(shot.copy || { supports: [], tag: "", title: "" }), title: proposal.copyTitle ?? shot.copy?.title ?? "" },
            dirty: true,
        };
        ctx.updateMetadata({
            shot: nextShot,
            proposal: undefined,
            imageModel: proposal.imageModel || meta.imageModel,
            aspectRatio: proposal.aspectRatio || meta.aspectRatio,
            resolution: proposal.resolution || meta.resolution,
            statusMessage: andGenerate ? "已采纳修改建议，正在生成" : "已采纳修改建议（未生成）",
        } as unknown as Record<string, unknown>);

        if (!andGenerate) {
            setStatusMsg("已采纳修改建议，参数已写入单张图。确认无误后点「▶ 生成 / 重做这张」。");
            return;
        }
        await runGeneration({
            imagePrompt: nextShot.image_prompt,
            styleExtra: nextShot.style_extra,
            copyTitle: nextShot.copy?.title,
            imageModel: proposal.imageModel,
            aspectRatio: proposal.aspectRatio,
            resolution: proposal.resolution,
            skipConfirm: true,
        });
    };

    const discardProposal = () => {
        ctx.updateMetadata({ proposal: undefined, statusMessage: "已丢弃修改建议" } as unknown as Record<string, unknown>);
        setStatusMsg("已丢弃修改建议，单张图参数未变。");
    };

    const effectiveRefPreview = shot.customRefDataUrl || meta.productImageDataUrl;
    const pricingSnapshot = getPricing();
    const proposalCost = formatCost([
        { label: "生图", count: 1, unit: pricingSnapshot.imagePrice },
        { label: "成图检查对话", count: 1, unit: pricingSnapshot.chatPrice },
    ]);

    return (
        <div className="ec-node" data-canvas-no-zoom style={{ color: ctx.theme.node.text }}>
            <div className="ec-header">
                <div className="ec-title">
                    <span>🖼️ #{String(slotIndex).padStart(2, "0")} · {shot.role}</span>
                </div>
                <div style={{ display: "flex", gap: 4 }}>
                    {proposal && <span className="ec-badge ec-badge-warn">待确认修改建议</span>}
                    {shot.dirty && <span className="ec-badge ec-badge-warn">已修改待重做</span>}
                    <span className={`ec-badge ${shot.generatedImageUrl ? "ec-badge-ok" : "ec-badge-info"}`}>
                        {shot.generatedImageUrl ? "已出图" : "待生成"}
                    </span>
                </div>
            </div>

            {proposal && (
                <div className="ec-proposal">
                    <div className="ec-proposal-title">🤖 待确认修改建议</div>
                    <div className="ec-proposal-summary">{proposal.summary}</div>
                    <div className="ec-proposal-meta">
                        模型 {proposal.imageModel || meta.imageModel || "-"} · {proposal.aspectRatio || meta.aspectRatio || "-"} ·{" "}
                        {proposal.resolution || meta.resolution || "-"} · 1 次生图 · 1 次成图检查对话
                    </div>
                    {proposalCost && <div className="ec-proposal-meta">预计：{proposalCost}</div>}
                    <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                        <button type="button" className="ec-btn ec-btn-primary" style={{ flex: 1 }} onClick={() => void adoptProposal(true)} disabled={busy}>
                            采纳并生成
                        </button>
                        <button type="button" className="ec-btn" onClick={() => void adoptProposal(false)} disabled={busy}>
                            仅采纳
                        </button>
                        <button type="button" className="ec-btn" onClick={discardProposal} disabled={busy}>
                            丢弃
                        </button>
                    </div>
                </div>
            )}

            <div className="ec-scroll" onWheel={stop}>
                {/* 用途说明 */}
                <div style={{ fontSize: 11, opacity: 0.85 }}>
                    <strong>用途：</strong>{shot.purpose || shot.task || "未填写"}
                </div>

                {/* 生成结果预览 */}
                <div className="ec-img-box" style={{ minHeight: 130 }}>
                    {shot.generatedImageUrl ? (
                        <img src={shot.generatedImageUrl} className="ec-img-preview" alt={`shot-${slotIndex}`} />
                    ) : (
                        <span style={{ fontSize: 11, opacity: 0.55 }}>暂无生成结果，点下方「▶ 生成 / 重做这张」出图</span>
                    )}
                </div>

                {/* 还没成图检查过、但有图：给一个手动入口 */}
                {!meta.qc && shot.generatedImageUrl && (
                    <button
                        type="button"
                        className="ec-btn"
                        style={{ fontSize: 10, padding: "2px 8px" }}
                        disabled={busy}
                        onClick={() => shot.generatedImageUrl && void runQualityCheck(shot.generatedImageUrl, shot)}
                    >
                        成图检查这张
                    </button>
                )}
                {meta.qc && (
                    <div className={`ec-qc ec-qc-${meta.qc.status}`}>
                        <div className="ec-qc-head">
                            <span>
                                成图检查：
                                {meta.qc.status === "checking"
                                    ? "进行中..."
                                    : meta.qc.status === "pass"
                                      ? "通过"
                                      : meta.qc.status === "fail"
                                        ? "不合格"
                                        : meta.qc.status === "error"
                                          ? "未跑起来"
                                          : "有提醒"}
                                {meta.qc.checkedAt ? ` · ${meta.qc.checkedAt}` : ""}
                            </span>
                            <button
                                type="button"
                                className="ec-btn"
                                style={{ padding: "1px 6px", fontSize: 10 }}
                                disabled={busy || !shot.generatedImageUrl}
                                onClick={() => shot.generatedImageUrl && void runQualityCheck(shot.generatedImageUrl, shot)}
                            >
                                重新成图检查
                            </button>
                        </div>
                        {meta.qc.summary && <div className="ec-qc-summary">{meta.qc.summary}</div>}
                        {meta.qc.issues && meta.qc.issues.length > 0 && (
                            <ul className="ec-qc-issues">
                                {meta.qc.issues.map((issue, i) => (
                                    <li key={i}>{issue}</li>
                                ))}
                            </ul>
                        )}
                        {meta.qc.message && <div className="ec-qc-summary">{meta.qc.message}</div>}
                    </div>
                )}

                {/* 文案编辑 */}
                <div className="ec-field">
                    <div className="ec-label">
                        <span>图片上的文字 ({shot.text_render})</span>
                    </div>
                    <input
                        className="ec-input"
                        value={shot.copy?.title || ""}
                        onChange={(e) =>
                            updateShot({
                                copy: { ...(shot.copy || { supports: [], tag: "" }), title: e.target.value },
                            })
                        }
                        placeholder={shot.text_render === "no_added_text" ? "无新增文字 (留空)" : "输入主标题文案"}
                    />
                </div>

                {copyIssues.length > 0 && (
                    <div className="ec-alert ec-alert-warn">
                        {copyIssues.map((iss, i) => (
                            <div key={i}>⚠ {iss}</div>
                        ))}
                    </div>
                )}

                {/* 单张独立参考图 (P1) */}
                <div className="ec-field">
                    <div className="ec-label">
                        <span>本卡参考图 ({shot.customRefDataUrl ? "单张覆盖" : "继承商品图"})</span>
                        {shot.customRefDataUrl && (
                            <button type="button" className="ec-btn" style={{ padding: "1px 5px", fontSize: 10 }} onClick={handleClearCustomRef}>
                                恢复继承
                            </button>
                        )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {effectiveRefPreview && (
                            <img
                                src={effectiveRefPreview}
                                style={{ width: 40, height: 40, objectFit: "cover", borderRadius: 4, border: "1px solid rgba(128,128,128,0.3)" }}
                                alt="ref"
                            />
                        )}
                        <label className="ec-btn" style={{ flex: 1, fontSize: 11 }}>
                            上传本卡构图参考图
                            <input type="file" accept="image/*" style={{ display: "none" }} onChange={handleUploadCustomRef} />
                        </label>
                    </div>
                </div>

                {/* 提示词编辑开关 */}
                <div>
                    <button
                        type="button"
                        className="ec-btn"
                        style={{ width: "100%", fontSize: 11, padding: "4px 6px" }}
                        onClick={() => setShowPrompt((v) => !v)}
                    >
                        {showPrompt ? "▲ 收起画面描述" : "▼ 编辑画面描述 (Prompt)"}
                    </button>
                    {showPrompt && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                            <textarea
                                className="ec-textarea"
                                style={{ minHeight: 72, fontSize: 11 }}
                                value={shot.image_prompt}
                                onChange={(e) => updateShot({ image_prompt: e.target.value })}
                                placeholder="画面描述..."
                            />
                            <div className="ec-label">禁止项 (Negative Prompt 仅作记录)</div>
                            <input
                                className="ec-input"
                                style={{ fontSize: 11 }}
                                value={shot.negative_prompt}
                                onChange={(e) => updateShot({ negative_prompt: e.target.value })}
                            />
                            <div className="ec-label">
                                <span>本卡风格补充</span>
                                <span style={{ opacity: 0.65 }}>只影响这一张</span>
                            </div>
                            <textarea
                                className="ec-textarea"
                                style={{ minHeight: 44, fontSize: 11 }}
                                value={shot.style_extra || ""}
                                onChange={(e) => updateShot({ style_extra: e.target.value })}
                                placeholder="例：俯视 45 度、浅色木桌、上午自然光、背景留白更多"
                            />
                        </div>
                    )}
                </div>

                {errorMsg && <div className="ec-alert ec-alert-err">{errorMsg}</div>}
                {statusMsg && !errorMsg && <div className="ec-alert ec-alert-ok">{statusMsg}</div>}
            </div>

            <div className="ec-footer">
                <span style={{ fontSize: 10, opacity: 0.65 }}>
                    {shot.lastUpdatedAt ? `更新于 ${shot.lastUpdatedAt}` : "只生成这一张"}
                </span>
                <button type="button" className="ec-btn ec-btn-primary" onClick={handleRedoThisShot} disabled={busy}>
                    {busy ? "生成中..." : "▶ 生成 / 重做这张"}
                </button>
            </div>
        </div>
    );
}
