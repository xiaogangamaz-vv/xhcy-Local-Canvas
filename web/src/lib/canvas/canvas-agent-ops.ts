import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { applyGroupSelection, applyUngroupSelection, collectGroupMemberNodes, getGroupWrapRect, validateConnection } from "@/lib/canvas/canvas-node-geometry";
import { duplicateSelection } from "@/lib/canvas/canvas-shell-actions";
import type { DirectorCaptureResult } from "@/lib/canvas/director3d/capture-registry";
import type { DirectorRenderPass } from "@/lib/canvas/director3d/render-passes";
import { getNodeSpec, isRegisteredNodeType } from "@/lib/canvas/node-registry";
import type { DocumentKind } from "@/lib/canvas/document-tree";
import type { SubjectKind, SubjectLockImage, SubjectProfile } from "@/lib/canvas/subject-library";
import { applyTimelineEdit, type SequenceEdits, type TimelineEditInput } from "@/lib/canvas/sequence-model";
import { readNodeStoryboardMirror } from "@/lib/canvas/storyboard-mirror";
import { postprocessStoryboardMirror, type StoryboardShotDraft } from "@/lib/canvas/storyboard-postprocess";
import { applyScriptAction, buildCreateScript, checkEpisode, type CreateScriptInput, type EpisodeCheckReport, type ScriptActionInput } from "@/lib/canvas/script-tools";
import { applyDirectorSceneAction, summarizeDirectorScene, type DirectorSceneActionInput, type DirectorSceneSummary } from "@/lib/canvas/director3d/scene-agent";
import { findStoryboardMirrorNodes } from "@/lib/canvas/storyboard-mirror";
import { fitTextNode } from "@/lib/canvas/text-node-size";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata, type CanvasNodeTypeId, type ViewportTransform } from "@/types/canvas";

export type CanvasAgentOp =
    | { type: "add_node"; id?: string; nodeType?: CanvasNodeTypeId; title?: string; position?: { x: number; y: number }; x?: number; y?: number; width?: number; height?: number; metadata?: CanvasNodeMetadata }
    | { type: "update_node"; id: string; patch?: Partial<CanvasNodeData>; metadata?: CanvasNodeMetadata }
    | { type: "delete_node"; id?: string; ids?: string[]; nodeType?: CanvasNodeTypeId }
    | { type: "delete_connections"; id?: string; ids?: string[]; all?: boolean }
    | { type: "connect_nodes"; id?: string; fromNodeId: string; toNodeId: string }
    | { type: "insert_between"; id?: string; nodeType?: CanvasNodeTypeId; title?: string; position?: { x: number; y: number }; x?: number; y?: number; width?: number; height?: number; metadata?: CanvasNodeMetadata; fromNodeId: string; toNodeId: string }
    | { type: "align_nodes"; ids: string[]; align: "left" | "right" | "top" | "bottom" | "centerX" | "centerY" }
    | { type: "distribute_nodes"; ids: string[]; direction: "horizontal" | "vertical" }
    | { type: "set_viewport"; viewport: ViewportTransform }
    | { type: "select_nodes"; ids: string[] }
    | { type: "run_generation"; nodeId: string; mode?: "text" | "image" | "video" | "audio"; prompt?: string }
    /** 主体存档：不落画布节点，由面板层摘出后直调主体库执行（见 subject-library-agent），这里只登记为已知类型。 */
    | { type: "subjects_save"; name: string; kind?: SubjectKind; themeId?: string; folder?: string; profile?: Partial<SubjectProfile>; lockImages?: SubjectLockImage[]; tags?: string[] }
    /** 文档写入（M4）：不落画布节点，由面板层摘出后直调文档执行层（见 document-agent），这里只登记为已知类型。 */
    | { type: "docs_write"; docId?: string; parentId?: string | null; title?: string; kind?: DocumentKind; content?: string; baseRevision?: number }
    /** 文档删除（M4）：同 docs_write，连同整棵子树删除。 */
    | { type: "docs_delete"; docId: string }
    /** 时间线编辑（ComfyReel #20 edit_timeline）：改顺序/时长/停用/转场/轨道，校验与应用走 sequence-model 的 applyTimelineEdit，整单成败。 */
    | ({ type: "edit_timeline" } & TimelineEditInput)
    /** 剧本专用工具（create_script）：建带分镜镜像的剧本节点，组装走 script-tools，确认位恒空。 */
    | ({ type: "create_script"; id?: string; position?: { x: number; y: number }; x?: number; y?: number } & CreateScriptInput)
    /** 剧本专用工具（script_action）：追加/替换/改镜/删镜/移 Step，确认位强制保留既有值。 */
    | ({ type: "script_action"; nodeId: string } & ScriptActionInput)
    /** 分集检查（episode_check）：只读体检分镜镜像，报告进回执，不改状态。nodeId 缺省查全部剧本节点。 */
    | { type: "episode_check"; nodeId?: string }
    /** 导演台场景摘要（director_scene）：只读，摘要进回执 directorScene。nodeId 缺省查全部导演台节点。 */
    | { type: "director_scene"; nodeId?: string }
    /** 导演台结构化操作（director_scene_action）：增删改物体/机位、当前机位、分组、全景、关键帧，整单成败，锁定物体拒绝。 */
    | ({ type: "director_scene_action"; nodeId: string } & DirectorSceneActionInput)
    /** 导演台截图（director_capture）：不落节点分发，由面板层摘出经 capture-registry 真渲染落图片节点，结果并回回执。 */
    | { type: "director_capture"; nodeId: string; cameraId?: string }
    /** 导演台通道渲染（director_render_pass）：同 director_capture 的摘出口径，渲染深度/法线/近似线稿落图片节点。 */
    | { type: "director_render_pass"; nodeId: string; pass: DirectorRenderPass }
    /** 复制节点（duplicate_nodes）：与 Ctrl+D 同口径 duplicateSelection，含组内连线重映射；锁定节点拒绝。 */
    | { type: "duplicate_nodes"; ids: string[]; offset?: { x: number; y: number } }
    /** 成组/解组（group_nodes）：action=group 把 ids 打成新组（title 可选），ungroup 解散 ids 所在组/释放成员。 */
    | { type: "group_nodes"; action: "group" | "ungroup"; ids: string[]; title?: string };

