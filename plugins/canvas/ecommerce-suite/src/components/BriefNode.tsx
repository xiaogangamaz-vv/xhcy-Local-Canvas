import { useEffect, useState } from "../runtime-react";
import type { CanvasNodeContext } from "../../../sdk/src/types";
import { checkComfyHealth } from "../comfyui-client";
import { defaultCanvasModel, listCanvasModels } from "../engine";
import { buildShotCardOps, runPlanFromBrief } from "../pipeline";
import { DRIVERS } from "../local-skill";
import { getApiKey, getPricing, saveApiKey, savePricing, type PricingSettings } from "../settings";
import {
    ASPECT_RATIO_CHOICES,
    CHAT_MODEL_CHOICES,
    DEFAULT_BRIEF,
    IMAGE_MODEL_CHOICES,
    OVERLAY_CHOICES,
    PLACEMENT_CHOICES,
    PLATFORM_CHOICES,
    type PlanMasterMetadata,
    type ProductBriefData,
} from "../types";

function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
    });
}

// 连上了但技能节点不全，属于"黄灯"：能连、但点生成一定失败，要在界面上说清楚。
type HealthLike = { ok: boolean; hasEcommerceSkill?: boolean; hasXhcyai?: boolean };
function isHealthWarning(res: HealthLike): boolean {
    return res.ok && (res.hasEcommerceSkill === false || res.hasXhcyai === false);
}

