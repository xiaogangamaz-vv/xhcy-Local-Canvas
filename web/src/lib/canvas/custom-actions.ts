/**
 * 自定义动作系统（G2 + 第五批泳道 C 深化）：用户把一组既有画布操作编排成命名动作，
 * 在工具栏/右键菜单/添加菜单一键触发。
 *
 * 落盘纪律与音色库/主体库同款：独立存储键 + version 信封 + 严格解析。信封级损坏
 * （版本不对/结构异常）整份拒绝并以 corrupt 标记只读，绝不覆盖原文；单个动作字段损坏
 * 只丢弃该动作（动作之间互相独立，不连坐）。上限为防病态数据的护栏（动作 100 个、
 * 每动作 100 步、参数 20 个、选区槽位 8 个、运行记录 50 条），正常使用够不到，
 * 数值在此与交付说明中披露。
 *
 * 信封 version 2（泳道 C）：动作新增参数槽位 params 与选区输入槽位 slots；读 v1
 * 自动升级（params/slots 补空数组），写一律 v2；v1/v2 以外版本仍整份拒绝（corrupt）。
 * 运行记录独立存储键 + version 1 信封，同 corrupt 只读纪律。
 *
 * 执行不新造第二执行器：动作先经 resolveCustomActionOps 解析成 CanvasAgentOp[]（步骤间
 * 用 ref 引用前面 add_node 新建的节点、slot 引用选区槽位节点，解析期预分配确定性 id），
 * 再整批走宿主的 applyOps——与 Agent、插件同一条 ops 执行面（含连线准入、锁定防线
 * 与逐条回执）。参数 {{key}} 占位在 title/prompt 文本字段替换；参数校验与槽位校验
 * 任一不过整批不执行，错误逐项返回，不静默。
 *
 * 蒙版输入（泳道 B 喂入）：add_node 步骤声明 maskFrom 时，笔触复制到新建节点
 * metadata.maskStrokes 并置 generationType="edit"（重开蒙版弹窗可续画），同时
 * resolve 产出 maskFeeds 计划——运行层（executeCustomActionWithMaskFeed）在派发前
 * 把笔触栅格化为蓝色半透明标注图节点、连入目标编辑链作第二张参考图并在提示词
 * 指明标注区域（与蒙版弹窗同一约定；平台无原生 mask 参数通道，不冒充）。
 * 不支持的情形（来源无笔触/非图片、目标非图片编辑链、模式非 image、模型已核
 * 参考上限 <2）逐项拦截报错，禁止静默丢弃笔触。栅格化失败只拦截该步的
 * run_generation 并带原文，其余步骤照常执行（逐项失败不连坐）。
 *
 * 给 Agent 泳道的可复用运行 API：runCustomActionById / executeCustomAction（带
 * paramValues 与 selectedNodeIds 覆盖）+ validateActionParams / validateSelectionSlots
 * + needsRunDialog，返回结构化结果与运行记录，不依赖任何 UI。
 */

import { nanoid } from "nanoid";
import { useEffect } from "react";
import { create } from "zustand";

import i18n from "@/i18n";
import { localForageStorage } from "@/lib/localforage-storage";
import type { CanvasAgentOp } from "@/lib/canvas/canvas-agent-ops";
import { planMaskFeed, rasterizeMaskOverlayDataUrl } from "@/lib/canvas/mask-strokes";
import { CanvasNodeType, type CanvasMaskStroke, type CanvasNodeData, type CanvasNodeTypeId } from "@/types/canvas";

export const CUSTOM_ACTIONS_STORAGE_KEY = "xhcy-canvas:custom_actions";
export const CUSTOM_ACTION_RUNS_STORAGE_KEY = "xhcy-canvas:custom_action_runs";
/** 当前写入版本；读取兼容 v1（自动升级）与 v2。 */
export const CUSTOM_ACTIONS_VERSION = 2;
export const CUSTOM_ACTION_RUNS_VERSION = 1;
export const MAX_CUSTOM_ACTIONS = 100;
export const MAX_ACTION_STEPS = 100;
export const MAX_ACTION_PARAMS = 20;
export const MAX_ACTION_SLOTS = 8;
export const MAX_SLOT_NODES = 50;
export const MAX_ACTION_RUNS = 50;

const t = (key: string, options?: Record<string, unknown>) => i18n.t(`canvas.customActions.${key}`, options) as string;

/** 步骤端点：本动作前面步骤新建的节点 / 画布现有节点 / 当前选区第一个 / 选区槽位第 index 个。 */
export type ActionEndpoint = { kind: "ref"; ref: string } | { kind: "node"; nodeId: string } | { kind: "selection" } | { kind: "slot"; slotKey: string; index?: number };

export type CustomActionStep =
    | { type: "add_node"; ref?: string; nodeType: string; title?: string; prompt?: string; offsetX: number; offsetY: number; /** 从该端点图片节点复制蒙版笔触到新建节点（见文件头降级说明）。 */ maskFrom?: ActionEndpoint }
    | { type: "connect_nodes"; from: ActionEndpoint; to: ActionEndpoint }
    | { type: "delete_node"; target: ActionEndpoint }
    | { type: "align_nodes"; targets: ActionEndpoint[]; align: "left" | "right" | "top" | "bottom" | "centerX" | "centerY" }
    | { type: "distribute_nodes"; targets: ActionEndpoint[]; direction: "horizontal" | "vertical" }
    | { type: "select_nodes"; targets: ActionEndpoint[] }
    | { type: "run_generation"; target: ActionEndpoint; mode?: "text" | "image" | "video" | "audio"; prompt?: string };

export type ActionParamType = "text" | "number" | "select" | "boolean";
export type ActionParamValue = string | number | boolean;

export type CustomActionParam = {
    key: string;
    label: string;
    type: ActionParamType;
    required?: boolean;
    defaultValue?: ActionParamValue;
    /** type=select 时必填非空。 */
    options?: string[];
    /** type=number 时的数值范围（闭区间），min<=max。 */
    min?: number;
    max?: number;
};

export type ActionSlotAccept = "image" | "text" | "video" | "audio" | "any";

export type CustomActionSlot = {
    key: string;
    name: string;
    accept: ActionSlotAccept;
    /** 数量上限（1..MAX_SLOT_NODES）。 */
    maxCount: number;
    /** 数量下限，缺省 1；0 表示可空槽。 */
    minCount?: number;
};