const KNOWN_OP_TYPES = new Set(["add_node", "update_node", "delete_node", "delete_connections", "connect_nodes", "insert_between", "align_nodes", "distribute_nodes", "set_viewport", "select_nodes", "run_generation", "subjects_save", "docs_write", "docs_delete", "edit_timeline", "create_script", "script_action", "episode_check", "director_scene", "director_scene_action", "director_capture", "director_render_pass", "duplicate_nodes", "group_nodes"]);

/** 把数字字符串宽容地转成数字（模型偶尔会把坐标写成字符串）；转不了就原样返回，交给主流程按失败处理。 */
function coerceNumber(value: unknown): unknown {
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
    return value;
}

/**
 * ops 落地前的清洗层（借 drawio/tldraw 的 repair 思路）：只修无歧义的小错——坐标/尺寸的数字字符串转数字；
 * 修不了的原样透传，由主流程逐条回执失败原因，不静默吞掉。
 */
export function sanitizeCanvasAgentOp(op: CanvasAgentOp): CanvasAgentOp {
    if (!op || typeof op !== "object") return op;
    const record = op as unknown as Record<string, unknown>;
    const next: Record<string, unknown> = { ...record };
    for (const key of ["x", "y", "width", "height"]) {
        if (key in next) next[key] = coerceNumber(next[key]);
    }
    if (next.position && typeof next.position === "object") {
        const position = next.position as Record<string, unknown>;
        next.position = { ...position, x: coerceNumber(position.x), y: coerceNumber(position.y) };
    }
    if (next.patch && typeof next.patch === "object") {
        const patch = { ...(next.patch as Record<string, unknown>) };
        for (const key of ["width", "height"]) if (key in patch) patch[key] = coerceNumber(patch[key]);
        if (patch.position && typeof patch.position === "object") {
            const position = patch.position as Record<string, unknown>;
            patch.position = { ...position, x: coerceNumber(position.x), y: coerceNumber(position.y) };
        }
        next.patch = patch;
    }
    return next as CanvasAgentOp;
}

export type CanvasAgentSnapshot = {
    projectId: string;
    title: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    selectedNodeIds: string[];
    viewport: ViewportTransform;
    /** 本轮 @ 引用的节点 id（面板发送回合前随快照上报，Agent 侧据此给这些节点全量信息）。 */
    focusNodeIds?: string[];
    /** 已落盘的时间线编辑（项目数据 sequence 字段）；edit_timeline 在此基础上改，桥接层负责回写。 */
    sequence?: SequenceEdits;
    receipt?: CanvasAgentOpReceipt;
};