export function BriefNodeContent({ ctx }: { ctx: CanvasNodeContext }) {
    const rawMeta = (ctx.node.metadata || {}) as { brief?: Partial<ProductBriefData> };
    const brief: ProductBriefData = { ...DEFAULT_BRIEF, ...(rawMeta.brief || {}) };

    const [connStatus, setConnStatus] = useState<{ checked: boolean; ok: boolean; warn: boolean; msg: string }>({
        checked: false,
        ok: false,
        warn: false,
        msg: "未检测",
    });
    const [running, setRunning] = useState(false);
    const [progressMsg, setProgressMsg] = useState("");
    const [errorMsg, setErrorMsg] = useState("");
    const [showAdvanced, setShowAdvanced] = useState(false);
    // 密钥只存在本机浏览器，不进画布工作流文件。
    const [apiKey, setApiKey] = useState(() => getApiKey());
    // 单价（元）只用于"确认前先知道要花多少"，不参与计费。
    const [pricing, setPricingState] = useState<PricingSettings>(() => getPricing());

    // 进画布就自动探一次，省得用户先点「测试连接」才发现端口/跨域不对。
    // 画布直连模式下不需要 ComfyUI，直接给绿灯。
    useEffect(() => {
        let cancelled = false;
        if ((brief.engine ?? "canvas") === "canvas") {
            setConnStatus({ checked: true, ok: true, warn: false, msg: "画布直连模式：用画布渠道生图生文，不需要 ComfyUI" });
            return;
        }
        setConnStatus({ checked: false, ok: false, warn: false, msg: "检测中..." });
        void checkComfyHealth(brief.comfyUrl).then((res) => {
            if (cancelled) return;
            setConnStatus({ checked: true, ok: res.ok, warn: isHealthWarning(res), msg: res.message });
        });
        return () => {
            cancelled = true;
        };
        // 只探默认地址一次；改地址后由「测试连接」按钮复检
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 画布模型清单（来自「配置 → 渠道」）
    const canvasImageModels = listCanvasModels(ctx, "image");
    const canvasTextModels = listCanvasModels(ctx, "text");

    const updateBrief = (patch: Partial<ProductBriefData>) => {
        ctx.updateMetadata({
            brief: { ...brief, ...patch },
        } as Record<string, unknown>);
    };

    const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

    const handleTestConnection = async () => {
        setConnStatus({ checked: true, ok: false, warn: false, msg: "检测中..." });
        const res = await checkComfyHealth(brief.comfyUrl);
        if (res.ok) {
            const tags: string[] = [];
            if (res.hasEcommerceSkill) tags.push("EcommerceSkill✓");
            if (res.hasXhcyai) tags.push("xhcyai✓");
            setConnStatus({
                checked: true,
                ok: true,
                warn: isHealthWarning(res),
                msg: `${res.message} ${tags.length ? `(${tags.join(" ")})` : ""}`,
            });
        } else {
            setConnStatus({ checked: true, ok: false, warn: false, msg: res.message });
        }
    };

    const handleUploadProductImg = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const dataUrl = await readFileAsDataUrl(file);
        updateBrief({ productImageDataUrl: dataUrl, productImageName: file.name });
    };

    const handleUploadStyleRef = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const dataUrl = await readFileAsDataUrl(file);
        updateBrief({ styleRefDataUrl: dataUrl, styleRefName: file.name });
    };

    const spawnOrUpdatePlanNode = (masterMeta: PlanMasterMetadata) => {
        const downstream = ctx.getDownstream().find((n) => n.type === "ecommerce:plan-master");
        if (downstream) {
            ctx.applyOps([
                {
                    type: "update_node",
                    id: downstream.id,
                    metadata: masterMeta as unknown as Record<string, unknown>,
                },
            ]);
            return;
        }
        const newId = `ecom-plan-${Date.now()}`;
        ctx.applyOps([
            {
                type: "add_node",
                id: newId,
                nodeType: "ecommerce:plan-master",
                title: `策划审阅 · ${brief.productName || "未命名商品"}`,
                x: ctx.node.position.x + ctx.node.width + 60,
                y: ctx.node.position.y,
                width: 480,
                height: 620,
                metadata: masterMeta as unknown as Record<string, unknown>,
            },
            {
                type: "connect_nodes",
                fromNodeId: ctx.node.id,
                toNodeId: newId,
            },
        ]);
    };

    const handleGeneratePlan = async () => {
        setErrorMsg("");
        if (!brief.productName.trim()) {
            setErrorMsg("请先填写商品名称。");
            return;
        }
        setRunning(true);
        setProgressMsg("正在连接 ComfyUI...");
        try {
            setProgressMsg("已提交策划任务 (不调用付费生图)...");
            const res = await runPlanFromBrief({
                ctx,
                comfyUrl: brief.comfyUrl,
                brief,
                apiKey,
                onEvent: (evt) => setProgressMsg(evt.message),
            });

            spawnOrUpdatePlanNode({
                brief: { ...brief, productImageName: res.uploadedProductImageName || brief.productImageName },
                plan: res.plan,
                rawPlanJson: res.rawPlanJson,
                problems: res.problems,
                ok: res.ok,
                reviewText: res.reviewText,
                driver: res.driver ?? null,
                quality: res.quality ?? null,
                status: res.ok && res.plan ? "ready" : "error",
                statusMessage: res.ok ? "策划审阅通过，请确认后派生卡片或生成" : "策划审阅存在问题，请查看详情",
            });
            setProgressMsg("策划完成，已输出到右侧审阅节点。");
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
        } finally {
            setRunning(false);
        }
    };

    // 一键：策划 → 建审阅节点 → 派生卡片 → 全套出图。中间任何一步不过审都直接停，不硬着头皮花钱。
    const handleOneClick = async () => {
        setErrorMsg("");
        if (!brief.productName.trim()) {
            setErrorMsg("请先填写商品名称。");
            return;
        }
        setRunning(true);
        try {
            // 画布直连模式不需要 ComfyUI；只有选了 comfy 引擎才做连通性检查
            if (brief.engine === "comfy") {
                setProgressMsg("正在检查 ComfyUI...");
                const health = await checkComfyHealth(brief.comfyUrl);
                setConnStatus({ checked: true, ok: health.ok, warn: isHealthWarning(health), msg: health.message });
                if (!health.ok) throw new Error(health.message);
                if (!health.hasEcommerceSkill || !health.hasXhcyai) throw new Error(health.message);
            } else {
                setProgressMsg("画布直连模式，开始生成策划...");
            }

            setProgressMsg("① 正在生成策划方案...");
            const planRes = await runPlanFromBrief({
                ctx,
                comfyUrl: brief.comfyUrl,
                brief,
                apiKey,
                onEvent: (evt) => setProgressMsg(evt.message),
            });
            const blocking = planRes.problems.filter((p) => p.severity !== "hint");
            if (!planRes.ok || !planRes.plan || !planRes.plan.shots?.length || blocking.length) {
                const reason = blocking.map((p) => p.message).join("；") || "策划未通过审阅";
                throw new Error(`策划未通过，已停止：${reason}`);
            }

            const planBrief: ProductBriefData = {
                ...brief,
                productImageName: planRes.uploadedProductImageName || brief.productImageName,
            };
            if (planRes.uploadedProductImageName) updateBrief({ productImageName: planRes.uploadedProductImageName });

            const planNodeId = `ecom-plan-${Date.now()}`;
            const planX = ctx.node.position.x + ctx.node.width + 60;
            const planY = ctx.node.position.y;
            const planMeta: PlanMasterMetadata = {
                brief: planBrief,
                plan: planRes.plan,
                rawPlanJson: planRes.rawPlanJson,
                problems: planRes.problems,
                ok: planRes.ok,
                reviewText: planRes.reviewText,
                driver: planRes.driver ?? null,
                quality: planRes.quality ?? null,
                status: "ready",
                statusMessage: "策划已就绪。请先逐张确认提示词/风格，再决定出哪几张",
            };
            const { ops: cardOps } = buildShotCardOps({
                planNodeId,
                planNodePosition: { x: planX, y: planY },
                planNodeWidth: 480,
                plan: planRes.plan,
                rawPlanJson: planRes.rawPlanJson,
                brief: planBrief,
            });

            setProgressMsg(`② 策划通过，正在建 ${planRes.plan.shots.length} 张卡片...`);
            ctx.applyOps([
                {
                    type: "add_node",
                    id: planNodeId,
                    nodeType: "ecommerce:plan-master",
                    title: `策划审阅 · ${brief.productName || "未命名商品"}`,
                    x: planX,
                    y: planY,
                    width: 480,
                    height: 620,
                    metadata: planMeta as unknown as Record<string, unknown>,
                },
                { type: "connect_nodes", fromNodeId: ctx.node.id, toNodeId: planNodeId },
                ...cardOps,
            ]);

            // 到卡片为止，**不提交任何生图**：每张图的提示词/风格由你在卡片上逐张改，改完再单张出。
            ctx.updateMetadata({ statusMessage: `策划完成，已建 ${planRes.plan.shots.length} 张卡片（未出图）` } as unknown as Record<string, unknown>);
            setProgressMsg(`已建 ${planRes.plan.shots.length} 张卡片，未提交生图。请逐张改提示词/风格后单张生成，或到审阅节点用「先试第2张 / 全套生成」批量出。`);
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
        } finally {
            setRunning(false);
        }
    };

    const handleOpenEmptyPlanMaster = () => {
        spawnOrUpdatePlanNode({
            brief,
            plan: null,
            rawPlanJson: "",
            problems: [],
            ok: false,
            reviewText: "",
            status: "idle",
            statusMessage: "可在此粘贴已有策划 JSON (如 08 复用策划) 进行审阅与生成。",
        });
    };

    return (
        <div className="ec-node" data-canvas-no-zoom style={{ color: ctx.theme.node.text }}>
            <div className="ec-header">
                <div className="ec-title">🛍️ 电商套图 · 商品资料与策划入口</div>
                <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                    <span className={`ec-badge ${connStatus.warn ? "ec-badge-warn" : connStatus.ok ? "ec-badge-ok" : connStatus.checked ? "ec-badge-err" : "ec-badge-info"}`}>
                        {brief.engine !== "comfy"
                            ? canvasImageModels.length
                                ? "画布渠道就绪"
                                : "画布未配模型"
                            : connStatus.warn
                              ? "缺技能节点"
                              : connStatus.ok
                                ? "ComfyUI 在线"
                                : connStatus.checked
                                  ? "未连接"
                                  : "本地模式"}
                    </span>
                </div>
            </div>

            <div className="ec-scroll" onWheel={stop}>
                {/* 生成引擎：画布直连 = 不依赖 ComfyUI */}
                <div className="ec-field">
                    <div className="ec-label">
                        <span>用哪个引擎出图</span>
                        <span style={{ opacity: 0.65 }}>{brief.engine === "comfy" ? "需要 ComfyUI" : "不需要 ComfyUI"}</span>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                        <button
                            type="button"
                            className={`ec-btn ${brief.engine !== "comfy" ? "ec-btn-primary" : ""}`}
                            style={{ flex: 1 }}
                            onClick={() => updateBrief({ engine: "canvas" })}
                        >
                            画布直连
                        </button>
                        <button
                            type="button"
                            className={`ec-btn ${brief.engine === "comfy" ? "ec-btn-primary" : ""}`}
                            style={{ flex: 1 }}
                            onClick={() => updateBrief({ engine: "comfy" })}
                        >
                            ComfyUI 技能包
                        </button>
                    </div>
                    {brief.engine !== "comfy" && (
                        <div className="ec-row" style={{ marginTop: 6 }}>
                            <div className="ec-field">
                                <div className="ec-label">画布生图模型</div>
                                <select
                                    className="ec-select"
                                    value={brief.canvasImageModel || ""}
                                    onChange={(e) => updateBrief({ canvasImageModel: e.target.value })}
                                >
                                    <option value="">默认（{defaultCanvasModel(ctx, "image") || "未配置"}）</option>
                                    {canvasImageModels.map((item) => (
                                        <option key={item.value} value={item.value}>{item.label}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="ec-field">
                                <div className="ec-label">画布文本模型</div>
                                <select
                                    className="ec-select"
                                    value={brief.canvasTextModel || ""}
                                    onChange={(e) => updateBrief({ canvasTextModel: e.target.value })}
                                >
                                    <option value="">默认（{defaultCanvasModel(ctx, "text") || "未配置"}）</option>
                                    {canvasTextModels.map((item) => (
                                        <option key={item.value} value={item.value}>{item.label}</option>
                                    ))}
                                </select>
                            </div>
                        </div>
                    )}
                    {brief.engine !== "comfy" && canvasImageModels.length === 0 && (
                        <div style={{ fontSize: 10, color: "#f59e0b", lineHeight: 1.5 }}>
                            画布还没配模型：右上角「配置 → 渠道」加一个渠道（填中转地址+密钥），再添加一个生图模型和一个文本模型。
                        </div>
                    )}
                </div>

                {/* ComfyUI 连接（只在选择 ComfyUI 引擎时才显示，免得小白困惑） */}
                {brief.engine === "comfy" && (
                <div className="ec-field">
                    <div className="ec-label">
                        <span>ComfyUI 服务地址</span>
                        <button type="button" className="ec-btn" style={{ padding: "1px 6px", fontSize: 10 }} onClick={handleTestConnection}>
                            测试连接
                        </button>
                    </div>
                    <input
                        className="ec-input"
                        value={brief.comfyUrl}
                        onChange={(e) => {
                            updateBrief({ comfyUrl: e.target.value });
                            setConnStatus({ checked: false, ok: false, warn: false, msg: "未检测，改完地址请点「测试连接」" });
                        }}
                        placeholder="http://127.0.0.1:8198"
                    />
                    {connStatus.checked && (
                        <div style={{ fontSize: 10, opacity: 0.85, color: connStatus.warn ? "#f59e0b" : connStatus.ok ? "#10b981" : "#ef4444" }}>
                            {connStatus.msg}
                        </div>
                    )}
                </div>
                )}

                {/* 商品名称 */}
                <div className="ec-field">
                    <div className="ec-label">商品名称 *</div>
                    <input
                        className="ec-input"
                        value={brief.productName}
                        onChange={(e) => updateBrief({ productName: e.target.value })}
                        placeholder="例：桌面可调光护眼台灯（填写真实商品名）"
                    />
                </div>

                {/* 商品参考图 & 整套风格参考图 */}
                <div className="ec-row">
                    <div className="ec-field">
                        <div className="ec-label">商品实拍图 (保真外观)</div>
                        <label className="ec-img-box" style={{ cursor: "pointer" }}>
                            {brief.productImageDataUrl ? (
                                <img src={brief.productImageDataUrl} className="ec-img-preview" style={{ maxHeight: 86 }} alt="product" />
                            ) : (
                                <span style={{ fontSize: 11, opacity: 0.6 }}>点击上传商品图</span>
                            )}
                            <input type="file" accept="image/*" style={{ display: "none" }} onChange={handleUploadProductImg} />
                        </label>
                    </div>
                    <div className="ec-field">
                        <div className="ec-label">整套风格参考图 (可选)</div>
                        <label className="ec-img-box" style={{ cursor: "pointer" }}>
                            {brief.styleRefDataUrl ? (
                                <img src={brief.styleRefDataUrl} className="ec-img-preview" style={{ maxHeight: 86 }} alt="style" />
                            ) : (
                                <span style={{ fontSize: 11, opacity: 0.6 }}>点击上传风格图</span>
                            )}
                            <input type="file" accept="image/*" style={{ display: "none" }} onChange={handleUploadStyleRef} />
                        </label>
                    </div>
                </div>

                {/* 真实卖点 vs 未确认信息 */}
                <div className="ec-field">
                    <div className="ec-label">
                        <span>已确认卖点 (一行一条)</span>
                        <span style={{ color: "#10b981" }}>仅写已核实事实</span>
                    </div>
                    <textarea
                        className="ec-textarea"
                        value={brief.confirmedFacts}
                        onChange={(e) => updateBrief({ confirmedFacts: e.target.value })}
                        placeholder={"灯臂为铝合金材质\n支持三档触控调光\n高度约 40cm"}
                    />
                </div>

                <div className="ec-field">
                    <div className="ec-label">
                        <span>未确认信息 (禁止写成卖点)</span>
                        <span style={{ color: "#f59e0b" }}>风控隔离区</span>
                    </div>
                    <textarea
                        className="ec-textarea"
                        style={{ minHeight: 38 }}
                        value={brief.unconfirmedNotes}
                        onChange={(e) => updateBrief({ unconfirmedNotes: e.target.value })}
                        placeholder="例：出口认证未提供、承重数据未实测"
                    />
                </div>

                {/* 平台、用途、张数、叠字 */}
                <div className="ec-row">
                    <div className="ec-field">
                        <div className="ec-label">目标平台</div>
                        <select className="ec-select" value={brief.platform} onChange={(e) => updateBrief({ platform: e.target.value })}>
                            {PLATFORM_CHOICES.map((p) => (
                                <option key={p} value={p}>{p}</option>
                            ))}
                        </select>
                    </div>
                    <div className="ec-field">
                        <div className="ec-label">套图张数 (6-8张)</div>
                        <select
                            className="ec-select"
                            value={brief.imageCount}
                            onChange={(e) => updateBrief({ imageCount: Number(e.target.value) })}
                        >
                            <option value={6}>6 张套图</option>
                            <option value={7}>7 张套图</option>
                            <option value={8}>8 张套图 (标准)</option>
                        </select>
                    </div>
                </div>

                <div className="ec-row">
                    <div className="ec-field">
                        <div className="ec-label">用途</div>
                        <select className="ec-select" value={brief.placement} onChange={(e) => updateBrief({ placement: e.target.value })}>
                            {PLACEMENT_CHOICES.map((p) => (
                                <option key={p} value={p}>{p}</option>
                            ))}
                        </select>
                    </div>
                    <div className="ec-field">
                        <div className="ec-label">
                            <span>成交驱动力</span>
                            <span style={{ opacity: 0.6 }}>决定 8 张各自讲什么</span>
                        </div>
                        <select
                            className="ec-select"
                            value={brief.driver || "auto"}
                            onChange={(e) => updateBrief({ driver: e.target.value })}
                        >
                            <option value="auto">自动判断（推荐）</option>
                            {DRIVERS.map((item) => (
                                <option key={item.key} value={item.key}>{item.label}</option>
                            ))}
                        </select>
                    </div>
                </div>
                <div className="ec-row">
                    <div className="ec-field">
                        <div className="ec-label">叠字规则</div>
                        <select className="ec-select" value={brief.overlayRule} onChange={(e) => updateBrief({ overlayRule: e.target.value })}>
                            {OVERLAY_CHOICES.map((o) => (
                                <option key={o} value={o}>{o}</option>
                            ))}
                        </select>
                    </div>
                </div>

                {/* 风格说明与目标语言 */}
                <div className="ec-field">
                    <div className="ec-label">整套风格说明 (配色/光影/背景气质)</div>
                    <input
                        className="ec-input"
                        value={brief.styleText}
                        onChange={(e) => updateBrief({ styleText: e.target.value })}
                        placeholder="例：极简北欧浅木质桌面、柔和自然光、干净留白"
                    />
                </div>

                <div className="ec-row">
                    <div className="ec-field">
                        <div className="ec-label">站点 / 类目</div>
                        <input
                            className="ec-input"
                            value={brief.marketplace}
                            onChange={(e) => updateBrief({ marketplace: e.target.value })}
                            placeholder="Amazon.com"
                        />
                    </div>
                    <div className="ec-field">
                        <div className="ec-label">生成目标语言</div>
                        <input
                            className="ec-input"
                            value={brief.outputLanguage}
                            onChange={(e) => updateBrief({ outputLanguage: e.target.value })}
                            placeholder="英文 / 中文"
                        />
                    </div>
                </div>

                {/* 高级模型选项 */}
                <div>
                    <button
                        type="button"
                        className="ec-btn"
                        style={{ width: "100%", fontSize: 11, padding: "4px 8px" }}
                        onClick={() => setShowAdvanced((v) => !v)}
                    >
                        {showAdvanced ? "▲ 收起模型与出图参数" : "▼ 展开模型与出图参数"}
                    </button>
                    {showAdvanced && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                            <div className="ec-row">
                                <div className="ec-field">
                                    <div className="ec-label">策划对话模型</div>
                                    <select className="ec-select" value={brief.chatModel} onChange={(e) => updateBrief({ chatModel: e.target.value })}>
                                        {CHAT_MODEL_CHOICES.map((m) => (
                                            <option key={m} value={m}>{m}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="ec-field">
                                    <div className="ec-label">生图模型</div>
                                    <select className="ec-select" value={brief.imageModel} onChange={(e) => updateBrief({ imageModel: e.target.value })}>
                                        {IMAGE_MODEL_CHOICES.map((m) => (
                                            <option key={m} value={m}>{m}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                            <div className="ec-row">
                                <div className="ec-field">
                                    <div className="ec-label">画幅比例</div>
                                    <select className="ec-select" value={brief.aspectRatio} onChange={(e) => updateBrief({ aspectRatio: e.target.value })}>
                                        {ASPECT_RATIO_CHOICES.map((r) => (
                                            <option key={r} value={r}>{r}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="ec-field">
                                    <div className="ec-label">分辨率</div>
                                    <select className="ec-select" value={brief.resolution} onChange={(e) => updateBrief({ resolution: e.target.value })}>
                                        <option value="1k">1k (推荐测试)</option>
                                        <option value="2k">2k</option>
                                        <option value="4k">4k</option>
                                    </select>
                                </div>
                            </div>
                            <div className="ec-field">
                                <div className="ec-label">
                                    <span>XHCY 访问密钥</span>
                                    <span style={{ opacity: 0.65 }}>只存本机浏览器，不进画布文件</span>
                                </div>
                                <input
                                    className="ec-input"
                                    type="password"
                                    autoComplete="off"
                                    value={apiKey}
                                    onChange={(e) => {
                                        setApiKey(e.target.value);
                                        saveApiKey(e.target.value);
                                    }}
                                    placeholder="留空则用 ComfyUI 本机已保存的密钥"
                                />
                            </div>
                            <div className="ec-row">
                                <div className="ec-field">
                                    <div className="ec-label">
                                        <span>生图单价</span>
                                        <span style={{ opacity: 0.65 }}>元/张，可选</span>
                                    </div>
                                    <input
                                        className="ec-input"
                                        type="number"
                                        min={0}
                                        step={0.01}
                                        value={pricing.imagePrice ?? ""}
                                        onChange={(e) => {
                                            const value = Number(e.target.value);
                                            const next = { ...pricing, imagePrice: value > 0 ? value : undefined };
                                            setPricingState(next);
                                            savePricing(next);
                                        }}
                                        placeholder="留空则只显示次数"
                                    />
                                </div>
                                <div className="ec-field">
                                    <div className="ec-label">
                                        <span>对话单价</span>
                                        <span style={{ opacity: 0.65 }}>元/次，可选</span>
                                    </div>
                                    <input
                                        className="ec-input"
                                        type="number"
                                        min={0}
                                        step={0.01}
                                        value={pricing.chatPrice ?? ""}
                                        onChange={(e) => {
                                            const value = Number(e.target.value);
                                            const next = { ...pricing, chatPrice: value > 0 ? value : undefined };
                                            setPricingState(next);
                                            savePricing(next);
                                        }}
                                        placeholder="策划 / 质检各算 1 次"
                                    />
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {errorMsg && <div className="ec-alert ec-alert-err">{errorMsg}</div>}
                {progressMsg && !errorMsg && <div className="ec-alert ec-alert-ok">{progressMsg}</div>}
            </div>

            <div className="ec-footer" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                <div className="ec-steps">
                    <span className={running ? "is-now" : "is-done"}>① 填资料</span>
                    <span className="ec-steps-arrow">→</span>
                    <span className={running ? "is-now" : ""}>② 出方案</span>
                    <span className="ec-steps-arrow">→</span>
                    <span>③ 逐张出图</span>
                    <span className="ec-steps-arrow">→</span>
                    <span>④ 导出</span>
                </div>
                <div style={{ fontSize: 10, opacity: 0.72, lineHeight: 1.5 }}>
                    点下面这个按钮：右边会自动出现「方案 + 8 张卡片」，这一步只花 1 次对话、<b>不出图不花图钱</b>。
                </div>
                <button
                    type="button"
                    className="ec-btn ec-btn-primary"
                    style={{ width: "100%", padding: "10px 8px", fontSize: 13 }}
                    onClick={handleOneClick}
                    disabled={running}
                >
                    {running ? "正在出方案…" : "🚀 一键出方案 + 建好 8 张卡片"}
                </button>
                <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="ec-btn" style={{ flex: 1, fontSize: 11 }} onClick={handleGeneratePlan} disabled={running}>
                        只出方案（不建卡片）
                    </button>
                    <button type="button" className="ec-btn" style={{ flex: 1, fontSize: 11 }} onClick={handleOpenEmptyPlanMaster} disabled={running}>
                        我已有方案
                    </button>
                </div>
            </div>
        </div>
    );
}
