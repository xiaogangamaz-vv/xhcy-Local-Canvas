import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { useAgentStore } from "@/stores/use-agent-store";
import type { GenerationTaskOrigin } from "@/stores/use-generation-task-store";
import { layoutAgentCreatedNodes } from "@/lib/canvas/agent-layout";
import { applyCanvasAgentOps, type CanvasAgentOp, type CanvasAgentSnapshot } from "@/lib/canvas/canvas-agent-ops";
import type { SequenceEdits } from "@/lib/canvas/sequence-model";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ContextMenuState, type ViewportTransform } from "@/types/canvas";

type GenerateNodeRef = MutableRefObject<((nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, origin?: GenerationTaskOrigin) => Promise<void>) | null>;

type AgentBridgeParams = {
    projectId: string;
    title: string | undefined;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    selectedNodeIds: Set<string>;
    viewport: ViewportTransform;
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    selectedNodeIdsRef: MutableRefObject<Set<string>>;
    viewportRef: MutableRefObject<ViewportTransform>;
    generateNodeRef: GenerateNodeRef;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setViewport: Dispatch<SetStateAction<ViewportTransform>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    /** 时间线编辑（edit_timeline）：当前值 + ref + 回写，走项目既有历史/持久化。 */
    sequence: SequenceEdits | undefined;
    sequenceRef: MutableRefObject<SequenceEdits | undefined>;
    setSequence: Dispatch<SetStateAction<SequenceEdits | undefined>>;
};

function currentFocusNodeIds() {
    return Array.from(new Set(useAgentStore.getState().canvasReferences.map((ref) => ref.nodeId).filter(Boolean)));
}

/**
 * 本批自动布局（只动本批新建节点）：新建 ≥3 个时对新建子图跑 dagre 布局后改写 position。
 * 例外：本批每个建节点 op 都带了两两不同的显式坐标时视为刻意摆放，跳过布局；
 * 幂等命中的既有节点不算新建，position 一律不写。
 */
function applyAutoLayout(before: CanvasAgentSnapshot, next: CanvasAgentSnapshot, stateOps: CanvasAgentOp[]): CanvasAgentSnapshot {
    const receipt = next.receipt;
    if (!receipt) return next;
    const beforeIds = new Set(before.nodes.map((node) => node.id));
    const fresh = receipt.createdNodes.filter((node) => !beforeIds.has(node.id) && node.type !== CanvasNodeType.Group);
    if (fresh.length < 3) return next;
    const creatingOps = stateOps.filter((op) => op.type === "add_node" || op.type === "insert_between");
    const explicitPositions = creatingOps.map((op) => (op.position ? `${op.position.x},${op.position.y}` : op.x !== undefined && op.y !== undefined ? `${op.x},${op.y}` : null));
    if (creatingOps.length === receipt.createdNodes.length && explicitPositions.every((position) => position !== null) && new Set(explicitPositions).size === explicitPositions.length) return next;
    const freshIds = new Set(fresh.map((node) => node.id));
    const layoutNodes = next.nodes.filter((node) => freshIds.has(node.id)).map((node) => ({ id: node.id, width: node.width, height: node.height, x: node.position.x, y: node.position.y }));
    const layoutEdges = next.connections.filter((conn) => freshIds.has(conn.fromNodeId) && freshIds.has(conn.toNodeId));
    const positions = layoutAgentCreatedNodes(layoutNodes, layoutEdges);
    if (!positions.size) return next;
    return {
        ...next,
        nodes: next.nodes.map((node) => {
            const position = positions.get(node.id);
            return position ? { ...node, position } : node;
        }),
        receipt: {
            ...receipt,
            createdNodes: receipt.createdNodes.map((node) => {
                const position = positions.get(node.id);
                return position ? { ...node, x: position.x, y: position.y } : node;
            }),
        },
    };
}

/**
 * Bridge between the canvas and local Agent: publish the current snapshot and apply/undo capabilities
 * to the Agent store for the local Codex panel. All members except applyAgentOps are internal.
 */