/** 写操作逐条回执：哪些 op 生效、哪些失败及原因、新建/受影响的节点与连线。 */
export type CanvasAgentOpReceipt = {
    applied: number;
    failed: Array<{ index: number; type: string; error: string }>;
    createdNodes: Array<{ id: string; type: string; title?: string; x: number; y: number; width: number; height: number }>;
    updatedNodeIds: string[];
    deletedNodeIds: string[];
    createdConnections: Array<{ id: string; fromNodeId: string; toNodeId: string }>;
    deletedConnectionIds: string[];
    /** subjects_save 的落库结果（面板层执行主体库写入后并入；纯画布节点分发/试算时缺省）。 */
    subjects?: Array<{ id: string; name: string; kind: string; action: "created" | "updated" }>;
    /** docs_write / docs_delete 的落库结果（面板层执行文档写入后并入；纯画布节点分发/试算时缺省）。 */
    docs?: Array<{ id: string; title: string; action: "created" | "updated" | "deleted" }>;
    /** edit_timeline 的应用摘要（逐项中文说明，Agent 据此向用户汇报改了什么）。 */
    timeline?: string[];
    /** create_script / script_action 的应用摘要。 */
    script?: string[];
    /** episode_check 的分集检查报告（只读）。 */
    episodeCheck?: EpisodeCheckReport[];
    /** director_scene 的场景摘要（只读，逐导演台节点一条）。 */
    directorScene?: DirectorSceneSummary[];
    /** director_scene_action 的应用摘要。 */
    director?: string[];
    /** director_capture / director_render_pass 的结果（面板层执行后并入；纯分发/试算时缺省）。available=false 带原文原因，不冒充已截图。 */
    directorCapture?: DirectorCaptureResult;
    /** duplicate_nodes / group_nodes 的应用摘要。 */
    structure?: string[];
};

export function summarizeCanvasAgentOps(ops?: CanvasAgentOp[]) {
    const counts = (Array.isArray(ops) ? ops : []).reduce<Record<string, number>>((acc, op) => {
        if (!op?.type) return acc;
        acc[op.type] = (acc[op.type] || 0) + 1;
        return acc;
    }, {});
    return Object.entries(counts)
        .map(([type, count]) => `${opLabel(type)} ${count}`)
        .join("，");
}

/**
 * 分镜镜像写路径后处理：Agent 经 ops 写 metadata.storyboard 时先过确定性后处理层——
 * 景别/时长归一，改稿时按内容指纹/镜号继承旧镜头的稳定 id 与产物引用（见 storyboard-postprocess）。
 * 形状不对齐（不是完整镜像草稿）时原样透传，读路径的校验兜底；后处理本身抛错也不拦 op。
 */
function postprocessStoryboardMetadata(currentNode: CanvasNodeData | undefined, metadata: CanvasNodeMetadata | undefined): CanvasNodeMetadata | undefined {
    const draft: unknown = metadata?.storyboard;
    if (!metadata || !draft || typeof draft !== "object" || Array.isArray(draft)) return metadata;
    const candidate = draft as { version?: unknown; step?: unknown; confirmedSteps?: unknown; shots?: unknown };
    if (candidate.version !== 1 || typeof candidate.step !== "number" || !Array.isArray(candidate.confirmedSteps) || !Array.isArray(candidate.shots)) return metadata;
    try {
        const prev = currentNode ? readNodeStoryboardMirror(currentNode) : null;
        const { mirror } = postprocessStoryboardMirror(prev, {
            version: 1,
            step: candidate.step,
            // 确认位仅用户：Agent 草稿自填的 confirmedSteps 一律忽略，保留既有镜像的（新建为 []），
            // 与 script-tools 专用工具同口径，不给原始 metadata 写入留旁路。
            confirmedSteps: prev?.confirmedSteps ?? [],
            shots: candidate.shots as StoryboardShotDraft[],
        });
        return { ...metadata, storyboard: mirror };
    } catch {
        return metadata;
    }
}