export type CustomAction = {
    id: string;
    name: string;
    steps: CustomActionStep[];
    params: CustomActionParam[];
    slots: CustomActionSlot[];
    createdAt: string;
    updatedAt: string;
};

export const ACTION_ALIGN_VALUES = ["left", "right", "top", "bottom", "centerX", "centerY"] as const;
export const ACTION_MODE_VALUES = ["text", "image", "video", "audio"] as const;
export const ACTION_PARAM_TYPES = ["text", "number", "select", "boolean"] as const;
export const ACTION_SLOT_ACCEPTS = ["image", "text", "video", "audio", "any"] as const;

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const cleanText = (value: unknown, max = 200): string | undefined => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
const cleanNumber = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const finiteOrUndefined = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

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
    if (raw.kind === "slot") {
        const slotKey = cleanText(raw.slotKey, 64);
        if (!slotKey || !KEY_PATTERN.test(slotKey)) return null;
        const index = raw.index === undefined ? undefined : finiteOrUndefined(raw.index);
        if (raw.index !== undefined && (index === undefined || !Number.isInteger(index) || index < 0 || index >= MAX_SLOT_NODES)) return null;
        return { kind: "slot", slotKey, index };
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
            const maskFrom = raw.maskFrom === undefined ? undefined : sanitizeActionEndpoint(raw.maskFrom);
            if (raw.maskFrom !== undefined && !maskFrom) return null;
            return { type: "add_node", ref: cleanText(raw.ref, 64), nodeType, title: cleanText(raw.title, 200), prompt: cleanText(raw.prompt, 4000), offsetX: cleanNumber(raw.offsetX), offsetY: cleanNumber(raw.offsetY), maskFrom: maskFrom || undefined };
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

export function sanitizeActionParam(raw: unknown): CustomActionParam | null {
    if (!isRecord(raw)) return null;
    const key = cleanText(raw.key, 64);
    const label = cleanText(raw.label, 64);
    const type = ACTION_PARAM_TYPES.find((value) => value === raw.type);
    if (!key || !KEY_PATTERN.test(key) || !label || !type) return null;
    const param: CustomActionParam = { key, label, type, required: raw.required === true || undefined };
    if (type === "select") {
        if (!Array.isArray(raw.options)) return null;
        const options = Array.from(new Set(raw.options.map((item) => cleanText(item, 200)).filter((item): item is string => Boolean(item)))).slice(0, 50);
        if (!options.length) return null;
        param.options = options;
    }
    if (type === "number") {
        param.min = finiteOrUndefined(raw.min);
        param.max = finiteOrUndefined(raw.max);
        if (param.min !== undefined && param.max !== undefined && param.min > param.max) return null;
    }
    if (raw.defaultValue !== undefined) {
        const value = raw.defaultValue;
        if (type === "text" && typeof value === "string") param.defaultValue = value.slice(0, 4000);
        else if (type === "number" && typeof value === "number" && Number.isFinite(value)) param.defaultValue = value;
        else if (type === "boolean" && typeof value === "boolean") param.defaultValue = value;
        else if (type === "select" && typeof value === "string" && param.options?.includes(value)) param.defaultValue = value;
        else return null;
        if (type === "number" && typeof param.defaultValue === "number") {
            if (param.min !== undefined && param.defaultValue < param.min) return null;
            if (param.max !== undefined && param.defaultValue > param.max) return null;
        }
    }
    return param;
}

export function sanitizeActionSlot(raw: unknown): CustomActionSlot | null {
    if (!isRecord(raw)) return null;
    const key = cleanText(raw.key, 64);
    const name = cleanText(raw.name, 64);
    const accept = ACTION_SLOT_ACCEPTS.find((value) => value === raw.accept);
    const maxCount = finiteOrUndefined(raw.maxCount);
    if (!key || !KEY_PATTERN.test(key) || !name || !accept || maxCount === undefined || !Number.isInteger(maxCount) || maxCount < 1 || maxCount > MAX_SLOT_NODES) return null;
    const minCount = raw.minCount === undefined ? undefined : finiteOrUndefined(raw.minCount);
    if (raw.minCount !== undefined && (minCount === undefined || !Number.isInteger(minCount) || minCount < 0 || minCount > maxCount)) return null;
    return { key, name, accept, maxCount, minCount };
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
    // v1 动作没有 params/slots：缺省按空数组升级；字段存在但畸形则整动作丢弃（不静默吞定义）。
    const params: CustomActionParam[] = [];
    if (raw.params !== undefined) {
        if (!Array.isArray(raw.params) || raw.params.length > MAX_ACTION_PARAMS) return null;
        for (const item of raw.params) {
            const param = sanitizeActionParam(item);
            if (!param || params.some((existing) => existing.key === param.key)) return null;
            params.push(param);
        }
    }
    const slots: CustomActionSlot[] = [];
    if (raw.slots !== undefined) {
        if (!Array.isArray(raw.slots) || raw.slots.length > MAX_ACTION_SLOTS) return null;
        for (const item of raw.slots) {
            const slot = sanitizeActionSlot(item);
            if (!slot || slots.some((existing) => existing.key === slot.key)) return null;
            slots.push(slot);
        }
    }
    const now = new Date().toISOString();
    return { id, name, steps, params, slots, createdAt: typeof raw.createdAt === "string" ? raw.createdAt : now, updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : now };
}

/**
 * 编辑草稿的逐项校验（保存前显形具体问题，而不是只报「不完整」）。
 * 与 sanitizeCustomAction 同口径：这里报原因，sanitize 做最终清洗。
 */
export function validateCustomActionDraft(draft: CustomAction): string[] {
    const errors: string[] = [];
    if (!draft.name.trim()) errors.push(t("errors.draftName", { defaultValue: "动作名不能为空" }));
    if (!draft.steps.length) errors.push(t("errors.draftSteps", { defaultValue: "至少需要一个步骤" }));
    const paramKeys = new Set<string>();
    draft.params.forEach((param, index) => {
        if (!KEY_PATTERN.test(param.key)) errors.push(t("errors.draftParamKey", { index: index + 1, defaultValue: `第 ${index + 1} 个参数的 key 须为字母/下划线开头的标识符` }));
        else if (paramKeys.has(param.key)) errors.push(t("errors.draftParamDuplicate", { key: param.key, defaultValue: `参数 key「${param.key}」重复` }));
        paramKeys.add(param.key);
        if (!param.label.trim()) errors.push(t("errors.draftParamLabel", { index: index + 1, defaultValue: `第 ${index + 1} 个参数缺少标签` }));
        if (param.type === "select" && !(param.options || []).some((option) => option.trim())) errors.push(t("errors.draftParamOptions", { key: param.key, defaultValue: `下拉参数「${param.key}」至少需要一个选项` }));
        if (param.type === "number" && param.min !== undefined && param.max !== undefined && param.min > param.max) errors.push(t("errors.draftParamRange", { key: param.key, defaultValue: `数值参数「${param.key}」的最小值大于最大值` }));
    });
    const slotKeys = new Set<string>();
    draft.slots.forEach((slot, index) => {
        if (!KEY_PATTERN.test(slot.key)) errors.push(t("errors.draftSlotKey", { index: index + 1, defaultValue: `第 ${index + 1} 个槽位的 key 须为字母/下划线开头的标识符` }));
        else if (slotKeys.has(slot.key)) errors.push(t("errors.draftSlotDuplicate", { key: slot.key, defaultValue: `槽位 key「${slot.key}」重复` }));
        slotKeys.add(slot.key);
        if (!slot.name.trim()) errors.push(t("errors.draftSlotName", { index: index + 1, defaultValue: `第 ${index + 1} 个槽位缺少名称` }));
        if (!Number.isInteger(slot.maxCount) || slot.maxCount < 1 || slot.maxCount > MAX_SLOT_NODES) errors.push(t("errors.draftSlotMax", { key: slot.key, max: MAX_SLOT_NODES, defaultValue: `槽位「${slot.key}」数量上限须为 1–${MAX_SLOT_NODES}` }));
        if (slot.minCount !== undefined && (slot.minCount < 0 || slot.minCount > slot.maxCount)) errors.push(t("errors.draftSlotMin", { key: slot.key, defaultValue: `槽位「${slot.key}」数量下限不能大于上限` }));
    });
    // 步骤引用的 slot 必须已声明、占位符必须对应已声明参数：编辑期就显形，不等运行。
    const checkEndpoint = (endpoint: ActionEndpoint, stepIndex: number) => {
        if (endpoint.kind === "slot" && !slotKeys.has(endpoint.slotKey)) errors.push(t("errors.draftUnknownSlot", { step: stepIndex + 1, key: endpoint.slotKey, defaultValue: `第 ${stepIndex + 1} 步引用了未声明的槽位「${endpoint.slotKey}」` }));
    };
    draft.steps.forEach((step, index) => {
        if (step.type === "add_node") {
            if (step.maskFrom) checkEndpoint(step.maskFrom, index);
            for (const text of [step.title, step.prompt])
                for (const key of placeholderKeys(text)) if (!paramKeys.has(key)) errors.push(t("errors.draftUnknownPlaceholder", { step: index + 1, key, defaultValue: `第 ${index + 1} 步占位符 {{${key}}} 没有对应参数定义` }));
        } else if (step.type === "connect_nodes") {
            checkEndpoint(step.from, index);
            checkEndpoint(step.to, index);
        } else if (step.type === "run_generation") {
            checkEndpoint(step.target, index);
            for (const key of placeholderKeys(step.prompt)) if (!paramKeys.has(key)) errors.push(t("errors.draftUnknownPlaceholder", { step: index + 1, key, defaultValue: `第 ${index + 1} 步占位符 {{${key}}} 没有对应参数定义` }));
        } else if (step.type === "delete_node") checkEndpoint(step.target, index);
        else step.targets.forEach((endpoint) => checkEndpoint(endpoint, index));
    });
    return Array.from(new Set(errors));
}

export function placeholderKeys(text: string | undefined): string[] {
    if (!text) return [];
    return Array.from(new Set(Array.from(text.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g)).map((match) => match[1])));
}

