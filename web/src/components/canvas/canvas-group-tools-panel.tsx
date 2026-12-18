import { useEffect, useMemo, useState } from "react";
import { App, Checkbox, Input, InputNumber, Modal, Segmented } from "antd";
import { ArrowDown, ArrowUp, ArrowDownWideNarrow, Grid2x2, LayoutGrid, MoveHorizontal, MoveVertical } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { imageMetadata } from "@/lib/canvas/canvas-node-factory";
import {
    GROUP_PRESETS_STORAGE_KEY,
    buildSpliceNode,
    clearStoryboardGrid,
    composeGridGeometry,
    convertGroupToGrid,
    instantiateGroupPreset,
    layoutGroupMembers,
    moveGroupMember,
    orderedGroupMembers,
    parseGroupPresets,
    planGridBatchGenerate,
    planGroupRegenerate,
    sanitizeStoryboardGrid,
    serializeGroupPresets,
    setGridShowIndex,
    snapshotGroupPreset,
    sortGroupMembers,
    suggestGridShape,
    type GroupGenerateScope,
    type GroupSortMode,
    type GroupPreset,
} from "@/lib/canvas/group-grid";
import { runStoryboardBatch } from "@/lib/canvas/storyboard-orchestration";
import { assembleMultishotPlan, buildMultishotAssembledPrompt, buildMultishotNodes, type MultishotShot } from "@/lib/canvas/multishot";
import { runBatchOptimize, type BatchOptimizeItem } from "@/lib/canvas/style-chips";
import { buildPromptAssistMessages, cleanPromptAssistResult } from "@/lib/canvas/prompt-assist";
import { requestImageQuestion } from "@/services/api/image";
import { modelOptionLabel, resolveTextAssistModel, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { localForageStorage } from "@/lib/localforage-storage";
import { getImageBlob, previewUrlFor, uploadImage } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

type CanvasGroupToolsPanelProps = {
    groupId: string | null;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    onNodesChange: (nodes: CanvasNodeData[]) => void;
    onConnectionsChange: (connections: CanvasConnection[]) => void;
    onGenerateNode: (nodeId: string, mode: "image" | "video" | "text" | "audio", prompt: string) => Promise<string | undefined>;
    onFocusNode?: (nodeId: string) => void;
    onClose: () => void;
};

let toolSeq = 0;
const createToolId = (kind: string) => `${kind}-tool-${Date.now()}-${toolSeq++}-${Math.random().toString(36).slice(2, 7)}`;

/**
 * 分组工具面板（第三批泳道 C）：组内整理布局/成员调序、转分镜组宫格（行列≤25/
 * 空格填充/序号显隐/转回）、宫格批量生图与组内重新生成范围（仅未完成/全部）、
 * 宫格拼成一张图（间距+2K 口径明示实际尺寸）、按序拼接成片节点、组存工具箱
 * 预设（封面/名称/标签/备注）。合并分组复用第二批 Ctrl/Cmd+Alt+G，不在此重复。
 */
export function CanvasGroupToolsPanel({ groupId, nodes, connections, onNodesChange, onConnectionsChange, onGenerateNode, onFocusNode, onClose }: CanvasGroupToolsPanelProps) {
    const { t, i18n } = useTranslation();
    const { message, modal } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [scope, setScope] = useState<GroupGenerateScope>("pending");
    const [rows, setRows] = useState(3);
    const [cols, setCols] = useState(3);
    const [fillEmpty, setFillEmpty] = useState(true);
    const [showIndex, setShowIndex] = useState(true);
    const [gap, setGap] = useState(16);
    const [busy, setBusy] = useState<string | null>(null);
    const [batchProgress, setBatchProgress] = useState<{ done: number; total: number; failed: Array<{ nodeId: string; title: string; message: string }> } | null>(null);
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const [presets, setPresets] = useState<GroupPreset[]>([]);
    const [presetsCorrupt, setPresetsCorrupt] = useState(false);
    const [presetName, setPresetName] = useState("");
    const [presetTags, setPresetTags] = useState("");
    const [presetNote, setPresetNote] = useState("");
    const [multishotShots, setMultishotShots] = useState<MultishotShot[]>([]);
    const [multishotSkipped, setMultishotSkipped] = useState<string[]>([]);

    const found = useMemo(() => (groupId ? orderedGroupMembers(nodes, groupId) : null), [nodes, groupId]);
    const grid = sanitizeStoryboardGrid(found?.group.metadata?.storyboardGrid);
    const imageMembers = useMemo(() => (found?.members || []).filter((member) => member.type === CanvasNodeType.Image), [found]);
    const composeShape = grid ? { rows: grid.rows, cols: grid.cols } : suggestGridShape(imageMembers.length);
    const composeGeometry = useMemo(() => (imageMembers.length ? composeGridGeometry(imageMembers, { ...composeShape, gap }) : null), [imageMembers, composeShape.rows, composeShape.cols, gap]);
    const regeneratePlan = useMemo(() => (groupId ? planGroupRegenerate(nodes, groupId, scope) : { items: [], skipped: [] }), [nodes, groupId, scope]);
    const gridBatchPlan = useMemo(() => (groupId ? planGridBatchGenerate(nodes, groupId, scope) : null), [nodes, groupId, scope]);

    useEffect(() => {
        if (!groupId) return;
        const shape = grid || suggestGridShape(found?.members.length || 1);
        setRows(shape.rows);
        setCols(shape.cols);
        setFillEmpty(grid ? grid.fillEmpty : true);
        setShowIndex(grid ? grid.showIndex : true);
        setPresetName(found?.group.title || "");
        const assembled = assembleMultishotPlan(found?.members || []);
        setMultishotShots(assembled.shots);
        setMultishotSkipped(assembled.skipped.map((item) => item.title));
        let cancelled = false;
        void Promise.resolve(localForageStorage.getItem(GROUP_PRESETS_STORAGE_KEY)).then((raw) => {
            if (cancelled) return;
            const parsed = parseGroupPresets(raw);
            setPresets(parsed.presets);
            setPresetsCorrupt(parsed.corrupt);
            if (parsed.migrated && !parsed.corrupt) void localForageStorage.setItem(GROUP_PRESETS_STORAGE_KEY, serializeGroupPresets(parsed.presets));
        });
        return () => {
            cancelled = true;
        };
        // 只在打开面板（groupId 变化）时初始化，避免成员变化重置用户输入。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [groupId]);

    if (!groupId || !found) return null;
    const { group, members } = found;

    const persistPresets = async (next: GroupPreset[]) => {
        setPresets(next);
        await localForageStorage.setItem(GROUP_PRESETS_STORAGE_KEY, serializeGroupPresets(next));
    };

    const runItems = async (items: Array<{ nodeId: string; mode: "image" | "video" | "text" | "audio"; prompt: string; title: string }>) => {
        setBusy("generate");
        setBatchProgress({ done: 0, total: items.length, failed: [] });
        try {
            let done = 0;
            const outcome = await runStoryboardBatch(items, async (item) => {
                try {
                    await onGenerateNode(item.nodeId, item.mode, item.prompt);
                } finally {
                    done += 1;
                    setBatchProgress((current) => (current ? { ...current, done } : current));
                }
            });
            setBatchProgress({
                done: items.length,
                total: items.length,
                failed: outcome.failed.map((failure) => ({ nodeId: failure.nodeId, title: items.find((item) => item.nodeId === failure.nodeId)?.title || failure.nodeId, message: failure.message })),
            });
            message[outcome.failed.length ? "warning" : "success"](t("canvas.groupTools.batchDone", { succeeded: outcome.succeeded.length, failed: outcome.failed.length }));
            if (outcome.failed.length) {
                const detail = outcome.failed.map((failure) => `${items.find((item) => item.nodeId === failure.nodeId)?.title || failure.nodeId}：${failure.message}`).join("；");
                message.error(t("canvas.groupTools.batchFailedDetail", { detail }));
            }
        } finally {
            setBusy(null);
        }
    };

    const confirmRegenerate = () => {
        if (!regeneratePlan.items.length) {
            message.warning(t("canvas.groupTools.regenerateNone"));
            return;
        }
        modal.confirm({
            title: t("canvas.groupTools.regenerateConfirmTitle", { count: regeneratePlan.items.length }),
            content: (
                <div className="space-y-2">
                    <p>{t("canvas.groupTools.regenerateConfirmBody")}</p>
                    {regeneratePlan.skipped.length ? (
                        <p className="text-xs">
                            {t("canvas.groupTools.regenerateSkipped", {
                                count: regeneratePlan.skipped.length,
                                detail: regeneratePlan.skipped.map((item) => `${item.title}（${t(item.reason === "no_prompt" ? "canvas.groupTools.skipNoPrompt" : "canvas.groupTools.skipAlreadyDone")}）`).join("、"),
                            })}
                        </p>
                    ) : null}
                </div>
            ),
            okText: t("canvas.groupTools.regenerate", { count: regeneratePlan.items.length }),
            cancelText: t("common.cancel"),
            onOk: () => runItems(regeneratePlan.items),
        });
    };

    const confirmGridBatch = () => {
        if (!gridBatchPlan?.items.length) {
            message.warning(t("canvas.groupTools.gridBatchNone"));
            return;
        }
        modal.confirm({
            title: t("canvas.groupTools.gridBatchConfirmTitle", { count: gridBatchPlan.items.length }),
            content: t("canvas.groupTools.gridBatchConfirmBody"),
            okText: t("canvas.groupTools.gridBatch"),
            cancelText: t("common.cancel"),
            onOk: () => runItems(gridBatchPlan.items.map((item) => ({ ...item, mode: "image" as const }))),
        });
    };

    // 批量优化提示词（收尾批泳道 A）：组内成员提示词逐项走文本模型优化（付费文本调用，先确认），
    // 单项失败不连坐、原文点名；优化结果写回各成员 prompt/composerContent，不自动生成。
    const confirmBatchOptimize = () => {
        const items: BatchOptimizeItem[] = members
            .filter((member) => member.type === CanvasNodeType.Config || member.metadata?.generationMode)
            .map((member) => ({ nodeId: member.id, title: member.title || member.id, prompt: (member.metadata?.composerContent ?? member.metadata?.prompt ?? "").trim() }));
        if (!items.some((item) => item.prompt)) {
            message.warning(t("canvas.groupTools.batchOptimizeNone", { defaultValue: "组内没有可优化的提示词" }));
            return;
        }
        const { model: chosen } = resolveTextAssistModel(globalConfig);
        if (!chosen) {
            message.warning(t("canvas.promptPanel.assistNoTextModel"));
            openConfigDialog(true);
            return;
        }
        modal.confirm({
            title: t("canvas.groupTools.batchOptimizeTitle", { count: items.filter((item) => item.prompt).length, defaultValue: "批量优化 {{count}} 条提示词？" }),
            content: t("canvas.groupTools.batchOptimizeBody", { model: modelOptionLabel(globalConfig, chosen), defaultValue: "将逐条调用文本模型 {{model}} 优化提示词（产生文本调用费用），结果写回各节点提示词，不自动生成。空提示词跳过并点名。" }),
            okText: t("canvas.groupTools.batchOptimize", { defaultValue: "批量优化提示词" }),
            cancelText: t("common.cancel"),
            onOk: async () => {
                setBusy("optimize");
                setBatchProgress({ done: 0, total: items.length, failed: [] });
                try {
                    const outcome = await runBatchOptimize(
                        items,
                        async (item) => {
                            const member = members.find((entry) => entry.id === item.nodeId);
                            const rawMode = member?.metadata?.generationMode || "image";
                            const mode = rawMode === "audio" ? "text" : rawMode;
                            const answer = await requestImageQuestion({ ...globalConfig, model: chosen }, buildPromptAssistMessages({ action: "optimize", mode, prompt: item.prompt }), () => undefined);
                            const cleaned = cleanPromptAssistResult(answer);
                            if (!cleaned || cleaned === t("apiErrors.noContent")) throw new Error(t("canvas.promptPanel.assistEmptyResult"));
                            return cleaned;
                        },
                        (done, total) => setBatchProgress((current) => (current ? { ...current, done, total } : current)),
                    );
                    if (outcome.optimized.length) {
                        const byId = new Map(outcome.optimized.map((item) => [item.nodeId, item.prompt]));
                        onNodesChange(
                            nodes.map((node) => {
                                const prompt = byId.get(node.id);
                                if (!prompt) return node;
                                return node.type === CanvasNodeType.Config
                                    ? { ...node, metadata: { ...node.metadata, composerContent: prompt, prompt } }
                                    : { ...node, metadata: { ...node.metadata, prompt } };
                            }),
                        );
                    }
                    setBatchProgress({ done: items.length, total: items.length, failed: outcome.failed });
                    message[outcome.failed.length ? "warning" : "success"](
                        t("canvas.groupTools.batchOptimizeDone", { succeeded: outcome.optimized.length, failed: outcome.failed.length, skipped: outcome.skipped.length, defaultValue: "批量优化完成：成功 {{succeeded}}，失败 {{failed}}，跳过 {{skipped}}" }),
                    );
                    if (outcome.skipped.length) message.warning(t("canvas.groupTools.batchOptimizeSkipped", { names: outcome.skipped.map((item) => item.title).join("、"), defaultValue: "空提示词跳过：{{names}}" }));
                } finally {
                    setBusy(null);
                }
            },
        });
    };

    // 多镜头 multishot（收尾批泳道 A）：单请求多镜头不受当前模型契约支持，明示逐镜派发。
    const confirmMultishotDispatch = () => {
        const shots = multishotShots.filter((shot) => shot.prompt.trim());
        if (!shots.length) {
            message.warning(t("canvas.multishot.none", { defaultValue: "没有可派发的镜头（提示词为空）" }));
            return;
        }
        const totalSec = shots.reduce((sum, shot) => sum + shot.durationSec, 0);
        modal.confirm({
            title: t("canvas.multishot.confirmTitle", { count: shots.length, seconds: totalSec, defaultValue: "逐镜派发 {{count}} 个镜头（共 {{seconds}}s）？" }),
            content: t("canvas.multishot.confirmBody", { defaultValue: "当前模型不支持单请求多镜头：将为每镜建视频配置节点并逐镜独立生成、独立计费，单镜失败不连坐。成片需在时间线拼接。" }),
            okText: t("canvas.multishot.dispatch", { defaultValue: "逐镜派发" }),
            cancelText: t("common.cancel"),
            onOk: async () => {
                const origin = { x: group.position.x + group.width + 80, y: group.position.y };
                const built = buildMultishotNodes({ shots, totalDurationSec: totalSec, singleRequestSupported: false, skipped: [] }, { origin, createId: createToolId });
                onNodesChange([...nodes, ...built.nodes]);
                onConnectionsChange([...connections, ...built.connections]);
                await runItems(built.dispatch.map((item) => ({ nodeId: item.nodeId, mode: "video" as const, prompt: item.prompt, title: item.title })));
            },
        });
    };

    const convertGrid = () => {
        const result = convertGroupToGrid(nodes, groupId, { rows, cols, fillEmpty, showIndex }, () => createToolId("image"), t("canvas.groupTools.gridEmptyCell"));
        if (result.error) {
            message.warning(t(result.error === "not_all_images" ? "canvas.groupTools.gridErrorNotAllImages" : result.error === "empty" ? "canvas.groupTools.gridErrorEmpty" : "canvas.groupTools.gridErrorTooMany"));
            return;
        }
        onNodesChange(result.nodes);
        message.success(t("canvas.groupTools.gridConverted", { rows, cols }));
    };

    // 智能排序（LibTV 对照补齐）：文件名自然序/位置阅读序/创建时间（节点加入序）一键重排。
    const smartSort = (mode: GroupSortMode) => {
        onNodesChange(sortGroupMembers(nodes, groupId, mode, () => createToolId("image"), t("canvas.groupTools.gridEmptyCell")));
        message.success(t(`canvas.groupTools.sorted.${mode}`, { defaultValue: mode === "filename" ? "已按文件名序重排" : mode === "reading" ? "已按位置阅读序重排" : "已按创建时间重排" }));
    };

    const compose = async () => {
        if (!composeGeometry || !imageMembers.length) {
            message.warning(t("canvas.groupTools.composeEmpty"));
            return;
        }
        setBusy("compose");
        try {
            const canvas = document.createElement("canvas");
            canvas.width = composeGeometry.width;
            canvas.height = composeGeometry.height;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("canvas 2d unavailable");
            const membersById = new Map(imageMembers.map((member) => [member.id, member]));
            for (const cell of composeGeometry.cells) {
                const member = membersById.get(cell.nodeId);
                if (!member) continue;
                const blob = member.metadata?.storageKey ? await getImageBlob(member.metadata.storageKey) : null;
                const source = blob ? URL.createObjectURL(blob) : previewUrlFor(member.metadata?.storageKey) || member.metadata?.content;
                if (!source) continue;
                try {
                    const image = await loadImage(source);
                    context.drawImage(image, cell.x, cell.y, cell.width, cell.height);
                } finally {
                    if (blob) URL.revokeObjectURL(source);
                }
            }
            const output = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG encode failed"))), "image/png"));
            const uploaded = await uploadImage(output);
            const node: CanvasNodeData = {
                id: createToolId("image"),
                type: CanvasNodeType.Image,
                title: t("canvas.groupTools.composeTitle", { name: group.title }),
                position: { x: group.position.x + group.width + 80, y: group.position.y },
                width: 340,
                height: Math.max(120, Math.round((340 * uploaded.height) / Math.max(1, uploaded.width))),
                metadata: imageMetadata(uploaded),
            };
            onNodesChange([...nodes, node]);
            onFocusNode?.(node.id);
            message.success(t("canvas.groupTools.composeDone", { width: uploaded.width, height: uploaded.height }));
        } catch (error) {
            message.error(t("canvas.groupTools.composeFailed", { message: error instanceof Error ? error.message : String(error) }));
        } finally {
            setBusy(null);
        }
    };

    const splice = () => {
        const result = buildSpliceNode(nodes, groupId, {
            title: t("canvas.groupTools.spliceTitle", { name: group.title }),
            position: { x: group.position.x + group.width + 80, y: group.position.y },
            createId: () => createToolId("text"),
        });
        if (!result || result.shotCount === 0) {
            message.warning(t("canvas.groupTools.spliceNone"));
            return;
        }
        onNodesChange([...nodes, result.node]);
        onFocusNode?.(result.node.id);
        message.success(t("canvas.groupTools.spliceDone", { count: result.shotCount }));
        if (result.skipped.length) {
            message.warning(
                t("canvas.groupTools.spliceSkipped", {
                    count: result.skipped.length,
                    detail: result.skipped.map((item) => `${item.title}（${t(item.reason === "not_media" ? "canvas.groupTools.spliceSkipNotMedia" : "canvas.groupTools.spliceSkipNoMedia")}）`).join("、"),
                }),
            );
        }
    };

    const savePreset = async () => {
        const preset = snapshotGroupPreset(nodes, connections, groupId, {
            id: createToolId("preset"),
            name: presetName,
            tags: presetTags.split(/[,，]/),
            note: presetNote,
            now: new Date().toISOString(),
        });
        if (!preset) {
            message.warning(t("canvas.groupTools.gridErrorEmpty"));
            return;
        }
        await persistPresets([preset, ...presets]);
        message.success(t("canvas.groupTools.presetSaved", { name: preset.name }));
    };

    const applyPreset = (preset: GroupPreset) => {
        const built = instantiateGroupPreset(preset, {
            origin: { x: group.position.x + group.width + 80, y: group.position.y },
            createId: (kind) => createToolId(kind),
        });
        onNodesChange([...nodes, ...built.nodes]);
        onConnectionsChange([...connections, ...built.connections]);
        onFocusNode?.(built.groupId);
        message.success(t("canvas.groupTools.presetApplied", { name: preset.name }));
    };

    const sectionTitle = "text-xs font-medium";
    const buttonClass = "flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10";
    const buttonStyle = { color: theme.toolbar.item };

    return (
        <Modal open title={`${t("canvas.groupTools.title")} · ${group.title}（${t("canvas.groupTools.members", { count: members.length })}）`} footer={null} width={560} onCancel={onClose}>
            <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1" style={{ color: theme.node.text }}>
                <section className="space-y-2">
                    <div className={sectionTitle}>{t("canvas.groupTools.layoutSection")}</div>
                    <div className="flex flex-wrap gap-1">
                        <button type="button" className={buttonClass} style={buttonStyle} onClick={() => onNodesChange(layoutGroupMembers(nodes, groupId, "grid"))}>
                            <LayoutGrid className="size-3.5" />
                            {t("canvas.groupTools.layoutGrid")}
                        </button>
                        <button type="button" className={buttonClass} style={buttonStyle} onClick={() => onNodesChange(layoutGroupMembers(nodes, groupId, "horizontal"))}>
                            <MoveHorizontal className="size-3.5" />
                            {t("canvas.groupTools.layoutHorizontal")}
                        </button>
                        <button type="button" className={buttonClass} style={buttonStyle} onClick={() => onNodesChange(layoutGroupMembers(nodes, groupId, "vertical"))}>
                            <MoveVertical className="size-3.5" />
                            {t("canvas.groupTools.layoutVertical")}
                        </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                        <span className="flex items-center gap-1 text-[11px]" style={{ color: theme.node.muted }}>
                            <ArrowDownWideNarrow className="size-3.5" />
                            {t("canvas.groupTools.smartSort", { defaultValue: "智能排序" })}
                        </span>
                        <button type="button" className={buttonClass} style={buttonStyle} disabled={members.length < 2} onClick={() => smartSort("filename")}>
                            {t("canvas.groupTools.sortFilename", { defaultValue: "按文件名" })}
                        </button>
                        <button type="button" className={buttonClass} style={buttonStyle} disabled={members.length < 2} onClick={() => smartSort("reading")}>
                            {t("canvas.groupTools.sortReading", { defaultValue: "按位置阅读序" })}
                        </button>
                        <button type="button" className={buttonClass} style={buttonStyle} disabled={members.length < 2} title={t("canvas.groupTools.sortCreatedHint", { defaultValue: "按节点加入画布的先后序（创建时间）" })} onClick={() => smartSort("created")}>
                            {t("canvas.groupTools.sortCreated", { defaultValue: "按创建时间" })}
                        </button>
                    </div>
                    <div className="max-h-36 space-y-0.5 overflow-y-auto">
                        {members.map((member, index) => (
                            <div key={member.id} className="flex items-center gap-1 text-[11px]">
                                <span className="w-6 shrink-0 tabular-nums" style={{ color: theme.node.muted }}>
                                    {index + 1}
                                </span>
                                <span className="min-w-0 flex-1 truncate">{member.title}</span>
                                <button type="button" className={buttonClass} style={buttonStyle} title={t("canvas.groupTools.moveEarlier")} disabled={index === 0} onClick={() => onNodesChange(moveGroupMember(nodes, groupId, member.id, -1))}>
                                    <ArrowUp className="size-3.5" />
                                </button>
                                <button
                                    type="button"
                                    className={buttonClass}
                                    style={buttonStyle}
                                    title={t("canvas.groupTools.moveLater")}
                                    disabled={index === members.length - 1}
                                    onClick={() => onNodesChange(moveGroupMember(nodes, groupId, member.id, 1))}
                                >
                                    <ArrowDown className="size-3.5" />
                                </button>
                            </div>
                        ))}
                    </div>
                </section>

                <section className="space-y-2">
                    <div className={sectionTitle}>
                        {t("canvas.groupTools.gridSection")}
                        {grid ? (
                            <span className="ml-2 font-normal" style={{ color: theme.node.muted }}>
                                {t("canvas.groupTools.gridState", { rows: grid.rows, cols: grid.cols, cells: grid.rows * grid.cols })}
                            </span>
                        ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <label className="flex items-center gap-1">
                            {t("canvas.groupTools.gridRows")}
                            <InputNumber size="small" min={1} max={25} value={rows} onChange={(value) => setRows(value || 1)} />
                        </label>
                        <label className="flex items-center gap-1">
                            {t("canvas.groupTools.gridCols")}
                            <InputNumber size="small" min={1} max={25} value={cols} onChange={(value) => setCols(value || 1)} />
                        </label>
                        <Checkbox checked={fillEmpty} onChange={(event) => setFillEmpty(event.target.checked)}>
                            {t("canvas.groupTools.gridFillEmpty")}
                        </Checkbox>
                        <Checkbox
                            checked={showIndex}
                            onChange={(event) => {
                                setShowIndex(event.target.checked);
                                if (grid) onNodesChange(setGridShowIndex(nodes, groupId, event.target.checked));
                            }}
                        >
                            {t("canvas.groupTools.gridShowIndex")}
                        </Checkbox>
                    </div>
                    <div className="flex flex-wrap gap-1">
                        <button type="button" className={buttonClass} style={buttonStyle} onClick={convertGrid}>
                            <Grid2x2 className="size-3.5" />
                            {t("canvas.groupTools.convertToGrid")}
                        </button>
                        {grid ? (
                            <button
                                type="button"
                                className={buttonClass}
                                style={buttonStyle}
                                onClick={() => {
                                    onNodesChange(clearStoryboardGrid(nodes, groupId));
                                    message.success(t("canvas.groupTools.gridCleared"));
                                }}
                            >
                                {t("canvas.groupTools.clearGrid")}
                            </button>
                        ) : null}
                    </div>
                </section>

                <section className="space-y-2">
                    <div className={sectionTitle}>{t("canvas.groupTools.generateSection")}</div>
                    <Segmented
                        size="small"
                        value={scope}
                        onChange={(value) => setScope(value as GroupGenerateScope)}
                        options={[
                            { label: t("canvas.groupTools.scopePending"), value: "pending" },
                            { label: t("canvas.groupTools.scopeAll"), value: "all" },
                        ]}
                    />
                    <div className="flex flex-wrap gap-1">
                        <button type="button" className={buttonClass} style={buttonStyle} disabled={Boolean(busy)} onClick={confirmRegenerate}>
                            {t("canvas.groupTools.regenerate", { count: regeneratePlan.items.length })}
                        </button>
                        {grid && gridBatchPlan ? (
                            <button type="button" className={buttonClass} style={buttonStyle} disabled={Boolean(busy)} onClick={confirmGridBatch}>
                                {t("canvas.groupTools.gridBatch")}（{gridBatchPlan.items.length}）
                            </button>
                        ) : null}
                        <button type="button" className={buttonClass} style={buttonStyle} disabled={Boolean(busy)} onClick={confirmBatchOptimize}>
                            {t("canvas.groupTools.batchOptimize", { defaultValue: "批量优化提示词" })}
                        </button>
                    </div>
                    {batchProgress ? (
                        <div className="space-y-1">
                            <div className="h-1.5 overflow-hidden rounded-full" style={{ background: theme.node.fill }}>
                                <div className="h-full rounded-full transition-all" style={{ width: `${batchProgress.total ? Math.round((batchProgress.done / batchProgress.total) * 100) : 100}%`, background: batchProgress.failed.length ? theme.error.strong : theme.selection.stroke }} />
                            </div>
                            <div className="text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                                {t("canvas.groupTools.batchProgress", { done: batchProgress.done, total: batchProgress.total, failed: batchProgress.failed.length, defaultValue: "进度 {{done}}/{{total}}，失败 {{failed}}" })}
                            </div>
                            {batchProgress.failed.map((failure) => (
                                <button key={failure.nodeId} type="button" className="block w-full rounded-md px-2 py-1 text-left text-[11px] leading-4 transition hover:bg-black/5 dark:hover:bg-white/10" title={t("canvas.groupRun.locate", { defaultValue: "定位到该节点" })} onClick={() => onFocusNode?.(failure.nodeId)}>
                                    <span className="font-medium" style={{ color: theme.error.strong }}>{failure.title}</span>
                                    <span className="block break-words" style={{ color: theme.node.muted }}>{failure.message}</span>
                                </button>
                            ))}
                        </div>
                    ) : null}
                    {grid && gridBatchPlan ? (
                        <div className="text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                            {t("canvas.groupTools.gridBatchCounts", gridBatchPlan.counts)}
                        </div>
                    ) : null}
                </section>

                <section className="space-y-2">
                    <div className={sectionTitle}>{t("canvas.multishot.section", { defaultValue: "多镜头编排（multishot）" })}</div>
                    <div className="text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                        {t("canvas.multishot.notice", { defaultValue: "当前模型不支持单请求多镜头：此处本地组装分镜，派发时逐镜独立生成（独立计费），成片在时间线拼接。" })}
                    </div>
                    {multishotSkipped.length ? (
                        <div className="text-[11px]" style={{ color: theme.node.muted }}>
                            {t("canvas.multishot.skipped", { names: multishotSkipped.join("、"), defaultValue: "无提示词未成镜：{{names}}" })}
                        </div>
                    ) : null}
                    <div className="space-y-1.5">
                        {multishotShots.map((shot, index) => (
                            <div key={index} className="flex items-center gap-1.5">
                                <span className="w-10 shrink-0 text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                                    {t("canvas.multishot.shot", { index: index + 1, defaultValue: "镜头{{index}}" })}
                                </span>
                                <Input
                                    size="small"
                                    value={shot.prompt}
                                    onChange={(event) => setMultishotShots(multishotShots.map((item, itemIndex) => (itemIndex === index ? { ...item, prompt: event.target.value } : item)))}
                                />
                                <InputNumber
                                    size="small"
                                    min={1}
                                    max={60}
                                    value={shot.durationSec}
                                    addonAfter="s"
                                    className="!w-24 shrink-0"
                                    onChange={(value) => setMultishotShots(multishotShots.map((item, itemIndex) => (itemIndex === index ? { ...item, durationSec: value || 5 } : item)))}
                                />
                                <button type="button" className={buttonClass} style={buttonStyle} aria-label={t("common.delete")} onClick={() => setMultishotShots(multishotShots.filter((_, itemIndex) => itemIndex !== index))}>
                                    ×
                                </button>
                            </div>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                        <button type="button" className={buttonClass} style={buttonStyle} onClick={() => setMultishotShots([...multishotShots, { title: t("canvas.multishot.shot", { index: multishotShots.length + 1, defaultValue: "镜头{{index}}" }), prompt: "", durationSec: 5 }])}>
                            {t("canvas.multishot.addShot", { defaultValue: "添加镜头" })}
                        </button>
                        <button
                            type="button"
                            className={buttonClass}
                            style={buttonStyle}
                            disabled={!multishotShots.length}
                            onClick={() => {
                                void navigator.clipboard.writeText(buildMultishotAssembledPrompt(multishotShots, i18n.language)).then(
                                    () => message.success(t("canvas.multishot.copied", { defaultValue: "已复制单视频分镜组装提示词" })),
                                    () => message.error(t("canvas.multishot.copyFailed", { defaultValue: "复制失败，请检查剪贴板权限" })),
                                );
                            }}
                        >
                            {t("canvas.multishot.copyAssembled", { defaultValue: "复制组装提示词" })}
                        </button>
                        <button type="button" className={buttonClass} style={buttonStyle} disabled={Boolean(busy) || !multishotShots.length} onClick={confirmMultishotDispatch}>
                            {t("canvas.multishot.dispatchCount", { count: multishotShots.length, seconds: multishotShots.reduce((sum, shot) => sum + shot.durationSec, 0), defaultValue: "逐镜派发（{{count}} 镜 · 共 {{seconds}}s）" })}
                        </button>
                    </div>
                </section>

                <section className="space-y-2">
                    <div className={sectionTitle}>{t("canvas.groupTools.composeSection")}</div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <label className="flex items-center gap-1">
                            {t("canvas.groupTools.composeGap")}
                            <InputNumber size="small" min={0} max={200} value={gap} onChange={(value) => setGap(value || 0)} />
                        </label>
                        <button type="button" className={buttonClass} style={buttonStyle} disabled={Boolean(busy) || !imageMembers.length} onClick={() => void compose()}>
                            {t("canvas.groupTools.compose")}
                        </button>
                    </div>
                    {composeGeometry ? (
                        <div className="text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                            {t("canvas.groupTools.composeSize", composeGeometry)}
                        </div>
                    ) : null}
                </section>

                <section className="space-y-2">
                    <div className={sectionTitle}>{t("canvas.groupTools.spliceSection")}</div>
                    <button type="button" className={buttonClass} style={buttonStyle} onClick={splice}>
                        {t("canvas.groupTools.splice")}
                    </button>
                </section>

                <section className="space-y-2">
                    <div className={sectionTitle}>{t("canvas.groupTools.presetSection")}</div>
                    {presetsCorrupt ? (
                        <div className="text-[11px]" style={{ color: theme.error.strong }}>
                            {t("canvas.groupTools.presetCorrupt")}
                        </div>
                    ) : (
                        <>
                            <div className="grid grid-cols-2 gap-2">
                                <Input size="small" value={presetName} placeholder={t("canvas.groupTools.presetName")} onChange={(event) => setPresetName(event.target.value)} />
                                <Input size="small" value={presetTags} placeholder={t("canvas.groupTools.presetTags")} onChange={(event) => setPresetTags(event.target.value)} />
                            </div>
                            <Input size="small" value={presetNote} placeholder={t("canvas.groupTools.presetNote")} onChange={(event) => setPresetNote(event.target.value)} />
                            <button type="button" className={buttonClass} style={buttonStyle} onClick={() => void savePreset()}>
                                {t("canvas.groupTools.presetSave")}
                            </button>
                            {presets.length === 0 ? (
                                <div className="text-[11px]" style={{ color: theme.node.muted }}>
                                    {t("canvas.groupTools.presetEmpty")}
                                </div>
                            ) : (
                                <div className="max-h-44 space-y-1 overflow-y-auto">
                                    {presets.map((preset) => (
                                        <div key={preset.id} className="flex items-center gap-2 text-[11px]">
                                            {preset.coverStorageKey || preset.coverContent ? (
                                                <img src={previewUrlFor(preset.coverStorageKey) || preset.coverContent} alt="" className="size-8 shrink-0 rounded-md object-cover" />
                                            ) : (
                                                <span className="grid size-8 shrink-0 place-items-center rounded-md" style={{ background: theme.node.fill }}>
                                                    <LayoutGrid className="size-4" style={{ color: theme.node.faint }} />
                                                </span>
                                            )}
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate font-medium">{preset.name}</span>
                                                <span className="block truncate" style={{ color: theme.node.muted }}>
                                                    {[t("canvas.groupTools.presetMembers", { count: preset.members.length }), preset.tags.join("、"), preset.note].filter(Boolean).join(" · ")}
                                                </span>
                                            </span>
                                            <button type="button" className={buttonClass} style={buttonStyle} onClick={() => applyPreset(preset)}>
                                                {t("canvas.groupTools.presetApply")}
                                            </button>
                                            <button type="button" className={buttonClass} style={{ color: theme.error.strong }} onClick={() => void persistPresets(presets.filter((item) => item.id !== preset.id))}>
                                                {t("canvas.groupTools.presetDelete")}
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
                </section>
            </div>
        </Modal>
    );
}

function loadImage(source: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(`image load failed: ${source.slice(0, 80)}`));
        image.src = source;
    });
}
