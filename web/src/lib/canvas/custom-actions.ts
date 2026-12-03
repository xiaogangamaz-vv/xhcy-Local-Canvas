/**
 * 自定义动作系统（G2）：用户把一组既有画布操作编排成命名动作，在工具栏/右键菜单一键触发。
 *
 * 落盘纪律与音色库/主体库同款：独立存储键 + version 信封 + 严格解析。信封级损坏
 * （版本不对/结构异常）整份拒绝并以 corrupt 标记只读，绝不覆盖原文；单个动作字段损坏
 * 只丢弃该动作（动作之间互相独立，不连坐）。上限为防病态数据的护栏（动作 100 个、
 * 每动作 100 步），正常使用够不到，数值在此与交付说明中披露。
 *
 * 执行不新造第二执行器：动作先经 resolveCustomActionOps 解析成 CanvasAgentOp[]（步骤间
 * 用 ref 引用前面 add_node 新建的节点，解析期预分配确定性 id），再整批走宿主的 applyOps
 * ——与 Agent、插件同一条 ops 执行面（含连线准入、锁定防线与逐条回执）。
 */

import { nanoid } from "nanoid";
import { useEffect } from "react";
import { create } from "zustand";

import i18n from "@/i18n";
import { localForageStorage } from "@/lib/localforage-storage";
import type { CanvasAgentOp } from "@/lib/canvas/canvas-agent-ops";
import type { CanvasNodeData, CanvasNodeTypeId } from "@/types/canvas";

export const CUSTOM_ACTIONS_STORAGE_KEY = "xhcy-canvas:custom_actions";
export const CUSTOM_ACTIONS_VERSION = 1;
export const MAX_CUSTOM_ACTIONS = 100;
export const MAX_ACTION_STEPS = 100;

/** 步骤端点：引用本动作前面步骤新建的节点 / 画布上现有节点 / 运行时当前选区的第一个节点。 */
export type ActionEndpoint = { kind: "ref"; ref: string } | { kind: "node"; nodeId: string } | { kind: "selection" };

export type CustomActionStep =
    | { type: "add_node"; ref?: string; nodeType: string; title?: string; prompt?: string; offsetX: number; offsetY: number }
    | { type: "connect_nodes"; from: ActionEndpoint; to: ActionEndpoint }
    | { type: "delete_node"; target: ActionEndpoint }
    | { type: "align_nodes"; targets: ActionEndpoint[]; align: "left" | "right" | "top" | "bottom" | "centerX" | "centerY" }
    | { type: "distribute_nodes"; targets: ActionEndpoint[]; direction: "horizontal" | "vertical" }
    | { type: "select_nodes"; targets: ActionEndpoint[] }
    | { type: "run_generation"; target: ActionEndpoint; mode?: "text" | "image" | "video" | "audio"; prompt?: string };

export type CustomAction = { id: string; name: string; steps: CustomActionStep[]; createdAt: string; updatedAt: string };

export const ACTION_ALIGN_VALUES = ["left", "right", "top", "bottom", "centerX", "centerY"] as const;
export const ACTION_MODE_VALUES = ["text", "image", "video", "audio"] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const cleanText = (value: unknown, max = 200): string | undefined => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
const cleanNumber = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

export function sanitizeActionEndpoint(raw: unknown): ActionEndpoint | null {
    if (!isRecord(raw)) return null;
    if (raw.kind === "selection") return { kind: "selection" };
    if (raw.kind === "ref") {
        const ref = cleanText(raw.ref, 64);
        return ref ? { kind: "ref", ref } : null;
    }
    if (raw.kind === "node") {
        const nodeId = cleanText(raw.nodeId, 256);
        return nodeId ? { kind: "node", nodeId } : null;
    }
    return null;
}

function sanitizeEndpoints(raw: unknown): ActionEndpoint[] | null {
    if (!Array.isArray(raw) || !raw.length) return null;
    const endpoints: ActionEndpoint[] = [];
    for (const item of raw) {
        const endpoint = sanitizeActionEndpoint(item);
        if (!endpoint) return null;
        endpoints.push(endpoint);
    }
    return endpoints;
}