/** {{key}} 替换：值缺省按空串；未声明占位符原样保留并由调用方报错（不静默吞）。 */
export function substituteParams(text: string | undefined, values: Record<string, ActionParamValue>): string | undefined {
    if (text === undefined) return undefined;
    return text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (whole, key: string) => (key in values ? String(values[key]) : whole));
}

/** 解析落盘信封：v1 自动升级、v2 直读；信封级问题返回 null（损坏）；单个坏动作丢弃。 */
export function parseCustomActions(raw: unknown): CustomAction[] | null {
    let value: unknown = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (!isRecord(value) || (value.version !== 1 && value.version !== CUSTOM_ACTIONS_VERSION) || !Array.isArray(value.actions)) return null;
    return value.actions
        .map(sanitizeCustomAction)
        .filter((action): action is CustomAction => Boolean(action))
        .slice(0, MAX_CUSTOM_ACTIONS);
}

export function serializeCustomActions(actions: CustomAction[]): string {
    return JSON.stringify({ version: CUSTOM_ACTIONS_VERSION, actions });
}

/** 导出信封（与落盘同 version 口径，多带 exportedAt 供人识别；导入时忽略）。 */
export function serializeCustomActionExport(actions: CustomAction[]): string {
    return JSON.stringify({ version: CUSTOM_ACTIONS_VERSION, exportedAt: new Date().toISOString(), actions }, null, 2);
}

export type CustomActionImportResult = { ok: true; actions: CustomAction[]; renamed: Array<{ from: string; to: string }>; rejected: Array<{ index: number; reason: string }> } | { ok: false; errors: string[] };

/**
 * 导入解析：信封畸形整份拒绝并显形；单个坏动作逐项拒绝（带序号），其余可导入；
 * id 与现有/彼此冲突时换新 id（不覆盖现有动作）；重名自动加「（导入）」后缀并回报，
 * 绝不静默覆盖或丢弃。超出动作上限的部分逐项拒绝。
 */