export function applyCanvasAgentOps(snapshot: CanvasAgentSnapshot, ops?: CanvasAgentOp[]) {
    let nodes = snapshot.nodes;
    let connections = snapshot.connections;
    let selectedNodeIds = snapshot.selectedNodeIds;
    let viewport = snapshot.viewport;
    let sequence = snapshot.sequence;
    const receipt: CanvasAgentOpReceipt = { applied: 0, failed: [], createdNodes: [], updatedNodeIds: [], deletedNodeIds: [], createdConnections: [], deletedConnectionIds: [] };
    const fail = (index: number, type: string, error: string) => receipt.failed.push({ index, type, error });
    // locked 第二道防线：目标节点被用户锁定时写改类 op 直接记失败（整批拒绝在 Agent 侧，这里只兜底逐条拦）。
    const lockedNode = (id: string) => nodes.find((node) => node.id === id && node.metadata?.locked === true);

    (Array.isArray(ops) ? ops : []).forEach((rawOp, index) => {
        const op = sanitizeCanvasAgentOp(rawOp);
        if (!op?.type) {
            fail(index, "unknown", "缺少操作类型");
            return;
        }
        if (!KNOWN_OP_TYPES.has(op.type)) {
            fail(index, String(op.type), `未知操作类型：${String(op.type)}`);
            return;
        }
        if (op.type === "run_generation") return;
        // subjects_save 不碰画布状态：与 run_generation 一样在上层被摘出单独执行，这里不计 applied/failed，
        // 由面板层把主体库执行结果（applied/failed/subjects）按原下标并回这批回执。
        if (op.type === "subjects_save") return;
        // docs_write / docs_delete 同理：不碰画布状态，面板层摘出走文档执行层，结果按原下标并回回执。
        if (op.type === "docs_write" || op.type === "docs_delete") return;
        // director_capture / director_render_pass 需要已挂载的视口句柄：面板层摘出经
        // capture-registry 真渲染落图片节点，结果按原下标并回回执；纯分发/干跑试算不在此计账。
        if (op.type === "director_capture" || op.type === "director_render_pass") return;
        if (op.type === "edit_timeline") {
            // 时间线编辑在本层直接算（纯函数校验+应用）：任一键对不上整单拒绝并逐条回执，
            // 成功则把新 sequence 放回快照，桥接层回写项目状态（走既有历史/持久化，可撤销）。
            const result = applyTimelineEdit(nodes, sequence, op);
            if (result.errors.length) {
                for (const error of result.errors) fail(index, op.type, error);
                return;
            }
            sequence = result.edits;
            receipt.applied += 1;
            receipt.timeline = [...(receipt.timeline || []), ...result.summary];
            return;
        }
        if (op.type === "create_script") {
            // 幂等：确定性 id 已存在时返回既有节点，不重复建（与 add_node 同口径）。
            if (op.id) {
                const existing = nodes.find((node) => node.id === op.id);
                if (existing) {
                    selectedNodeIds = [existing.id];
                    receipt.applied += 1;
                    receipt.createdNodes.push({ id: existing.id, type: existing.type, title: existing.title, x: existing.position.x, y: existing.position.y, width: existing.width, height: existing.height });
                    receipt.script = [...(receipt.script || []), `剧本节点已存在，未重复创建：${existing.title}`];
                    return;
                }
            }
            const built = buildCreateScript(op);
            if ("errors" in built) {
                for (const error of built.errors) fail(index, op.type, error);
                return;
            }
            const spec = getNodeSpec(CanvasNodeType.Text);
            const node: CanvasNodeData = fitTextNode({
                id: op.id || `script-${Date.now()}-${index}`,
                type: CanvasNodeType.Text,
                title: built.title,
                position: op.position || { x: op.x ?? index * 36, y: op.y ?? index * 36 },
                width: spec.width,
                height: spec.height,
                metadata: { content: built.content, status: "success", fontSize: 14, storyboard: built.mirror },
            });
            nodes = [...nodes, node];
            selectedNodeIds = [node.id];
            receipt.applied += 1;
            receipt.createdNodes.push({ id: node.id, type: node.type, title: node.title, x: node.position.x, y: node.position.y, width: node.width, height: node.height });
            receipt.script = [...(receipt.script || []), ...built.summary];
            return;
        }
        if (op.type === "script_action") {
            const target = nodes.find((node) => node.id === op.nodeId);
            if (!target) {
                fail(index, op.type, `节点不存在：${op.nodeId}`);
                return;
            }
            if (lockedNode(op.nodeId)) {
                fail(index, op.type, `节点已锁定，无法修改：${op.nodeId}`);
                return;
            }
            const mirror = readNodeStoryboardMirror(target);
            if (!mirror) {
                fail(index, op.type, `节点没有有效的分镜镜像，先用 create_script 建剧本：${op.nodeId}`);
                return;
            }
            const result = applyScriptAction(mirror, op);
            if ("errors" in result) {
                for (const error of result.errors) fail(index, op.type, error);
                return;
            }
            nodes = nodes.map((node) => (node.id === op.nodeId ? { ...node, metadata: { ...node.metadata, storyboard: result.mirror } } : node));
            receipt.applied += 1;
            receipt.updatedNodeIds.push(op.nodeId);
            receipt.script = [...(receipt.script || []), ...result.summary];
            return;
        }
        if (op.type === "episode_check") {
            const targets = op.nodeId ? nodes.filter((node) => node.id === op.nodeId) : nodes;
            if (op.nodeId && !targets.length) {
                fail(index, op.type, `节点不存在：${op.nodeId}`);
                return;
            }
            const found = findStoryboardMirrorNodes(targets);
            if (!found.length) {
                fail(index, op.type, op.nodeId ? `节点没有有效的分镜镜像：${op.nodeId}` : "画布上没有带分镜镜像的剧本节点");
                return;
            }
            const nodeIds = new Set(nodes.map((node) => node.id));
            receipt.episodeCheck = [...(receipt.episodeCheck || []), ...found.map(({ node, mirror }) => checkEpisode(node.id, node.title, mirror, (id) => nodeIds.has(id)))];
            receipt.applied += 1;
            return;
        }
        if (op.type === "director_scene" || op.type === "director_scene_action") {
            // 导演台节点判定：节点类型 director3d，或 metadata 带 directorScene（防类型漂移）。
            const isDirectorNode = (node: CanvasNodeData) => node.type === CanvasNodeType.Director3d || Boolean(node.metadata?.directorScene);
            if (op.type === "director_scene") {
                const targets = op.nodeId ? nodes.filter((node) => node.id === op.nodeId) : nodes.filter(isDirectorNode);
                if (op.nodeId && !targets.length) {
                    fail(index, op.type, `节点不存在：${op.nodeId}`);
                    return;
                }
                const found = targets.filter(isDirectorNode);
                if (!found.length) {
                    fail(index, op.type, op.nodeId ? `节点不是导演台节点：${op.nodeId}` : "画布上没有导演台节点");
                    return;
                }
                receipt.directorScene = [...(receipt.directorScene || []), ...found.map((node) => summarizeDirectorScene(node.id, node.title, node.metadata?.directorScene))];
                receipt.applied += 1;
                return;
            }
            const target = nodes.find((node) => node.id === op.nodeId);
            if (!target) {
                fail(index, op.type, `节点不存在：${op.nodeId}`);
                return;
            }
            if (!isDirectorNode(target)) {
                fail(index, op.type, `节点不是导演台节点：${op.nodeId}`);
                return;
            }
            if (lockedNode(op.nodeId)) {
                fail(index, op.type, `节点已锁定，无法修改：${op.nodeId}`);
                return;
            }
            const result = applyDirectorSceneAction(target.metadata?.directorScene, op);
            if ("errors" in result) {
                for (const error of result.errors) fail(index, op.type, error);
                return;
            }
            nodes = nodes.map((node) => (node.id === op.nodeId ? { ...node, metadata: { ...node.metadata, directorScene: result.scene } } : node));
            receipt.applied += 1;
            receipt.updatedNodeIds.push(op.nodeId);
            receipt.director = [...(receipt.director || []), ...result.summary];
            return;
        }
        if (op.type === "duplicate_nodes") {
            const ids = Array.isArray(op.ids) ? op.ids.filter((id) => typeof id === "string" && id) : [];
            if (!ids.length) {
                fail(index, op.type, "duplicate_nodes 需要非空 ids（要复制的节点 id 数组）");
                return;
            }
            const missing = ids.filter((id) => !nodes.some((node) => node.id === id));
            if (missing.length) {
                fail(index, op.type, `节点不存在：${missing.join("、")}`);
                return;
            }
            const lockedTargets = ids.filter((id) => lockedNode(id));
            if (lockedTargets.length) {
                fail(index, op.type, `节点已锁定，无法复制：${lockedTargets.join("、")}`);
                return;
            }
            const offset =
                op.offset && Number.isFinite(op.offset.x) && Number.isFinite(op.offset.y) ? op.offset : { x: 36, y: 36 };
            const result = duplicateSelection(nodes, connections, new Set(ids), () => nanoid(), () => nanoid(), offset);
            if (!result) {
                fail(index, op.type, "没有可复制的节点");
                return;
            }
            nodes = [...nodes, ...result.nodes];
            connections = [...connections, ...result.connections];
            selectedNodeIds = result.selectedIds;
            receipt.applied += 1;
            receipt.createdNodes.push(
                ...result.nodes.map((node) => ({ id: node.id, type: node.type, title: node.title, x: node.position.x, y: node.position.y, width: node.width, height: node.height })),
            );
            receipt.createdConnections.push(...result.connections.map((conn) => ({ id: conn.id, fromNodeId: conn.fromNodeId, toNodeId: conn.toNodeId })));
            receipt.structure = [...(receipt.structure || []), `已复制 ${result.nodes.length} 个节点（含 ${result.connections.length} 条连线），副本已选中`];
            return;
        }
        if (op.type === "group_nodes") {
            const ids = Array.isArray(op.ids) ? op.ids.filter((id) => typeof id === "string" && id) : [];
            if (op.action !== "group" && op.action !== "ungroup") {
                fail(index, op.type, `group_nodes.action 只认 group/ungroup，收到：${String(op.action)}`);
                return;
            }
            if (!ids.length) {
                fail(index, op.type, "group_nodes 需要非空 ids");
                return;
            }
            const missing = ids.filter((id) => !nodes.some((node) => node.id === id));
            if (missing.length) {
                fail(index, op.type, `节点不存在：${missing.join("、")}`);
                return;
            }
            const lockedTargets = ids.filter((id) => lockedNode(id));
            if (lockedTargets.length) {
                fail(index, op.type, `节点已锁定，无法${op.action === "group" ? "成组" : "解组"}：${lockedTargets.join("、")}`);
                return;
            }
            if (op.action === "group") {
                const members = collectGroupMemberNodes(new Set(ids), nodes);
                if (members.length < 2) {
                    fail(index, op.type, `成组至少需要 2 个成员节点，当前可成组 ${members.length} 个`);
                    return;
                }
                const rect = getGroupWrapRect(members);
                const groupNode: CanvasNodeData = {
                    id: nanoid(),
                    type: CanvasNodeType.Group,
                    title: typeof op.title === "string" && op.title.trim() ? op.title.trim() : "分组",
                    position: { x: rect.x, y: rect.y },
                    width: rect.width,
                    height: rect.height,
                    metadata: {},
                };
                const result = applyGroupSelection(new Set(ids), nodes, connections, groupNode);
                if (!result) {
                    fail(index, op.type, "成组失败：成员不足或已同组");
                    return;
                }
                nodes = result.nodes;
                connections = result.connections;
                selectedNodeIds = result.selectedIds;
                receipt.applied += 1;
                receipt.createdNodes.push({ id: groupNode.id, type: groupNode.type, title: groupNode.title, x: rect.x, y: rect.y, width: rect.width, height: rect.height });
                receipt.updatedNodeIds.push(...members.map((node) => node.id));
                receipt.structure = [...(receipt.structure || []), `已把 ${members.length} 个节点打成组「${groupNode.title}」（${groupNode.id}）`];
            } else {
                const result = applyUngroupSelection(new Set(ids), nodes, connections);
                if (!result) {
                    fail(index, op.type, "解组失败：所选节点不在任何分组内");
                    return;
                }
                const removedGroupIds = nodes.filter((node) => node.type === CanvasNodeType.Group && !result.nodes.some((next) => next.id === node.id)).map((node) => node.id);
                nodes = result.nodes;
                connections = result.connections;
                selectedNodeIds = result.selectedIds;
                receipt.applied += 1;
                receipt.deletedNodeIds.push(...removedGroupIds);
                receipt.updatedNodeIds.push(...result.selectedIds);
                receipt.structure = [...(receipt.structure || []), `已解组（移除 ${removedGroupIds.length} 个分组框，成员节点保留）`];
            }
            return;
        }
        if (op.type === "add_node") {
            // 幂等：带确定性 id 且节点已存在时不重复建，把既有节点计入回执（Agent 重试同一调用不会建出副本）。
            if (op.id) {
                const existing = nodes.find((node) => node.id === op.id);
                if (existing) {
                    selectedNodeIds = [existing.id];
                    receipt.applied += 1;
                    receipt.createdNodes.push({ id: existing.id, type: existing.type, title: existing.title, x: existing.position.x, y: existing.position.y, width: existing.width, height: existing.height });
                    return;
                }
            }
            // 类型白名单：未注册的类型直接回执失败，不再静默降级成文本节点。
            if (op.nodeType && !isRegisteredNodeType(op.nodeType)) {
                fail(index, op.type, `未知节点类型：${op.nodeType}`);
                return;
            }
            const nodeType = op.nodeType || CanvasNodeType.Text;
            const spec = getNodeSpec(nodeType);
            // 文本节点未给显式宽高时按标题+正文自适应；给了显式宽高视为手动尺寸（textAutoSize=false）不被收敛改掉。
            const node: CanvasNodeData = fitTextNode({
                id: op.id || `${nodeType}-${Date.now()}-${index}`,
                type: nodeType,
                title: op.title || spec.title,
                position: op.position || { x: op.x ?? index * 36, y: op.y ?? index * 36 },
                width: op.width || spec.width,
                height: op.height || spec.height,
                metadata: { ...spec.metadata, ...postprocessStoryboardMetadata(undefined, op.metadata), ...(nodeType === CanvasNodeType.Text && (op.width || op.height) && op.metadata?.textAutoSize === undefined ? { textAutoSize: false } : {}) },
            });
            nodes = [...nodes, node];
            selectedNodeIds = [node.id];
            receipt.applied += 1;
            receipt.createdNodes.push({ id: node.id, type: node.type, title: node.title, x: node.position.x, y: node.position.y, width: node.width, height: node.height });
        }
        if (op.type === "update_node") {
            if (!op.id) {
                fail(index, op.type, "缺少节点 id");
                return;
            }
            if (!nodes.some((node) => node.id === op.id)) {
                fail(index, op.type, `节点不存在：${op.id}`);
                return;
            }
            if (lockedNode(op.id)) {
                fail(index, op.type, `节点已锁定，无法修改：${op.id}`);
                return;
            }
            nodes = nodes.map((node) => {
                if (node.id !== op.id) return node;
                const metadata = { ...node.metadata, ...postprocessStoryboardMetadata(node, op.patch?.metadata), ...postprocessStoryboardMetadata(node, op.metadata) };
                // Agent 显式改宽高 = 手动尺寸；只改文本/标题/字号则按新内容自适应（手动尺寸节点 fitTextNode 不接管）。
                const explicitSize = node.type === CanvasNodeType.Text && (op.patch?.width !== undefined || op.patch?.height !== undefined) && metadata.textAutoSize === node.metadata?.textAutoSize;
                return fitTextNode({ ...node, ...op.patch, metadata: explicitSize ? { ...metadata, textAutoSize: false } : metadata });
            });
            receipt.applied += 1;
            receipt.updatedNodeIds.push(op.id);
        }
        if (op.type === "delete_node") {
            const explicitIds = op.ids || (op.id ? [op.id] : []);
            const ids = new Set(explicitIds.length ? explicitIds : op.nodeType ? nodes.filter((node) => node.type === op.nodeType).map((node) => node.id) : []);
            explicitIds.forEach((id) => {
                if (!nodes.some((node) => node.id === id)) fail(index, op.type, `节点不存在：${id}`);
            });
            // 锁定节点不删：逐个记失败并从待删集合里剔除，其余节点照常删。
            ids.forEach((id) => {
                if (lockedNode(id)) {
                    fail(index, op.type, `节点已锁定，无法删除：${id}`);
                    ids.delete(id);
                }
            });
            const removed = nodes.filter((node) => ids.has(node.id)).map((node) => node.id);
            nodes = nodes.filter((node) => !ids.has(node.id));
            connections = connections.filter((conn) => !ids.has(conn.fromNodeId) && !ids.has(conn.toNodeId));
            selectedNodeIds = selectedNodeIds.filter((id) => !ids.has(id));
            receipt.deletedNodeIds.push(...removed);
            if (removed.length) receipt.applied += 1;
            else if (!explicitIds.length) receipt.applied += 1;
        }
        if (op.type === "delete_connections") {
            const explicitIds = op.ids || (op.id ? [op.id] : []);
            if (op.all) {
                receipt.deletedConnectionIds.push(...connections.map((conn) => conn.id));
                connections = [];
                receipt.applied += 1;
            } else {
                explicitIds.forEach((id) => {
                    if (!connections.some((conn) => conn.id === id)) fail(index, op.type, `连线不存在：${id}`);
                });
                const ids = new Set(explicitIds);
                const removed = connections.filter((conn) => ids.has(conn.id)).map((conn) => conn.id);
                connections = connections.filter((conn) => !ids.has(conn.id));
                receipt.deletedConnectionIds.push(...removed);
                if (removed.length) receipt.applied += 1;
            }
        }
        if (op.type === "connect_nodes") {
            if (!op.fromNodeId || !op.toNodeId) {
                fail(index, op.type, "缺少连线端点");
                return;
            }
            // 连线准入与手动建线共用同一份真源（validateConnection），不在这里另写校验——
            // 历史上这里自写的三项校验漏掉了目标分组、配置互连、kind 与成环，两条入口已经分叉过一次。
            const validation = validateConnection(op.fromNodeId, op.toNodeId, nodes, connections);
            if (!validation.ok) {
                fail(index, op.type, validation.message);
                return;
            }
            const connection = { id: op.id || nanoid(), fromNodeId: validation.fromNodeId, toNodeId: validation.toNodeId };
            connections = [...connections, connection];
            receipt.applied += 1;
            receipt.createdConnections.push(connection);
        }
        if (op.type === "set_viewport") {
            if (!op.viewport) {
                fail(index, op.type, "缺少视口参数");
                return;
            }
            viewport = op.viewport;
            receipt.applied += 1;
        }
        if (op.type === "select_nodes") {
            const missing = (op.ids || []).filter((id) => !nodes.some((node) => node.id === id));
            if (missing.length) fail(index, op.type, `节点不存在：${missing.join("、")}`);
            selectedNodeIds = (op.ids || []).filter((id) => nodes.some((node) => node.id === id));
            receipt.applied += 1;
        }
        if (op.type === "insert_between") {
            const from = nodes.find((node) => node.id === op.fromNodeId);
            const to = nodes.find((node) => node.id === op.toNodeId);
            if (!from || !to) {
                fail(index, op.type, `节点不存在：${[!from ? op.fromNodeId : "", !to ? op.toNodeId : ""].filter(Boolean).join("、")}`);
                return;
            }
            const connIndex = connections.findIndex((conn) => conn.fromNodeId === op.fromNodeId && conn.toNodeId === op.toNodeId);
            if (connIndex < 0) {
                fail(index, op.type, "两个节点之间没有直连的连线，无法插入");
                return;
            }
            const nodeType = op.nodeType && isRegisteredNodeType(op.nodeType) ? op.nodeType : CanvasNodeType.Text;
            const spec = getNodeSpec(nodeType);
            const width = op.width || spec.width;
            const height = op.height || spec.height;
            const gapStart = from.position.x + from.width;
            const node: CanvasNodeData = fitTextNode({
                id: op.id || `${nodeType}-${Date.now()}-${index}`,
                type: nodeType,
                title: op.title || spec.title,
                position: op.position || { x: op.x ?? gapStart + Math.max(0, (to.position.x - gapStart - width) / 2), y: op.y ?? (from.position.y + to.position.y) / 2 },
                width,
                height,
                metadata: { ...spec.metadata, ...postprocessStoryboardMetadata(undefined, op.metadata), ...(nodeType === CanvasNodeType.Text && (op.width || op.height) && op.metadata?.textAutoSize === undefined ? { textAutoSize: false } : {}) },
            });
            nodes = [...nodes, node];
            const removed = connections[connIndex];
            connections = connections.filter((_, i) => i !== connIndex);
            const first = { id: nanoid(), fromNodeId: from.id, toNodeId: node.id };
            const second = { id: nanoid(), fromNodeId: node.id, toNodeId: to.id };
            connections = [...connections, first, second];
            receipt.applied += 1;
            receipt.createdNodes.push({ id: node.id, type: node.type, title: node.title, x: node.position.x, y: node.position.y, width: node.width, height: node.height });
            receipt.createdConnections.push(first, second);
            receipt.deletedConnectionIds.push(removed.id);
        }
        if (op.type === "align_nodes") {
            const targets = nodes.filter((node) => (op.ids || []).includes(node.id));
            const missing = (op.ids || []).filter((id) => !nodes.some((node) => node.id === id));
            if (missing.length) fail(index, op.type, `节点不存在：${missing.join("、")}`);
            const lockedTargets = targets.filter((node) => node.metadata?.locked === true);
            if (lockedTargets.length) {
                fail(index, op.type, `节点已锁定，无法移动：${lockedTargets.map((node) => node.id).join("、")}`);
                return;
            }
            if (targets.length < 2) {
                if (!missing.length) fail(index, op.type, "对齐至少需要 2 个存在的节点");
                return;
            }
            const minX = Math.min(...targets.map((node) => node.position.x));
            const maxRight = Math.max(...targets.map((node) => node.position.x + node.width));
            const minY = Math.min(...targets.map((node) => node.position.y));
            const maxBottom = Math.max(...targets.map((node) => node.position.y + node.height));
            nodes = nodes.map((node) => {
                if (!(op.ids || []).includes(node.id)) return node;
                const position = { ...node.position };
                if (op.align === "left") position.x = minX;
                if (op.align === "right") position.x = maxRight - node.width;
                if (op.align === "top") position.y = minY;
                if (op.align === "bottom") position.y = maxBottom - node.height;
                if (op.align === "centerX") position.x = (minX + maxRight) / 2 - node.width / 2;
                if (op.align === "centerY") position.y = (minY + maxBottom) / 2 - node.height / 2;
                return { ...node, position };
            });
            receipt.applied += 1;
            receipt.updatedNodeIds.push(...targets.map((node) => node.id));
        }
        if (op.type === "distribute_nodes") {
            const targets = nodes.filter((node) => (op.ids || []).includes(node.id));
            const missing = (op.ids || []).filter((id) => !nodes.some((node) => node.id === id));
            if (missing.length) fail(index, op.type, `节点不存在：${missing.join("、")}`);
            const lockedTargets = targets.filter((node) => node.metadata?.locked === true);
            if (lockedTargets.length) {
                fail(index, op.type, `节点已锁定，无法移动：${lockedTargets.map((node) => node.id).join("、")}`);
                return;
            }
            if (targets.length < 3) {
                if (!missing.length) fail(index, op.type, "分布至少需要 3 个存在的节点");
                return;
            }
            const horizontal = op.direction !== "vertical";
            const sorted = [...targets].sort((a, b) => (horizontal ? a.position.x - b.position.x : a.position.y - b.position.y));
            const startOf = (node: CanvasNodeData) => (horizontal ? node.position.x : node.position.y);
            const sizeOf = (node: CanvasNodeData) => (horizontal ? node.width : node.height);
            const firstStart = startOf(sorted[0]);
            const lastEnd = startOf(sorted[sorted.length - 1]) + sizeOf(sorted[sorted.length - 1]);
            const totalSize = sorted.reduce((sum, node) => sum + sizeOf(node), 0);
            const gap = (lastEnd - firstStart - totalSize) / (sorted.length - 1);
            let cursor = firstStart;
            const placed = new Map<string, number>();
            for (const node of sorted) {
                placed.set(node.id, cursor);
                cursor += sizeOf(node) + gap;
            }
            nodes = nodes.map((node) => {
                const at = placed.get(node.id);
                if (at === undefined) return node;
                return { ...node, position: horizontal ? { ...node.position, x: at } : { ...node.position, y: at } };
            });
            receipt.applied += 1;
            receipt.updatedNodeIds.push(...sorted.map((node) => node.id));
        }
    });

    return { ...snapshot, nodes, connections, selectedNodeIds, viewport, sequence, receipt };
}

function opLabel(type: string) {
    return i18n.t(`canvas.agentOps.${type}`, { defaultValue: type });
}
