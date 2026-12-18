import {
    executeCustomActionWithMaskFeed,
    useCustomActionStore,
    type CustomAction,
    type CustomActionStep,
} from "./custom-actions";
import type { CanvasAgentOp } from "./canvas-agent-ops";
import type { CanvasNodeData } from "@/types/canvas";

/**
 * 自定义动作 Agent 工具面（第五批泳道 D）：list / run 两个工具的 web 侧执行层。
 * 动作存网页本地存储、执行走宿主 applyOps（与工具栏/右键菜单同一执行面），
 * 故与主体库列表同路：canvas-agent 原名转发，面板层摘出后直调本模块。
 *
 * 参数槽位接口宽容：泳道 C 并行深化参数槽位，本层不假设其最终字段名——
 * list 时把动作上可能存在的 params / parameters / slots 定义原样透出；
 * run 时 params 以 record 透传：先做 {{参数名}} 占位替换（步骤 title/prompt
 * 里的占位符按 params 填充），其余参数原样记入回执 paramsReceived，
 * 等槽位执行面落地后由其消费，本层不冒充已消费未声明的参数。
 */

export type CustomActionSummary = {
    id: string;
    name: string;
    stepCount: number;
    stepTypes: string[];
    /** 参数定义（槽位）：动作自带 params/parameters/slots 时原样透出，缺省空数组。 */
    params: unknown[];
    slots: unknown[];
    createdAt: string;
    updatedAt: string;
};

type ActionWithParams = CustomAction & { params?: unknown; parameters?: unknown; slots?: unknown };

function declaredList(action: ActionWithParams, keys: Array<"params" | "parameters" | "slots">): unknown[] {
    for (const key of keys) {
        const value = action[key];
        if (Array.isArray(value)) return value;
        if (value && typeof value === "object") return Object.entries(value as Record<string, unknown>).map(([name, definition]) => ({ name, ...(definition && typeof definition === "object" ? (definition as Record<string, unknown>) : { definition }) }));
    }
    return [];
}

export function summarizeCustomAction(action: CustomAction): CustomActionSummary {
    const withParams = action as ActionWithParams;
    return {
        id: action.id,
        name: action.name,
        stepCount: action.steps.length,
        stepTypes: action.steps.map((step) => step.type),
        params: declaredList(withParams, ["params", "parameters"]),
        slots: declaredList(withParams, ["slots"]),
        createdAt: action.createdAt,
        updatedAt: action.updatedAt,
    };
}

/** 确保动作库已加载后列出摘要；存储损坏时明示 corrupt，不假装为空。 */
export async function listCustomActionsForAgent(): Promise<{ actions: CustomActionSummary[]; corrupt: boolean; note?: string }> {
    await useCustomActionStore.getState().load();
    const { actions, corrupt } = useCustomActionStore.getState();
    return {
        actions: actions.map(summarizeCustomAction),
        corrupt,
        ...(corrupt ? { note: "自定义动作存储已损坏（版本不符或数据无法解析），已切换为只读；请让用户先备份后处理，Agent 不要尝试写入" } : {}),
    };
}

export type RunCustomActionInput = {
    /** 动作 id（优先）或名称；同名多个时按名称运行会报错要求改用 id。 */
    actionId?: string;
    name?: string;
    /** 参数 record 透传：{{参数名}} 占位替换 + 回执登记，槽位定义见 list 回执。 */
    params?: Record<string, unknown>;
};

export type RunCustomActionResult = {
    actionId: string;
    name: string;
    applied: number;
    failures: string[];
    /** 实际填充了占位符的参数名。 */
    paramsApplied: string[];
    /** 收到的全部参数名（未被占位消费的也登记，不冒充已消费）。 */
    paramsReceived: string[];
};

export type CustomActionHost = {
    getNodes: () => CanvasNodeData[];
    getSelectedNodeIds: () => string[];
    applyOps: (ops: CanvasAgentOp[]) => unknown;
};

const PLACEHOLDER_PATTERN = /\{\{\s*([^{}\s]+)\s*\}\}/g;

function substituteText(text: string | undefined, params: Record<string, unknown>, applied: Set<string>): string | undefined {
    if (!text) return text;
    return text.replace(PLACEHOLDER_PATTERN, (whole, key: string) => {
        if (!(key in params)) return whole;
        applied.add(key);
        const value = params[key];
        return typeof value === "string" ? value : JSON.stringify(value);
    });
}

/** 把 params 的 {{占位}} 填充进步骤 title/prompt，返回新动作与实际填充的参数名（原动作不改）。 */
export function applyCustomActionParams(action: CustomAction, params: Record<string, unknown>): { action: CustomAction; paramsApplied: string[] } {
    const applied = new Set<string>();
    const steps: CustomActionStep[] = action.steps.map((step) => {
        if (step.type === "add_node") return { ...step, title: substituteText(step.title, params, applied), prompt: substituteText(step.prompt, params, applied) };
        if (step.type === "run_generation") return { ...step, prompt: substituteText(step.prompt, params, applied) };
        return step;
    });
    return { action: { ...action, steps }, paramsApplied: [...applied] };
}

/** 按 id 或名称定位动作：查无/同名歧义返回可读错误原文，不猜。 */
export function findCustomAction(actions: readonly CustomAction[], input: RunCustomActionInput): { action: CustomAction } | { error: string } {
    if (input.actionId) {
        const action = actions.find((item) => item.id === input.actionId);
        return action ? { action } : { error: `自定义动作不存在：id=${input.actionId}（先用 canvas_list_custom_actions 确认现有动作）` };
    }
    if (input.name) {
        const matches = actions.filter((item) => item.name === input.name);
        if (!matches.length) return { error: `自定义动作不存在：名称「${input.name}」（先用 canvas_list_custom_actions 确认现有动作）` };
        if (matches.length > 1) return { error: `有 ${matches.length} 个同名自定义动作「${input.name}」，请改用 actionId 指定：${matches.map((item) => item.id).join("、")}` };
        return { action: matches[0] };
    }
    return { error: "运行自定义动作需要 actionId 或 name（先用 canvas_list_custom_actions 查看）" };
}

/**
 * 运行一个自定义动作：定位 → 参数占位填充 → 经宿主执行面整批执行。
 * 解析失败整批不执行（applied=0、failures 逐条原文）；执行回执归纳 applied/failures。
 */
export async function runCustomActionForAgent(input: RunCustomActionInput, host: CustomActionHost): Promise<RunCustomActionResult> {
    await useCustomActionStore.getState().load();
    const { actions, corrupt } = useCustomActionStore.getState();
    if (corrupt) throw new Error("自定义动作存储已损坏（版本不符或数据无法解析），已切换为只读，无法运行；请让用户先备份后处理");
    const found = findCustomAction(actions, input);
    if ("error" in found) throw new Error(found.error);
    const params = input.params && typeof input.params === "object" && !Array.isArray(input.params) ? input.params : {};
    const { action, paramsApplied } = applyCustomActionParams(found.action, params);
    const result = await executeCustomActionWithMaskFeed(host, action);
    if ("errors" in result) {
        return { actionId: found.action.id, name: found.action.name, applied: 0, failures: result.errors, paramsApplied, paramsReceived: Object.keys(params) };
    }
    return { actionId: found.action.id, name: found.action.name, applied: result.applied, failures: result.failures, paramsApplied, paramsReceived: Object.keys(params) };
}