export function parseCustomActionImport(text: string, existing: CustomAction[]): CustomActionImportResult {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return { ok: false, errors: [t("errors.importNotJson", { defaultValue: "导入文件不是合法 JSON" })] };
    }
    // 容忍两种形态：导出信封 {version, actions} 与单个动作对象。
    const rawActions = isRecord(value) && Array.isArray(value.actions) ? value.actions : isRecord(value) && Array.isArray(value.steps) ? [value] : null;
    if (!rawActions) return { ok: false, errors: [t("errors.importEnvelope", { defaultValue: "导入文件结构不对：应为 { version, actions: [...] } 或单个动作对象" })] };
    if (isRecord(value) && Array.isArray(value.actions) && value.version !== 1 && value.version !== CUSTOM_ACTIONS_VERSION)
        return { ok: false, errors: [t("errors.importVersion", { version: String(value.version), defaultValue: `导入文件版本 ${String(value.version)} 不受支持（仅 v1/v${CUSTOM_ACTIONS_VERSION}）` })] };
    const actions: CustomAction[] = [];
    const renamed: Array<{ from: string; to: string }> = [];
    const rejected: Array<{ index: number; reason: string }> = [];
    const usedIds = new Set(existing.map((action) => action.id));
    const usedNames = new Set(existing.map((action) => action.name));
    rawActions.forEach((raw, index) => {
        const action = sanitizeCustomAction(raw);
        if (!action) {
            rejected.push({ index: index + 1, reason: t("errors.importBadAction", { defaultValue: "动作字段畸形（名称/步骤/参数/槽位校验不过）" }) });
            return;
        }
        if (existing.length + actions.length >= MAX_CUSTOM_ACTIONS) {
            rejected.push({ index: index + 1, reason: t("errors.importFull", { max: MAX_CUSTOM_ACTIONS, defaultValue: `动作数量已达上限 ${MAX_CUSTOM_ACTIONS}` }) });
            return;
        }
        const now = new Date().toISOString();
        const next: CustomAction = { ...action, id: usedIds.has(action.id) ? nanoid() : action.id, createdAt: now, updatedAt: now };
        if (usedNames.has(next.name)) {
            const suffix = t("importNameSuffix", { defaultValue: "（导入）" });
            let candidate = `${next.name}${suffix}`.slice(0, 64);
            let counter = 2;
            while (usedNames.has(candidate)) candidate = `${next.name}${suffix}${counter++}`.slice(0, 64);
            renamed.push({ from: next.name, to: candidate });
            next.name = candidate;
        }
        usedIds.add(next.id);
        usedNames.add(next.name);
        actions.push(next);
    });
    return { ok: true, actions, renamed, rejected };
}

/** 参数默认值表（表单初值 / Agent 调用缺省）。 */
export function defaultParamValues(action: CustomAction): Record<string, ActionParamValue> {
    const values: Record<string, ActionParamValue> = {};
    for (const param of action.params) {
        if (param.defaultValue !== undefined) values[param.key] = param.defaultValue;
        else if (param.type === "boolean") values[param.key] = false;
        else if (param.type === "select") values[param.key] = param.options?.[0] ?? "";
        else if (param.type === "text") values[param.key] = "";
        // number 无默认时不填：必填校验会显形，可选则替换为空串。
    }
    return values;
}

export type ParamValidation = { ok: true; values: Record<string, ActionParamValue> } | { ok: false; errors: string[] };

/** 参数校验：必填、数值范围、下拉选项、类型；逐项报错。未知 key 忽略（不进替换表）。 */
export function validateActionParams(action: CustomAction, input: Record<string, unknown> | undefined): ParamValidation {
    const errors: string[] = [];
    const values: Record<string, ActionParamValue> = {};
    for (const param of action.params) {
        let raw = input?.[param.key];
        if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim() && param.type !== "text")) raw = param.defaultValue;
        if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) {
            if (param.required) errors.push(t("errors.paramRequired", { label: param.label, defaultValue: `参数「${param.label}」必填` }));
            else if (param.type === "boolean") values[param.key] = false;
            else if (param.type !== "number") values[param.key] = "";
            continue;
        }
        if (param.type === "number") {
            const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
            if (!Number.isFinite(num)) errors.push(t("errors.paramNotNumber", { label: param.label, defaultValue: `参数「${param.label}」须为数值` }));
            else if (param.min !== undefined && num < param.min) errors.push(t("errors.paramBelowMin", { label: param.label, min: param.min, defaultValue: `参数「${param.label}」不能小于 ${param.min}` }));
            else if (param.max !== undefined && num > param.max) errors.push(t("errors.paramAboveMax", { label: param.label, max: param.max, defaultValue: `参数「${param.label}」不能大于 ${param.max}` }));
            else values[param.key] = num;
        } else if (param.type === "boolean") {
            if (typeof raw !== "boolean") errors.push(t("errors.paramNotBoolean", { label: param.label, defaultValue: `参数「${param.label}」须为开关值` }));
            else values[param.key] = raw;
        } else if (param.type === "select") {
            if (typeof raw !== "string" || !(param.options || []).includes(raw)) errors.push(t("errors.paramNotOption", { label: param.label, defaultValue: `参数「${param.label}」不在可选项内` }));
            else values[param.key] = raw;
        } else {
            values[param.key] = String(raw).slice(0, 4000);
        }
    }
    return errors.length ? { ok: false, errors } : { ok: true, values };
}

export type SlotValidation = { ok: true; assignments: Record<string, string[]> } | { ok: false; errors: string[]; assignments: Record<string, string[]> };

const slotAccepts = (accept: ActionSlotAccept, node: CanvasNodeData) => accept === "any" || node.type === accept;

/**
 * 选区槽位校验：按槽位声明顺序依次从选区消费匹配类型的节点（每节点只归一个槽位，
 * 顺序即优先级，编辑器与运行对话框都明示）。逐项拦截：槽位不足下限、选区有未被任何
 * 槽位消费的节点（超槽或类型不符，逐个点名）——不静默忽略多选的节点。
 */