export function useAgentBridge(params: AgentBridgeParams) {
    const { projectId, title, nodes, connections, selectedNodeIds, viewport, nodesRef, connectionsRef, selectedNodeIdsRef, viewportRef, generateNodeRef, setNodes, setConnections, setSelectedNodeIds, setSelectedConnectionId, setViewport, setContextMenu, sequence, sequenceRef, setSequence } =
        params;
    const setAgentCanvasContext = useAgentStore((state) => state.setCanvasContext);
    const canvasReferences = useAgentStore((state) => state.canvasReferences);
    const [agentUndoSnapshot, setAgentUndoSnapshot] = useState<CanvasAgentSnapshot | null>(null);
    // 回合级撤销：beginAgentTurn 后，本回合首次真正落地的 apply 才存撤销快照，同回合后续 apply 不覆盖。
    const turnBegunRef = useRef(false);
    const turnSnapshotTakenRef = useRef(false);
    // 本轮关联标识：beginAgentTurn 时铸造，本回合内经桥接发起的生成据此打 agentTurnId。
    // 这是 web 侧的回合 id，与 Agent 侧审计的 txnId 是两套值（按回合一一对应、靠时序关联）。
    const agentTurnIdRef = useRef<string | null>(null);
    const projectTitle = title || i18n.t("canvas.project.untitled");

    const focusNodeIds = useMemo(() => Array.from(new Set(canvasReferences.map((ref) => ref.nodeId).filter(Boolean))), [canvasReferences]);
    const agentSnapshot = useMemo<CanvasAgentSnapshot>(() => ({ projectId, title: projectTitle, nodes, connections, selectedNodeIds: Array.from(selectedNodeIds), viewport, focusNodeIds, sequence }), [connections, focusNodeIds, projectTitle, nodes, projectId, selectedNodeIds, sequence, viewport]);

    const beginAgentTurn = useCallback(() => {
        turnBegunRef.current = true;
        turnSnapshotTakenRef.current = false;
        agentTurnIdRef.current = nanoid();
    }, []);

    const applyAgentOps = useCallback(
        (ops?: CanvasAgentOp[], options?: { transactional?: boolean; agentTurnId?: string }) => {
            const safeOps = Array.isArray(ops) ? ops.filter((op) => op?.type) : [];
            const before: CanvasAgentSnapshot = { projectId, title: projectTitle, nodes: nodesRef.current, connections: connectionsRef.current, selectedNodeIds: Array.from(selectedNodeIdsRef.current), viewport: viewportRef.current, focusNodeIds: currentFocusNodeIds(), sequence: sequenceRef.current };
            const generationOps = safeOps.filter((op): op is Extract<CanvasAgentOp, { type: "run_generation" }> => op.type === "run_generation" && Boolean(op.nodeId));
            const stateOps = safeOps.filter((op) => op.type !== "run_generation");
            // 事务化（仅 canvas_apply_ops 经面板显式开启）：先干跑，全过才真跑；真跑仍失败则整体回滚（不提交）。
            // run_generation 不进事务：它沿用下面的拆分异步路径，生成一旦提交上游可能已扣费、不可回滚。
            if (options?.transactional && stateOps.length) {
                const trial = applyCanvasAgentOps(before, stateOps);
                if (trial.receipt?.failed.length) return { ...trial, projectId, title: projectTitle };
            }
            let next: CanvasAgentSnapshot = applyCanvasAgentOps(before, stateOps);
            if (options?.transactional && next.receipt?.failed.length) return { ...before, receipt: next.receipt, projectId, title: projectTitle };
            next = applyAutoLayout(before, next, stateOps);
            nodesRef.current = next.nodes;
            connectionsRef.current = next.connections;
            selectedNodeIdsRef.current = new Set(next.selectedNodeIds);
            viewportRef.current = next.viewport;
            sequenceRef.current = next.sequence;
            if (!turnBegunRef.current || !turnSnapshotTakenRef.current) {
                setAgentUndoSnapshot(before);
                if (turnBegunRef.current) turnSnapshotTakenRef.current = true;
            }
            setNodes(next.nodes);
            setConnections(next.connections);
            setSelectedNodeIds(new Set(next.selectedNodeIds));
            setSelectedConnectionId(null);
            setViewport(next.viewport);
            setSequence(next.sequence);
            setContextMenu(null);
            if (generationOps.length) {
                // 桥接发起的生成一律是 Agent 来源：带上本轮标识，派发侧据此给任务记录打标。
                const effectiveAgentTurnId = options?.agentTurnId ?? agentTurnIdRef.current;
                const generationOrigin: GenerationTaskOrigin = { source: "agent", ...(effectiveAgentTurnId ? { agentTurnId: effectiveAgentTurnId } : {}) };
                queueMicrotask(() =>
                    generationOps.forEach((op) => {
                        const target = nodesRef.current.find((node) => node.id === op.nodeId);
                        const prompt = op.prompt?.trim() ? op.prompt : (target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
                        void generateNodeRef.current?.(op.nodeId, op.mode || target?.metadata?.generationMode || "image", prompt, generationOrigin);
                    }),
                );
            }
            return { ...next, projectId, title: projectTitle };
        },
        [projectTitle, projectId],
    );
    const undoAgentOps = useCallback(() => {
        if (!agentUndoSnapshot) return null;
        nodesRef.current = agentUndoSnapshot.nodes;
        connectionsRef.current = agentUndoSnapshot.connections;
        selectedNodeIdsRef.current = new Set(agentUndoSnapshot.selectedNodeIds);
        viewportRef.current = agentUndoSnapshot.viewport;
        sequenceRef.current = agentUndoSnapshot.sequence;
        setNodes(agentUndoSnapshot.nodes);
        setConnections(agentUndoSnapshot.connections);
        setSelectedNodeIds(new Set(agentUndoSnapshot.selectedNodeIds));
        setSelectedConnectionId(null);
        setViewport(agentUndoSnapshot.viewport);
        setSequence(agentUndoSnapshot.sequence);
        setContextMenu(null);
        setAgentUndoSnapshot(null);
        return { ...agentUndoSnapshot, projectId, title: projectTitle };
    }, [agentUndoSnapshot, projectTitle, projectId]);

    // 干跑校验：在当前快照上试算 ops 并返回逐条回执，不改动真实画布（applyCanvasAgentOps 是纯函数，试算结果直接丢弃）。
    const validateAgentOps = useCallback(
        (ops?: CanvasAgentOp[]) => {
            const current = { projectId, title: projectTitle, nodes: nodesRef.current, connections: connectionsRef.current, selectedNodeIds: Array.from(selectedNodeIdsRef.current), viewport: viewportRef.current, focusNodeIds: currentFocusNodeIds(), sequence: sequenceRef.current };
            const safeOps = (Array.isArray(ops) ? ops : []).filter((op) => op?.type !== "run_generation");
            return applyCanvasAgentOps(current, safeOps);
        },
        [projectId, projectTitle],
    );

    // 只在卸载时置 null：依赖变化（含平移每帧的 viewport 快照）直接覆盖新 context，
    // 不做 cleanup 置 null → 再 set 的双写（zustand 每帧两次更新、面板消息每帧渲染两次）。
    useEffect(() => {
        setAgentCanvasContext({ snapshot: agentSnapshot, applyOps: applyAgentOps, validateOps: validateAgentOps, beginAgentTurn, undoOps: undoAgentOps, canUndo: Boolean(agentUndoSnapshot) });
    }, [agentSnapshot, applyAgentOps, validateAgentOps, beginAgentTurn, agentUndoSnapshot, setAgentCanvasContext, undoAgentOps]);
    useEffect(
        () => () => setAgentCanvasContext(null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
    );

    return { applyAgentOps };
}