export function sanitizeActionStep(raw: unknown): CustomActionStep | null {
    if (!isRecord(raw)) return null;
    switch (raw.type) {
        case "add_node": {
            const nodeType = cleanText(raw.nodeType, 256);
            if (!nodeType) return null;
            return { type: "add_node", ref: cleanText(raw.ref, 64), nodeType, title: cleanText(raw.title, 64), prompt: cleanText(raw.prompt, 4000), offsetX: cleanNumber(raw.offsetX), offsetY: cleanNumber(raw.offsetY) };
        }
        case "connect_nodes": {
            const from = sanitizeActionEndpoint(raw.from);
            const to = sanitizeActionEndpoint(raw.to);
            return from && to ? { type: "connect_nodes", from, to } : null;
        }
        case "delete_node": {
            const target = sanitizeActionEndpoint(raw.target);
            return target ? { type: "delete_node", target } : null;
        }
        case "align_nodes": {
            const targets = sanitizeEndpoints(raw.targets);
            const align = ACTION_ALIGN_VALUES.find((value) => value === raw.align);
            return targets && align ? { type: "align_nodes", targets, align } : null;
        }
        case "distribute_nodes": {
            const targets = sanitizeEndpoints(raw.targets);
            const direction = raw.direction === "vertical" ? "vertical" : raw.direction === "horizontal" ? "horizontal" : null;
            return targets && direction ? { type: "distribute_nodes", targets, direction } : null;
        }
        case "select_nodes": {
            const targets = sanitizeEndpoints(raw.targets);
            return targets ? { type: "select_nodes", targets } : null;
        }
        case "run_generation": {
            const target = sanitizeActionEndpoint(raw.target);
            if (!target) return null;
            const mode = ACTION_MODE_VALUES.find((value) => value === raw.mode);
            return { type: "run_generation", target, mode, prompt: cleanText(raw.prompt, 4000) };
        }
        default:
            return null;
    }
}

export function sanitizeCustomAction(raw: unknown): CustomAction | null {
    if (!isRecord(raw)) return null;
    const id = cleanText(raw.id, 256);
    const name = cleanText(raw.name, 64);
    if (!id || !name || !Array.isArray(raw.steps) || !raw.steps.length || raw.steps.length > MAX_ACTION_STEPS) return null;
    const steps: CustomActionStep[] = [];
    for (const item of raw.steps) {
        const step = sanitizeActionStep(item);
        if (!step) return null;
        steps.push(step);
    }
    const now = new Date().toISOString();
    return { id, name, steps, createdAt: typeof raw.createdAt === "string" ? raw.createdAt : now, updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : now };
}

/** 解析落盘信封：信封级问题返回 null（损坏）；单个坏动作丢弃，其余保留。 */
export function parseCustomActions(raw: unknown): CustomAction[] | null {
    let value: unknown = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (!isRecord(value) || value.version !== CUSTOM_ACTIONS_VERSION || !Array.isArray(value.actions)) return null;
    return value.actions.map(sanitizeCustomAction).filter((action): action is CustomAction => Boolean(action)).slice(0, MAX_CUSTOM_ACTIONS);
}

export function serializeCustomActions(actions: CustomAction[]): string {
    return JSON.stringify({ version: CUSTOM_ACTIONS_VERSION, actions });
}

export type CustomActionResolveContext = { nodes: CanvasNodeData[]; selectedNodeIds: string[] };