export function validateSelectionSlots(action: CustomAction, nodes: CanvasNodeData[], selectedNodeIds: string[]): SlotValidation {
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const selected = selectedNodeIds.filter((id) => nodeById.has(id));
    const remaining = [...selected];
    const assignments: Record<string, string[]> = {};
    const errors: string[] = [];
    for (const slot of action.slots) {
        const taken: string[] = [];
        for (let i = 0; i < remaining.length && taken.length < slot.maxCount; ) {
            const node = nodeById.get(remaining[i])!;
            if (slotAccepts(slot.accept, node)) {
                taken.push(remaining[i]);
                remaining.splice(i, 1);
            } else i++;
        }
        assignments[slot.key] = taken;
        const min = slot.minCount ?? 1;
        if (taken.length < min)
            errors.push(
                t("errors.slotTooFew", {
                    name: slot.name,
                    accept: t(`slotAccept.${slot.accept}`, { defaultValue: slot.accept }),
                    min,
                    max: slot.maxCount,
                    got: taken.length,
                    defaultValue: `槽位「${slot.name}」需要 ${min}–${slot.maxCount} 个${slot.accept}节点，当前选区只匹配到 ${taken.length} 个`,
                }),
            );
    }
    if (action.slots.length && remaining.length) {
        for (const id of remaining) {
            const node = nodeById.get(id)!;
            errors.push(
                t("errors.slotLeftover", {
                    title: node.title || node.id,
                    type: node.type,
                    defaultValue: `选区节点「${node.title || node.id}」（${node.type}）未被任何槽位接收（超槽或类型不符），请取消选中或调整槽位`,
                }),
            );
        }
    }
    return errors.length ? { ok: false, errors, assignments } : { ok: true, assignments };
}

/** 是否需要运行前对话框（有参数或槽位时先表单/校验，取消不执行）。 */
export function needsRunDialog(action: CustomAction): boolean {
    return action.params.length > 0 || action.slots.length > 0;
}

export type CustomActionResolveContext = { nodes: CanvasNodeData[]; selectedNodeIds: string[]; paramValues?: Record<string, unknown>; /** 当前图片模型（蒙版喂入查已核参考上限）；缺省不拦截。 */ imageModel?: string };

/** 一条蒙版喂入计划：运行层据此栅格化标注图并连入目标编辑链。 */
export type CustomActionMaskFeed = {
    stepIndex: number;
    sourceNodeId: string;
    sourceTitle: string;
    targetNodeId: string;
    strokes: CanvasMaskStroke[];
    promptNote: string;
};

function bboxCenter(nodes: CanvasNodeData[]): { x: number; y: number } {
    if (!nodes.length) return { x: 0, y: 0 };
    const minX = Math.min(...nodes.map((node) => node.position.x));
    const minY = Math.min(...nodes.map((node) => node.position.y));
    const maxX = Math.max(...nodes.map((node) => node.position.x + node.width));
    const maxY = Math.max(...nodes.map((node) => node.position.y + node.height));
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

export type CustomActionResolveResult = { ops: CanvasAgentOp[]; warnings: string[]; outputNodeIds: string[]; maskFeeds: CustomActionMaskFeed[] } | { errors: string[] };

/**
 * 把动作解析成一批 ops。锚点 = 当前选区包围盒中心（无选区时用全部节点包围盒中心，
 * 空画布为原点），add_node 的落点 = 锚点 + 步骤偏移。参数/槽位/任一步骤解析失败
 * 整批不执行，错误逐条返回（带步号），不部分执行。warnings 为非拦截降级提示（如蒙版）。
 */
export function resolveCustomActionOps(action: CustomAction, ctx: CustomActionResolveContext): CustomActionResolveResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    const ops: CanvasAgentOp[] = [];
    const outputNodeIds: string[] = [];
    const maskFeeds: CustomActionMaskFeed[] = [];
    // 蒙版目标 ref 的后续 run_generation 显式模式预扫：模式非 image 时蒙版步拦截。
    const runModeByRef = new Map<string, string | undefined>();
    for (const step of action.steps) {
        if (step.type === "run_generation" && step.target.kind === "ref") runModeByRef.set(step.target.ref, step.mode);
    }
    const maskNoteByTargetId = new Map<string, string>();
    const paramCheck = validateActionParams(action, ctx.paramValues);
    if (!paramCheck.ok) errors.push(...paramCheck.errors);
    const values = paramCheck.ok ? paramCheck.values : {};
    const slotCheck = validateSelectionSlots(action, ctx.nodes, ctx.selectedNodeIds);
    if (!slotCheck.ok) errors.push(...slotCheck.errors);
    const refIds = new Map<string, string>();
    const nodeById = new Map(ctx.nodes.map((node) => [node.id, node]));
    const selected = ctx.selectedNodeIds.filter((id) => nodeById.has(id));
    const anchor = bboxCenter(selected.length ? ctx.nodes.filter((node) => selected.includes(node.id)) : ctx.nodes);

    const resolveEndpoint = (endpoint: ActionEndpoint, stepIndex: number): string | null => {
        if (endpoint.kind === "ref") {
            const id = refIds.get(endpoint.ref);
            if (!id) errors.push(t("errors.unknownRef", { step: stepIndex + 1, ref: endpoint.ref }));
            return id || null;
        }
        if (endpoint.kind === "node") {
            if (!nodeById.has(endpoint.nodeId)) errors.push(t("errors.nodeMissing", { step: stepIndex + 1 }));
            return nodeById.has(endpoint.nodeId) ? endpoint.nodeId : null;
        }
        if (endpoint.kind === "slot") {
            const assigned = slotCheck.assignments[endpoint.slotKey];
            if (!assigned) {
                errors.push(t("errors.unknownSlot", { step: stepIndex + 1, key: endpoint.slotKey, defaultValue: `第 ${stepIndex + 1} 步引用了未声明的槽位「${endpoint.slotKey}」` }));
                return null;
            }
            const id = assigned[endpoint.index ?? 0];
            if (!id)
                errors.push(
                    t("errors.slotIndexMissing", {
                        step: stepIndex + 1,
                        key: endpoint.slotKey,
                        index: (endpoint.index ?? 0) + 1,
                        defaultValue: `第 ${stepIndex + 1} 步要的槽位「${endpoint.slotKey}」第 ${(endpoint.index ?? 0) + 1} 个节点不存在（选区不足）`,
                    }),
                );
            return id || null;
        }
        if (!selected.length) {
            errors.push(t("errors.noSelection", { step: stepIndex + 1 }));
            return null;
        }
        return selected[0];
    };
    const resolveTargets = (endpoints: ActionEndpoint[], stepIndex: number): string[] => {
        const ids = endpoints.map((endpoint) => resolveEndpoint(endpoint, stepIndex)).filter((id): id is string => Boolean(id));
        return Array.from(new Set(ids));
    };
    const substituteChecked = (text: string | undefined, stepIndex: number): string | undefined => {
        for (const key of placeholderKeys(text)) {
            if (!action.params.some((param) => param.key === key)) errors.push(t("errors.unknownPlaceholder", { step: stepIndex + 1, key, defaultValue: `第 ${stepIndex + 1} 步占位符 {{${key}}} 没有对应参数定义` }));
        }
        const replaced = substituteParams(text, values);
        return replaced?.trim() ? replaced : undefined;
    };

    action.steps.forEach((step, index) => {
        switch (step.type) {
            case "add_node": {
                const id = nanoid();
                if (step.ref) {
                    if (refIds.has(step.ref)) errors.push(t("errors.duplicateRef", { step: index + 1, ref: step.ref }));
                    refIds.set(step.ref, id);
                }
                let prompt = substituteChecked(step.prompt, index);
                const metadata: Record<string, unknown> = {};
                if (step.maskFrom) {
                    const sourceId = resolveEndpoint(step.maskFrom, index);
                    const source = sourceId ? nodeById.get(sourceId) : undefined;
                    if (source) {
                        const feed = planMaskFeed({
                            strokes: source.metadata?.maskStrokes,
                            sourceType: source.type,
                            sourceTitle: source.title || source.id,
                            targetType: step.nodeType,
                            mode: step.ref ? runModeByRef.get(step.ref) : undefined,
                            model: ctx.imageModel,
                        });
                        if (!feed.ok) {
                            // 不支持逐项拦截带步号说明，禁止静默丢弃笔触。
                            errors.push(t("canvas.customActions.maskFeedBlocked", { step: index + 1, message: feed.message, defaultValue: "第 {{step}} 步蒙版喂入被拦截：{{message}}" }));
                        } else {
                            metadata.maskStrokes = feed.strokes;
                            metadata.generationType = "edit";
                            prompt = prompt ? `${prompt}\n${feed.promptNote}` : feed.promptNote;
                            maskNoteByTargetId.set(id, feed.promptNote);
                            maskFeeds.push({ stepIndex: index, sourceNodeId: source.id, sourceTitle: source.title || source.id, targetNodeId: id, strokes: feed.strokes, promptNote: feed.promptNote });
                            warnings.push(
                                t("canvas.customActions.maskFeedPlanned", {
                                    title: source.title || source.id,
                                    defaultValue: "已把「{{title}}」的蒙版笔触复制到新建节点，运行时将栅格化为蓝色标注图作第二张参考图喂入编辑链",
                                }),
                            );
                        }
                    }
                }
                if (prompt) metadata.prompt = prompt;
                outputNodeIds.push(id);
                ops.push({
                    type: "add_node",
                    id,
                    nodeType: step.nodeType as CanvasNodeTypeId,
                    title: substituteChecked(step.title, index),
                    position: { x: Math.round(anchor.x + step.offsetX), y: Math.round(anchor.y + step.offsetY) },
                    metadata: Object.keys(metadata).length ? (metadata as CanvasNodeData["metadata"]) : undefined,
                });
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
                else if (!errors.length) errors.push(t("errors.tooFewTargets", { step: index + 1 }));
                break;
            }
            case "distribute_nodes": {
                const ids = resolveTargets(step.targets, index);
                if (ids.length >= 2) ops.push({ type: "distribute_nodes", ids, direction: step.direction });
                else if (!errors.length) errors.push(t("errors.tooFewTargets", { step: index + 1 }));
                break;
            }
            case "select_nodes": {
                const ids = resolveTargets(step.targets, index);
                if (ids.length) ops.push({ type: "select_nodes", ids });
                break;
            }
            case "run_generation": {
                const nodeId = resolveEndpoint(step.target, index);
                if (nodeId) {
                    let prompt = substituteChecked(step.prompt, index);
                    const maskNote = maskNoteByTargetId.get(nodeId);
                    if (maskNote && !prompt) prompt = maskNote;
                    else if (maskNote && prompt && !prompt.includes(maskNote)) prompt = `${prompt}\n${maskNote}`;
                    ops.push({ type: "run_generation", nodeId, mode: step.mode, prompt });
                }
                break;
            }
        }
    });

    return errors.length ? { errors: Array.from(new Set(errors)) } : { ops, warnings, outputNodeIds, maskFeeds };
}

