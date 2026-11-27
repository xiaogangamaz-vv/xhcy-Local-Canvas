import { useState } from "../runtime-react";
import type { CanvasNodeContext } from "../../../sdk/src/types";
import { defaultCanvasModel, listCanvasModels } from "../engine";
import { createZip, downloadBlob, fetchImageBytes, safeFileBase, textBytes } from "../pack";
import {
    PLATFORM_PRESETS,
    composeScreen,
    downloadDataUrl,
    generateScreenImage,
    planDetailScreens,
    stitchScreens,
    type DetailPageMeta,
    type DetailPlatform,
    type DetailScreen,
} from "../detail-page";

function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
    });
}

export function DetailPageNodeContent({ ctx }: { ctx: CanvasNodeContext }) {
    const meta = (ctx.node.metadata || {}) as Partial<DetailPageMeta>;
    const platform = (meta.platform as DetailPlatform) || "taobao";
    const preset = PLATFORM_PRESETS[platform] || PLATFORM_PRESETS.taobao;
    const screens: DetailScreen[] = Array.isArray(meta.screens) ? meta.screens : [];
    const productName = meta.productName || "";
    const sellingPoints = meta.sellingPoints || "";
    const styleText = meta.styleText || "";
    const screenCount = meta.screenCount || preset.defaultCount;

    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState(meta.statusMessage || "");
    const [err, setErr] = useState("");

    const imageModels = listCanvasModels(ctx, "image");
    const textModels = listCanvasModels(ctx, "text");

    const update = (patch: Partial<DetailPageMeta>) => {
        ctx.updateMetadata(patch as unknown as Record<string, unknown>);
    };

    const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

    const handleUploadRef = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        update({ productImageDataUrl: await readFileAsDataUrl(file) });
    };

    const handlePlan = async () => {
        setErr("");
        if (!productName.trim()) {
            setErr("先填商品名称。");
            return;
        }
        setBusy(true);
        setMsg("正在用画布文本模型编排详情页结构（1 次对话）...");
        try {
            const next = await planDetailScreens(ctx, {
                preset,
                productName,
                sellingPoints,
                styleText,
                screenCount,
                model: meta.canvasTextModel,
            });
            update({ screens: next, status: "idle", statusMessage: `已生成 ${next.length} 屏结构，确认文案后再出图` });
            setMsg(`已生成 ${next.length} 屏结构。下一步：逐屏出图。`);
        } catch (error) {
            setErr(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    const compose = async (screen: DetailScreen, index: number, all: DetailScreen[]) => {
        const composed = await composeScreen({ preset, screen: { ...screen, imageDataUrl: screen.rawImageUrl }, index, total: all.length });
        return composed;
    };

    const generateOne = async (index: number) => {
        const screen = screens[index];
        if (!screen) return;
        setErr("");
        setBusy(true);
        setMsg(`正在生成第 ${index + 1} 屏配图（1 次生图）...`);
        try {
            const raw = await generateScreenImage(ctx, {
                screen,
                preset,
                referenceDataUrl: meta.productImageDataUrl,
                model: meta.canvasImageModel,
                styleText,
            });
            const composed = await compose({ ...screen, rawImageUrl: raw }, index, screens);
            const next = screens.map((item, i) =>
                i === index ? { ...item, rawImageUrl: raw, imageDataUrl: composed, status: "done" as const, message: "" } : item,
            );
            update({ screens: next, statusMessage: `第 ${index + 1} 屏已出图` });
            setMsg(`第 ${index + 1} 屏完成。`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const next = screens.map((item, i) => (i === index ? { ...item, status: "error" as const, message } : item));
            update({ screens: next });
            setErr(message);
        } finally {
            setBusy(false);
        }
    };

    const generateAll = async () => {
        setErr("");
        if (!screens.length) {
            setErr("先生成结构。");
            return;
        }
        const ok = window.confirm(`将逐屏生成 ${screens.length} 张配图（${screens.length} 次生图费用），确认开始？`);
        if (!ok) return;
        setBusy(true);
        let working = screens.slice();
        try {
            for (let i = 0; i < working.length; i++) {
                setMsg(`正在生成第 ${i + 1}/${working.length} 屏...`);
                try {
                    const raw = await generateScreenImage(ctx, {
                        screen: working[i],
                        preset,
                        referenceDataUrl: meta.productImageDataUrl,
                        model: meta.canvasImageModel,
                        styleText,
                    });
                    const composed = await compose({ ...working[i], rawImageUrl: raw }, i, working);
                    working = working.map((item, idx) =>
                        idx === i ? { ...item, rawImageUrl: raw, imageDataUrl: composed, status: "done" as const, message: "" } : item,
                    );
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    working = working.map((item, idx) => (idx === i ? { ...item, status: "error" as const, message } : item));
                }
                update({ screens: working });
            }
            update({ screens: working, statusMessage: "全部屏已出图" });
            setMsg("全部屏已出图，可以合成导出了。");
        } finally {
            setBusy(false);
        }
    };

    const recomposeAll = async () => {
        setBusy(true);
        setMsg("正在按最新文案重新合成...");
        try {
            const next: DetailScreen[] = [];
            for (let i = 0; i < screens.length; i++) {
                const screen = screens[i];
                if (!screen.rawImageUrl) {
                    next.push(screen);
                    continue;
                }
                const composed = await compose(screen, i, screens);
                next.push({ ...screen, imageDataUrl: composed });
            }
            update({ screens: next });
            setMsg("文案已重新合成进图。");
        } catch (error) {
            setErr(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    const handleStitch = async () => {
        setErr("");
        if (!preset.stitch) {
            setErr("A+ 是固定尺寸模块，不拼长图；请逐张下载模块图。");
            return;
        }
        const ready = screens.filter((screen) => screen.imageDataUrl);
        if (!ready.length) {
            setErr("还没有已合成的屏。");
            return;
        }
        setBusy(true);
        setMsg("正在拼接长图...");
        try {
            const long = await stitchScreens(preset, screens);
            update({ longImageDataUrl: long, statusMessage: `长图已生成（${ready.length} 屏）` });
            downloadDataUrl(long, `detail_${productName || "page"}_${preset.width}.png`);
            setMsg(`长图已导出：${ready.length} 屏，宽 ${preset.width}px。`);
        } catch (error) {
            setErr(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    const handleExportPack = async () => {
        setErr("");
        const ready = screens.filter((screen) => screen.imageDataUrl);
        if (!ready.length) {
            setErr("还没有已合成的屏，先出图。");
            return;
        }
        setBusy(true);
        setMsg("正在打包详情页交付文件...");
        try {
            const entries: Array<{ name: string; data: Uint8Array }> = [];
            const mapping: string[] = [];
            for (let i = 0; i < screens.length; i++) {
                const screen = screens[i];
                if (!screen.imageDataUrl) continue;
                const name = `${String(i + 1).padStart(2, "0")}_${(screen.kind || "screen").replace(/[^a-z0-9]/gi, "")}.png`;
                entries.push({ name: `pages/${name}`, data: await fetchImageBytes(screen.imageDataUrl) });
                mapping.push(`${name}  ← 第${i + 1}屏 ${screen.kind} ${screen.headline}`);
            }
            if (meta.longImageDataUrl) {
                entries.push({ name: "长图.png", data: await fetchImageBytes(meta.longImageDataUrl) });
            }
            const structure = {
                platform: preset.label,
                width: preset.width,
                screenHeight: preset.screenHeight,
                productName,
                sellingPoints: sellingPoints.split(/\n+/).filter(Boolean),
                style: styleText,
                screens: screens.map((screen, index) => ({
                    index: index + 1,
                    kind: screen.kind,
                    headline: screen.headline,
                    subhead: screen.subhead,
                    bullets: screen.bullets,
                    imagePrompt: screen.imagePrompt,
                    hasImage: Boolean(screen.imageDataUrl),
                })),
            };
            entries.push({ name: "结构.json", data: textBytes(JSON.stringify(structure, null, 2)) });
            entries.push({
                name: "交付说明.txt",
                data: textBytes(
                    [
                        `商品：${productName || "未命名"}`,
                        `平台：${preset.label}　每屏 ${preset.width}×${preset.screenHeight}`,
                        `屏数：${ready.length}/${screens.length}`,
                        `导出时间：${new Date().toLocaleString()}`,
                        "",
                        "【文件命名对照】",
                        ...mapping,
                        meta.longImageDataUrl ? "长图.png  ← 拼接后的整张长图" : "",
                        "",
                        "【注意】文字由前端排版绘制，改文案后点「重排文字」可重新合成，不必重新生图。",
                        "图片内容（产品保真、有无乱码）仍建议人工核验。",
                    ]
                        .filter(Boolean)
                        .join("\n"),
                ),
            });
            const zip = createZip(entries);
            downloadBlob(zip, `${safeFileBase(productName)}_详情页_${preset.width}.zip`);
            setMsg(`已导出 ${ready.length} 屏${meta.longImageDataUrl ? " + 长图" : ""}。`);
        } catch (error) {
            setErr(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    const patchScreen = (index: number, patch: Partial<DetailScreen>) => {
        const next = screens.map((item, i) => (i === index ? { ...item, ...patch } : item));
        update({ screens: next });
    };

    return (
        <div className="ec-node" data-canvas-no-zoom style={{ color: ctx.theme.node.text }}>
            <div className="ec-header">
                <div className="ec-title">
                    <span>📄 详情页编排</span>
                    <span className="ec-badge ec-badge-info">{preset.label}</span>
                </div>
                <span className={`ec-badge ${screens.length ? "ec-badge-ok" : "ec-badge-warn"}`}>
                    {screens.length ? `${screens.length} 屏` : "待策划"}
                </span>
            </div>

            <div className="ec-scroll" onWheel={stop}>
                <div className="ec-row">
                    <div className="ec-field">
                        <div className="ec-label">平台</div>
                        <select
                            className="ec-select"
                            value={platform}
                            onChange={(e) => update({ platform: e.target.value as DetailPlatform, screenCount: PLATFORM_PRESETS[e.target.value as DetailPlatform].defaultCount })}
                        >
                            {Object.values(PLATFORM_PRESETS).map((item) => (
                                <option key={item.key} value={item.key}>{item.label}</option>
                            ))}
                        </select>
                    </div>
                    <div className="ec-field">
                        <div className="ec-label">屏数</div>
                        <select className="ec-select" value={screenCount} onChange={(e) => update({ screenCount: Number(e.target.value) })}>
                            {[4, 5, 6, 7, 8].map((count) => (
                                <option key={count} value={count}>{count} 屏</option>
                            ))}
                        </select>
                    </div>
                </div>
                <div style={{ fontSize: 10, opacity: 0.65, lineHeight: 1.5 }}>
                    {preset.note}　每屏 {preset.width}×{preset.screenHeight}
                </div>

                <div className="ec-field">
                    <div className="ec-label">商品名称</div>
                    <input className="ec-input" value={productName} onChange={(e) => update({ productName: e.target.value })} placeholder="例：桌面护眼台灯" />
                </div>

                <div className="ec-field">
                    <div className="ec-label">
                        <span>已确认卖点</span>
                        <span style={{ opacity: 0.6 }}>一行一条，只写核实过的</span>
                    </div>
                    <textarea
                        className="ec-textarea"
                        style={{ minHeight: 62 }}
                        value={sellingPoints}
                        onChange={(e) => update({ sellingPoints: e.target.value })}
                        placeholder={"铝合金灯臂\n三档触控调光\n无可视频闪"}
                    />
                </div>

                <div className="ec-row">
                    <div className="ec-field">
                        <div className="ec-label">风格</div>
                        <input className="ec-input" value={styleText} onChange={(e) => update({ styleText: e.target.value })} placeholder="干净、真实、有质感" />
                    </div>
                    <div className="ec-field">
                        <div className="ec-label">商品参考图</div>
                        <input type="file" accept="image/*" style={{ fontSize: 10 }} onChange={handleUploadRef} />
                    </div>
                </div>

                <div className="ec-row">
                    <div className="ec-field">
                        <div className="ec-label">画布生图模型</div>
                        <select className="ec-select" value={meta.canvasImageModel || ""} onChange={(e) => update({ canvasImageModel: e.target.value })}>
                            <option value="">默认（{defaultCanvasModel(ctx, "image") || "未配置"}）</option>
                            {imageModels.map((item) => (
                                <option key={item.value} value={item.value}>{item.label}</option>
                            ))}
                        </select>
                    </div>
                    <div className="ec-field">
                        <div className="ec-label">画布文本模型</div>
                        <select className="ec-select" value={meta.canvasTextModel || ""} onChange={(e) => update({ canvasTextModel: e.target.value })}>
                            <option value="">默认（{defaultCanvasModel(ctx, "text") || "未配置"}）</option>
                            {textModels.map((item) => (
                                <option key={item.value} value={item.value}>{item.label}</option>
                            ))}
                        </select>
                    </div>
                </div>

                {screens.map((screen, index) => (
                    <div key={screen.id || index} className="ec-dp-screen">
                        <div className="ec-dp-screen-head">
                            <span>#{String(index + 1).padStart(2, "0")} · {screen.kind}</span>
                            <span className={`ec-badge ${screen.imageDataUrl ? "ec-badge-ok" : screen.status === "error" ? "ec-badge-err" : "ec-badge-info"}`}>
                                {screen.imageDataUrl ? "已出图" : screen.status === "error" ? "失败" : "待生成"}
                            </span>
                        </div>
                        <input
                            className="ec-input"
                            style={{ fontSize: 11 }}
                            value={screen.headline}
                            onChange={(e) => patchScreen(index, { headline: e.target.value })}
                            placeholder="大标题（≤14 字）"
                        />
                        <input
                            className="ec-input"
                            style={{ fontSize: 11 }}
                            value={screen.subhead || ""}
                            onChange={(e) => patchScreen(index, { subhead: e.target.value })}
                            placeholder="副标题（≤22 字）"
                        />
                        <textarea
                            className="ec-textarea"
                            style={{ minHeight: 40, fontSize: 11 }}
                            value={(screen.bullets || []).join("\n")}
                            onChange={(e) => patchScreen(index, { bullets: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) })}
                            placeholder="要点，一行一条"
                        />
                        <textarea
                            className="ec-textarea"
                            style={{ minHeight: 40, fontSize: 10 }}
                            value={screen.imagePrompt}
                            onChange={(e) => patchScreen(index, { imagePrompt: e.target.value })}
                            placeholder="配图提示词（英文，只描述画面）"
                        />
                        {screen.imageDataUrl && (
                            <img src={screen.imageDataUrl} alt={`screen-${index + 1}`} style={{ width: "100%", borderRadius: 6 }} />
                        )}
                        {screen.message && <div style={{ fontSize: 10, color: "#ef4444" }}>{screen.message}</div>}
                        <div style={{ display: "flex", gap: 6 }}>
                            <button type="button" className="ec-btn ec-btn-primary" style={{ flex: 1 }} disabled={busy} onClick={() => void generateOne(index)}>
                                生成这屏
                            </button>
                            <button
                                type="button"
                                className="ec-btn"
                                disabled={!screen.imageDataUrl}
                                onClick={() => screen.imageDataUrl && downloadDataUrl(screen.imageDataUrl, `${String(index + 1).padStart(2, "0")}_${screen.headline || "screen"}.png`)}
                            >
                                下载
                            </button>
                        </div>
                    </div>
                ))}

                {meta.longImageDataUrl && (
                    <div className="ec-field">
                        <div className="ec-label">长图预览</div>
                        <img src={meta.longImageDataUrl} alt="long" style={{ width: "100%", borderRadius: 6 }} />
                    </div>
                )}
            </div>

            {msg && <div style={{ fontSize: 10, opacity: 0.75, padding: "0 8px" }}>{msg}</div>}
            {err && <div className="ec-alert ec-alert-err" style={{ fontSize: 10 }}>{err}</div>}

            <div className="ec-footer" style={{ flexWrap: "wrap", gap: 6 }}>
                <button type="button" className="ec-btn" disabled={busy} onClick={() => void handlePlan()}>
                    ① 生成结构
                </button>
                <button type="button" className="ec-btn" disabled={busy || !screens.length} onClick={() => void generateAll()}>
                    ② 全部出图
                </button>
                <button type="button" className="ec-btn" disabled={busy || !screens.some((s) => s.rawImageUrl)} onClick={() => void recomposeAll()}>
                    重排文字
                </button>
                <button type="button" className="ec-btn ec-btn-primary" style={{ flexBasis: "100%" }} disabled={busy || !screens.some((s) => s.imageDataUrl)} onClick={() => void handleStitch()}>
                    ③ 合成并下载长图
                </button>
                <button type="button" className="ec-btn" style={{ flexBasis: "100%" }} disabled={busy || !screens.some((s) => s.imageDataUrl)} onClick={() => void handleExportPack()}>
                    ④ 导出交付包（zip：逐屏图 + 长图 + 结构 + 说明）
                </button>
            </div>
        </div>
    );
}