function bboxCenter(nodes: CanvasNodeData[]): { x: number; y: number } {
    if (!nodes.length) return { x: 0, y: 0 };
    const minX = Math.min(...nodes.map((node) => node.position.x));
    const minY = Math.min(...nodes.map((node) => node.position.y));
    const maxX = Math.max(...nodes.map((node) => node.position.x + node.width));
    const maxY = Math.max(...nodes.map((node) => node.position.y + node.height));
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

/**
 * 把动作解析成一批 ops。锚点 = 当前选区包围盒中心（无选区时用全部节点包围盒中心，
 * 空画布为原点），add_node 的落点 = 锚点 + 步骤偏移。任一步骤解析失败整批不执行，
 * 错误逐条返回（带步号），不部分执行。
 */
export function resolveCustomActionOps(action: CustomAction, ctx: CustomActionResolveContext): { ops: CanvasAgentOp[] } | { errors: string[] } {
    const t = (key: string, options?: Record<string, unknown>) => i18n.t(`canvas.customActions.errors.${key}`, options) as string;
    const errors: string[] = [];
    const ops: CanvasAgentOp[] = [];
    const refIds = new Map<string, string>();
    const nodeById = new Map(ctx.nodes.map((node) => [node.id, node]));
    const selected = ctx.selectedNodeIds.filter((id) => nodeById.has(id));
    const anchor = bboxCenter(selected.length ? ctx.nodes.filter((node) => selected.includes(node.id)) : ctx.nodes);

    const resolveEndpoint = (endpoint: ActionEndpoint, stepIndex: number): string | null => {
        if (endpoint.kind === "ref") {
            const id = refIds.get(endpoint.ref);
            if (!id) errors.push(t("unknownRef", { step: stepIndex + 1, ref: endpoint.ref }));
            return id || null;
        }
        if (endpoint.kind === "node") {
            if (!nodeById.has(endpoint.nodeId)) errors.push(t("nodeMissing", { step: stepIndex + 1 }));
            return nodeById.has(endpoint.nodeId) ? endpoint.nodeId : null;
        }
        if (!selected.length) {
            errors.push(t("noSelection", { step: stepIndex + 1 }));
            return null;
        }
        return selected[0];
    };
    const resolveTargets = (endpoints: ActionEndpoint[], stepIndex: number): string[] => {
        const ids = endpoints.map((endpoint) => resolveEndpoint(endpoint, stepIndex)).filter((id): id is string => Boolean(id));
        return Array.from(new Set(ids));
    };

    action.steps.forEach((step, index) => {
        switch (step.type) {
            case "add_node": {
                const id = nanoid();
                if (step.ref) {
                    if (refIds.has(step.ref)) errors.push(t("duplicateRef", { step: index + 1, ref: step.ref }));
                    refIds.set(step.ref, id);
                }
                ops.push({ type: "add_node", id, nodeType: step.nodeType as CanvasNodeTypeId, title: step.title, position: { x: Math.round(anchor.x + step.offsetX), y: Math.round(anchor.y + step.offsetY) }, metadata: step.prompt ? { prompt: step.prompt } : undefined });
                break;
            }
            case "connect_nodes": {
                const fromNodeId = resolveEndpoint(step.from, index);
                const toNodeId = resolveEndpoint(step.to, index);
                if (fromNodeId && toNodeId) ops.push({ type: "connect_nodes", fromNodeId, toNodeId });
                break;
            }
            case "delete_node": {
                const id = resolveEndpoint(step.target, index);
                if (id) ops.push({ type: "delete_node", id });
                break;
            }
            case "align_nodes": {
                const ids = resolveTargets(step.targets, index);
                if (ids.length >= 2) ops.push({ type: "align_nodes", ids, align: step.align });
                else if (!errors.length) errors.push(t("tooFewTargets", { step: index + 1 }));
                break;
            }
            case "distribute_nodes": {
                const ids = resolveTargets(step.targets, index);
                if (ids.length >= 2) ops.push({ type: "distribute_nodes", ids, direction: step.direction });
                else if (!errors.length) errors.push(t("tooFewTargets", { step: index + 1 }));
                break;
            }
            case "select_nodes": {
                const ids = resolveTargets(step.targets, index);
                if (ids.length) ops.push({ type: "select_nodes", ids });
                break;
            }
            case "run_generation": {
                const nodeId = resolveEndpoint(step.target, index);
                if (nodeId) ops.push({ type: "run_generation", nodeId, mode: step.mode, prompt: step.prompt });
                break;
            }
        }
    });

    return errors.length ? { errors } : { ops };
}

export type CustomActionRunResult = { applied: number; failures: string[] } | { errors: string[] };

/** 经宿主执行面运行一个动作：解析失败整批不执行；执行后归纳 ops 回执（成功数 + 失败原因）。 */
export function executeCustomAction(host: { getNodes: () => CanvasNodeData[]; getSelectedNodeIds: () => string[]; applyOps: (ops: CanvasAgentOp[]) => unknown }, action: CustomAction): CustomActionRunResult {
    const resolved = resolveCustomActionOps(action, { nodes: host.getNodes(), selectedNodeIds: host.getSelectedNodeIds() });
    if ("errors" in resolved) return resolved;
    const result = host.applyOps(resolved.ops) as { receipt?: { applied: number; failed: Array<{ error: string }> } } | undefined;
    const receipt = result?.receipt;
    return { applied: receipt?.applied ?? resolved.ops.length, failures: (receipt?.failed || []).map((failure) => failure.error) };
}

type CustomActionStore = {
    actions: CustomAction[];
    /** 存储里有内容但信封解析不过：只读，禁止落盘覆盖原文。 */
    corrupt: boolean;
    loaded: boolean;
    load: () => Promise<void>;
    upsert: (action: CustomAction) => void;
    remove: (id: string) => void;
};

async function persistActions(actions: CustomAction[]) {
    await localForageStorage.setItem(CUSTOM_ACTIONS_STORAGE_KEY, serializeCustomActions(actions));
}

export const useCustomActionStore = create<CustomActionStore>()((set, get) => ({
    actions: [],
    corrupt: false,
    loaded: false,
    load: async () => {
        if (get().loaded) return;
        set({ loaded: true });
        const raw = await localForageStorage.getItem(CUSTOM_ACTIONS_STORAGE_KEY);
        if (!raw) return;
        const actions = parseCustomActions(raw);
        if (actions) set({ actions });
        else set({ corrupt: true });
    },
    upsert: (action) => {
        const state = get();
        if (state.corrupt) return;
        const exists = state.actions.some((item) => item.id === action.id);
        if (!exists && state.actions.length >= MAX_CUSTOM_ACTIONS) return;
        const next = exists ? state.actions.map((item) => (item.id === action.id ? action : item)) : [action, ...state.actions];
        set({ actions: next });
        void persistActions(next);
    },
    remove: (id) => {
        const state = get();
        if (state.corrupt || !state.actions.some((item) => item.id === id)) return;
        const next = state.actions.filter((item) => item.id !== id);
        set({ actions: next });
        void persistActions(next);
    },
}));

/** 组件侧入口：挂载时确保已加载，返回动作清单与损坏标记。 */
export function useCustomActions(): { actions: CustomAction[]; corrupt: boolean } {
    const actions = useCustomActionStore((state) => state.actions);
    const corrupt = useCustomActionStore((state) => state.corrupt);
    useEffect(() => {
        void useCustomActionStore.getState().load();
    }, []);
    return { actions, corrupt };
}