export type CustomActionRunRecord = {
    id: string;
    actionId: string;
    actionName: string;
    at: string;
    /** 成功应用步数 / 总步数；解析失败时 applied=0。 */
    applied: number;
    totalSteps: number;
    failures: string[];
    outputNodeIds: string[];
    /** 本次输入选区快照（换动作重跑用同一选区）。 */
    inputNodeIds: string[];
    paramValues?: Record<string, ActionParamValue>;
};

export type CustomActionRunResult = { ok: true; applied: number; failures: string[]; warnings: string[]; outputNodeIds: string[]; record: CustomActionRunRecord } | { ok: false; errors: string[]; record: CustomActionRunRecord };

export type CustomActionHost = { getNodes: () => CanvasNodeData[]; getSelectedNodeIds: () => string[]; applyOps: (ops: CanvasAgentOp[]) => unknown };

/**
 * 经宿主执行面运行一个动作（UI 与 Agent 共用）：解析/校验失败整批不执行；
 * 执行后归纳 ops 回执并落一条运行记录（上限 MAX_ACTION_RUNS，超出丢最旧）。
 * selectedNodeIds 可覆盖当前选区（换动作重跑同一选区 / Agent 指定输入）。
 */
export type CustomActionExecuteOptions = { paramValues?: Record<string, unknown>; selectedNodeIds?: string[]; record?: boolean; imageModel?: string };

export function executeCustomAction(host: CustomActionHost, action: CustomAction, options?: CustomActionExecuteOptions): CustomActionRunResult {
    const selectedNodeIds = options?.selectedNodeIds ?? host.getSelectedNodeIds();
    const resolved = resolveCustomActionOps(action, { nodes: host.getNodes(), selectedNodeIds, paramValues: options?.paramValues, imageModel: options?.imageModel });
    return executeResolvedCustomAction(host, action, resolved, selectedNodeIds, options);
}

function executeResolvedCustomAction(
    host: CustomActionHost,
    action: CustomAction,
    resolved: CustomActionResolveResult,
    selectedNodeIds: string[],
    options?: CustomActionExecuteOptions,
    extraFailures: string[] = [],
): CustomActionRunResult {
    const paramCheck = validateActionParams(action, options?.paramValues);
    const base = { id: nanoid(), actionId: action.id, actionName: action.name, at: new Date().toISOString(), totalSteps: action.steps.length, inputNodeIds: [...selectedNodeIds], paramValues: paramCheck.ok ? paramCheck.values : undefined };
    if ("errors" in resolved) {
        const record: CustomActionRunRecord = { ...base, applied: 0, failures: resolved.errors, outputNodeIds: [] };
        if (options?.record !== false) useCustomActionRunStore.getState().append(record);
        return { ok: false, errors: resolved.errors, record };
    }
    const result = host.applyOps(resolved.ops) as { receipt?: { applied: number; failed: Array<{ error: string }>; createdNodes?: Array<{ id: string }> } } | undefined;
    const receipt = result?.receipt;
    const created = receipt?.createdNodes?.map((node) => node.id).filter(Boolean);
    const outputNodeIds = created?.length ? created : resolved.outputNodeIds;
    const record: CustomActionRunRecord = { ...base, applied: receipt?.applied ?? resolved.ops.length, failures: [...extraFailures, ...(receipt?.failed || []).map((failure) => failure.error)], outputNodeIds };
    if (options?.record !== false) useCustomActionRunStore.getState().append(record);
    return { ok: true, applied: record.applied, failures: record.failures, warnings: resolved.warnings, outputNodeIds, record };
}

/**
 * 带蒙版喂入的运行入口（UI 与 Agent 共用，泳道 B）：
 * 先解析；有 maskFeeds 时逐条栅格化标注图（materialize 可注入，生产走
 * rasterizeMaskOverlayDataUrl，测试走假端点），成功则把标注图节点 + 原图/标注图
 * 连线 ops 插到对应 run_generation 之前（参考顺序：原图在前、标注图在后）；
 * 栅格化失败只摘掉该目标的 run_generation 并带原文进 failures，其余步骤照常，
 * 笔触仍保留在目标节点 metadata，不静默丢弃也不带坏蒙版硬生成。
 * 无 maskFeeds 时与 executeCustomAction 等价。
 */
export async function executeCustomActionWithMaskFeed(
    host: CustomActionHost,
    action: CustomAction,
    options?: CustomActionExecuteOptions & { materializeMask?: (feed: CustomActionMaskFeed, source: CanvasNodeData) => Promise<string> },
): Promise<CustomActionRunResult> {
    const selectedNodeIds = options?.selectedNodeIds ?? host.getSelectedNodeIds();
    const nodes = host.getNodes();
    const resolved = resolveCustomActionOps(action, { nodes, selectedNodeIds, paramValues: options?.paramValues, imageModel: options?.imageModel });
    if ("errors" in resolved || !resolved.maskFeeds.length) return executeResolvedCustomAction(host, action, resolved, selectedNodeIds, options);
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const materialize =
        options?.materializeMask ||
        (async (feed: CustomActionMaskFeed, source: CanvasNodeData) => {
            if (!source.metadata?.content) throw new Error(`蒙版来源「${feed.sourceTitle}」没有图片内容，无法栅格化标注图`);
            return rasterizeMaskOverlayDataUrl(source.metadata.content, feed.strokes);
        });
    const extraFailures: string[] = [];
    const blockedTargets = new Set<string>();
    const feedOpsByTarget = new Map<string, CanvasAgentOp[]>();
    for (const feed of resolved.maskFeeds) {
        const source = nodeById.get(feed.sourceNodeId);
        try {
            if (!source) throw new Error(`蒙版来源节点已不存在（${feed.sourceNodeId}）`);
            const overlayDataUrl = await materialize(feed, source);
            const overlayId = nanoid();
            feedOpsByTarget.set(feed.targetNodeId, [
                {
                    type: "add_node",
                    id: overlayId,
                    nodeType: CanvasNodeType.Image,
                    title: t("canvas.customActions.maskOverlayTitle", { title: feed.sourceTitle, defaultValue: "蒙版标注图（{{title}}）" }),
                    position: { x: Math.round(source.position.x), y: Math.round(source.position.y + source.height + 96) },
                    width: source.width,
                    height: source.height,
                    metadata: { content: overlayDataUrl, mimeType: "image/png", status: "success", maskStrokes: feed.strokes },
                },
                { type: "connect_nodes", fromNodeId: feed.sourceNodeId, toNodeId: feed.targetNodeId },
                { type: "connect_nodes", fromNodeId: overlayId, toNodeId: feed.targetNodeId },
            ]);
        } catch (error) {
            blockedTargets.add(feed.targetNodeId);
            extraFailures.push(
                t("canvas.customActions.maskFeedFailed", {
                    step: feed.stepIndex + 1,
                    message: error instanceof Error ? error.message : String(error),
                    defaultValue: "第 {{step}} 步蒙版喂入失败，未派发该步生成：{{message}}",
                }),
            );
        }
    }
    const ops: CanvasAgentOp[] = [];
    const inserted = new Set<string>();
    for (const op of resolved.ops) {
        if (op.type === "run_generation" && blockedTargets.has(op.nodeId)) continue;
        if (op.type === "run_generation" && feedOpsByTarget.has(op.nodeId) && !inserted.has(op.nodeId)) {
            ops.push(...feedOpsByTarget.get(op.nodeId)!);
            inserted.add(op.nodeId);
        }
        ops.push(op);
    }
    // 无 run_generation 的蒙版目标也要落标注图与连线（用户随后手动生成时蒙版已在链上）。
    for (const [targetId, feedOps] of feedOpsByTarget) {
        if (!inserted.has(targetId)) ops.push(...feedOps);
    }
    return executeResolvedCustomAction(host, action, { ...resolved, ops }, selectedNodeIds, options, extraFailures);
}

/** 按 id 运行（Agent 入口）：动作已删/未绑定时显形 gone，不静默。 */
export function runCustomActionById(host: CustomActionHost, actionId: string, options?: { paramValues?: Record<string, unknown>; selectedNodeIds?: string[] }): CustomActionRunResult | { ok: false; gone: true; errors: string[] } {
    const action = useCustomActionStore.getState().actions.find((item) => item.id === actionId);
    if (!action) return { ok: false, gone: true, errors: [t("errors.actionGone", { defaultValue: "该自定义动作已被删除或未绑定，无法运行" })] };
    return executeCustomAction(host, action, options);
}

/** 主输出一键拉出独立节点：复制节点数据到旁侧（走同一 ops 面，可撤销）。 */
export function pullOutOutputNode(host: CustomActionHost, nodeId: string): { ok: true; newNodeId: string } | { ok: false; errors: string[] } {
    const node = host.getNodes().find((item) => item.id === nodeId);
    if (!node) return { ok: false, errors: [t("errors.outputGone", { defaultValue: "产出节点已不存在，无法拉出" })] };
    const newNodeId = nanoid();
    host.applyOps([
        {
            type: "add_node",
            id: newNodeId,
            nodeType: node.type,
            title: node.title,
            position: { x: Math.round(node.position.x + node.width + 48), y: Math.round(node.position.y) },
            width: node.width,
            height: node.height,
            metadata: node.metadata ? (JSON.parse(JSON.stringify(node.metadata)) as CanvasNodeData["metadata"]) : undefined,
        },
        { type: "select_nodes", ids: [newNodeId] },
    ]);
    return { ok: true, newNodeId };
}

/** 运行记录上限裁剪（纯函数供单测）：保留最近 MAX_ACTION_RUNS 条。 */
export function trimActionRuns(runs: CustomActionRunRecord[]): CustomActionRunRecord[] {
    return runs.slice(0, MAX_ACTION_RUNS);
}

export function parseCustomActionRuns(raw: unknown): CustomActionRunRecord[] | null {
    let value: unknown = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (!isRecord(value) || value.version !== CUSTOM_ACTION_RUNS_VERSION || !Array.isArray(value.runs)) return null;
    const runs: CustomActionRunRecord[] = [];
    for (const item of value.runs) {
        if (!isRecord(item)) continue;
        const id = cleanText(item.id, 256);
        const actionId = cleanText(item.actionId, 256);
        const actionName = cleanText(item.actionName, 64);
        if (!id || !actionId || !actionName || typeof item.at !== "string") continue;
        const stringList = (list: unknown) => (Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string").slice(0, 200) : []);
        runs.push({
            id,
            actionId,
            actionName,
            at: item.at,
            applied: Math.max(0, Math.floor(cleanNumber(item.applied))),
            totalSteps: Math.max(0, Math.floor(cleanNumber(item.totalSteps))),
            failures: stringList(item.failures),
            outputNodeIds: stringList(item.outputNodeIds),
            inputNodeIds: stringList(item.inputNodeIds),
            paramValues: isRecord(item.paramValues) ? (item.paramValues as Record<string, ActionParamValue>) : undefined,
        });
    }
    return trimActionRuns(runs);
}

type CustomActionStore = {
    actions: CustomAction[];
    /** 存储里有内容但信封解析不过：只读，禁止落盘覆盖原文。 */
    corrupt: boolean;
    loaded: boolean;
    load: () => Promise<void>;
    upsert: (action: CustomAction) => void;
    remove: (id: string) => void;
    /** 复制动作：新 id + 名称加「副本」后缀（重名继续加序号）；上限/损坏时返回 null。 */
    duplicate: (id: string) => CustomAction | null;
    /** 批量导入（已解析清洗）：返回实际加入数；损坏只读时 0。 */
    importActions: (actions: CustomAction[]) => number;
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
    duplicate: (id) => {
        const state = get();
        const source = state.actions.find((item) => item.id === id);
        if (state.corrupt || !source || state.actions.length >= MAX_CUSTOM_ACTIONS) return null;
        const suffix = t("copyNameSuffix", { defaultValue: " 副本" });
        const names = new Set(state.actions.map((item) => item.name));
        let name = `${source.name}${suffix}`.slice(0, 64);
        let counter = 2;
        while (names.has(name)) name = `${source.name}${suffix}${counter++}`.slice(0, 64);
        const now = new Date().toISOString();
        const copy: CustomAction = { ...JSON.parse(JSON.stringify(source)), id: nanoid(), name, createdAt: now, updatedAt: now };
        const next = [copy, ...state.actions];
        set({ actions: next });
        void persistActions(next);
        return copy;
    },
    importActions: (incoming) => {
        const state = get();
        if (state.corrupt || !incoming.length) return 0;
        const room = MAX_CUSTOM_ACTIONS - state.actions.length;
        const accepted = incoming.slice(0, Math.max(0, room));
        if (!accepted.length) return 0;
        const next = [...accepted, ...state.actions];
        set({ actions: next });
        void persistActions(next);
        return accepted.length;
    },
}));

type CustomActionRunStore = {
    runs: CustomActionRunRecord[];
    corrupt: boolean;
    loaded: boolean;
    load: () => Promise<void>;
    append: (record: CustomActionRunRecord) => void;
};

export const useCustomActionRunStore = create<CustomActionRunStore>()((set, get) => ({
    runs: [],
    corrupt: false,
    loaded: false,
    load: async () => {
        if (get().loaded) return;
        set({ loaded: true });
        const raw = await localForageStorage.getItem(CUSTOM_ACTION_RUNS_STORAGE_KEY);
        if (!raw) return;
        const runs = parseCustomActionRuns(raw);
        if (runs) set({ runs: trimActionRuns([...get().runs, ...runs].sort((a, b) => b.at.localeCompare(a.at))) });
        else set({ corrupt: true });
    },
    append: (record) => {
        // 先加载再追加落盘，避免未加载时把历史记录整份覆盖掉。
        void (async () => {
            await get().load();
            if (get().corrupt) return;
            const next = trimActionRuns([record, ...get().runs.filter((run) => run.id !== record.id)]);
            set({ runs: next });
            await localForageStorage.setItem(CUSTOM_ACTION_RUNS_STORAGE_KEY, JSON.stringify({ version: CUSTOM_ACTION_RUNS_VERSION, runs: next }));
        })();
        // 内存里先显形（不等落盘），load 合并时按 id 去重排序。
        if (!get().runs.some((run) => run.id === record.id)) set({ runs: trimActionRuns([record, ...get().runs]) });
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

/** 组件侧入口：运行记录（最近 MAX_ACTION_RUNS 条）与损坏标记。 */
export function useCustomActionRuns(): { runs: CustomActionRunRecord[]; corrupt: boolean } {
    const runs = useCustomActionRunStore((state) => state.runs);
    const corrupt = useCustomActionRunStore((state) => state.corrupt);
    useEffect(() => {
        void useCustomActionRunStore.getState().load();
    }, []);
    return { runs, corrupt };
}
