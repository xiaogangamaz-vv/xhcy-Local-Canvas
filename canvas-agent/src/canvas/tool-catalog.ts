import { GENERATION_TOOL_NAMES } from "../agent/cost-ledger.js";
import { toolNames, type ToolName } from "./schemas.js";

/** 工具所属的功能域，仅用于目录组织与分档，不改变工具本身的定义。 */
export type ToolDomain = "site" | "read" | "edit" | "attachment" | "generation" | "assets" | "memory" | "interact";

/** 工具可见性：internal 只给第一方通道（Codex / 内置运行时），不对外部 MCP 客户端注册。 */
export type ToolVisibility = "public" | "internal";

/** MCP 服务端运行档位：internal 为第一方拉起，external 为用户自行配置的外部 MCP 客户端。 */
export type McpProfile = "internal" | "external";

/**
 * 工具组（AG-3 WP3.2，设计方案 4.4 的六组）：与 domain（既有功能域）分开维护——
 * domain 管目录组织与子回合禁用口径，group 管「按意图组装工具子集」这一件事。
 * style 组对应设计中的 set_style / extract_style 等尚未落地的工具，本批暂无成员，枚举先行占位。
 */
export type ToolGroup = "generation" | "canvas" | "layout" | "style" | "read" | "task";

/**
 * 副作用等级：readonly 只读不改任何状态；reversible 会改画布/项目状态但可经历史/回收站撤销；
 * paid 会真正触发付费生成——与 GENERATION_TOOL_NAMES 是同一份名单（测试锁定两者恒等），
 * 调度层据此做费用预告与确认，不靠提示词自觉。
 */
export type ToolEffect = "readonly" | "reversible" | "paid";

export type ToolCatalogEntry = { domain: ToolDomain; visibility: ToolVisibility; group: ToolGroup; effect: ToolEffect };

/**
 * 工具目录：给 schemas.ts 的 56 个工具补上分域、可见性、工具组与副作用等级元数据。
 * 生成判定不在这里另立名单——isGenerationTool 直接查 cost-ledger 的 GENERATION_TOOL_NAMES，
 * 保证审批门、预算计数与外部生成门控永远用同一份生成集。
 */
export const toolCatalog: Record<ToolName, ToolCatalogEntry> = {
    site_navigate: { domain: "site", visibility: "internal", group: "canvas", effect: "reversible" },
    canvas_list_projects: { domain: "read", visibility: "public", group: "read", effect: "readonly" },
    canvas_get_state: { domain: "read", visibility: "public", group: "read", effect: "readonly" },
    canvas_get_node: { domain: "read", visibility: "public", group: "read", effect: "readonly" },
    canvas_get_selection: { domain: "read", visibility: "public", group: "read", effect: "readonly" },
    canvas_export_snapshot: { domain: "read", visibility: "public", group: "read", effect: "readonly" },
    canvas_apply_ops: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_create_node: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_create_attachment_nodes: { domain: "attachment", visibility: "internal", group: "canvas", effect: "reversible" },
    canvas_create_text_node: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_create_text_nodes: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_create_config_node: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_create_image_prompt_flow: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_create_generation_flow: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_generate_text: { domain: "generation", visibility: "public", group: "generation", effect: "paid" },
    canvas_generate_image: { domain: "generation", visibility: "public", group: "generation", effect: "paid" },
    canvas_generate_video: { domain: "generation", visibility: "public", group: "generation", effect: "paid" },
    canvas_generate_audio: { domain: "generation", visibility: "public", group: "generation", effect: "paid" },
    canvas_update_node: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_update_node_text: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_move_nodes: { domain: "edit", visibility: "public", group: "layout", effect: "reversible" },
    canvas_resize_node: { domain: "edit", visibility: "public", group: "layout", effect: "reversible" },
    canvas_delete_nodes: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_connect_nodes: { domain: "edit", visibility: "public", group: "layout", effect: "reversible" },
    canvas_select_nodes: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_set_viewport: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_run_generation: { domain: "generation", visibility: "public", group: "generation", effect: "paid" },
    generation_get_status: { domain: "generation", visibility: "public", group: "generation", effect: "readonly" },
    workbench_image_get_config: { domain: "generation", visibility: "public", group: "generation", effect: "readonly" },
    workbench_image_generate: { domain: "generation", visibility: "public", group: "generation", effect: "paid" },
    workbench_video_get_config: { domain: "generation", visibility: "public", group: "generation", effect: "readonly" },
    workbench_video_generate: { domain: "generation", visibility: "public", group: "generation", effect: "paid" },
    prompts_search: { domain: "assets", visibility: "public", group: "read", effect: "readonly" },
    assets_list: { domain: "assets", visibility: "public", group: "read", effect: "readonly" },
    assets_add: { domain: "assets", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_subjects_save: { domain: "assets", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_subjects_list: { domain: "assets", visibility: "public", group: "read", effect: "readonly" },
    canvas_docs_tree: { domain: "read", visibility: "public", group: "read", effect: "readonly" },
    canvas_docs_read: { domain: "read", visibility: "public", group: "read", effect: "readonly" },
    canvas_docs_write: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_docs_delete: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_edit_timeline: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_create_script: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_script_action: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_episode_check: { domain: "read", visibility: "public", group: "read", effect: "readonly" },
    canvas_get_director_scene: { domain: "read", visibility: "public", group: "read", effect: "readonly" },
    canvas_director_scene_action: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    // 截图/通道渲染经节点面视口句柄真渲染落图片节点（不扣费），会改画布状态，故 reversible。
    canvas_director_capture: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_director_render_pass: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_duplicate_nodes: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    canvas_group_nodes: { domain: "edit", visibility: "public", group: "layout", effect: "reversible" },
    canvas_list_custom_actions: { domain: "assets", visibility: "public", group: "read", effect: "readonly" },
    canvas_run_custom_action: { domain: "edit", visibility: "public", group: "canvas", effect: "reversible" },
    project_memory_update: { domain: "memory", visibility: "public", group: "task", effect: "reversible" },
    // 向用户提问依赖本产品的面板提问卡，外部 MCP 客户端没有这张卡，故只给第一方通道。
    ask_user: { domain: "interact", visibility: "internal", group: "task", effect: "readonly" },
    // 子任务分发只能由内置 Agent（原生模式）在回合内执行，外部 MCP 客户端没有原生引擎，故只给第一方通道。
    run_subagents: { domain: "interact", visibility: "internal", group: "task", effect: "reversible" },
};

/** 是否为会真正触发付费生成的工具（与审批门、预算计数共用同一份名单）。 */
export function isGenerationTool(name: string) {
    return GENERATION_TOOL_NAMES.has(name);
}

/** 某档位下应注册的工具名列表：internal 全量，external 剔除 internal 工具。 */
export function toolsForProfile(profile: McpProfile): ToolName[] {
    return toolNames.filter((name) => profile === "internal" || toolCatalog[name].visibility === "public");
}

/** 会话意图枚举（设计方案 4.1 的五类）：分类器本身是 AG-1 的事，这里只消费它的输出做工具组装。 */
export type AgentIntent = "operate" | "create" | "pipeline" | "edit" | "ask";

/** 每个意图默认开放的工具组：读取组全意图常驻；生成组只给创作/流水线/迭代，operate 不给（即时操作不该顺手触发生成）。 */
const INTENT_GROUPS: Record<AgentIntent, readonly ToolGroup[]> = {
    operate: ["read", "canvas", "layout", "task"],
    create: ["generation", "canvas", "layout", "style", "read", "task"],
    pipeline: ["read", "canvas", "generation", "task"],
    edit: ["read", "canvas", "layout", "style", "generation", "task"],
    ask: ["read", "task"],
};

/**
 * 按意图组装本轮应暴露的工具子集（纯函数）：意图为空/未知时返回全量，保证既有行为不回退；
 * ask 意图在组过滤之外再按副作用收紧到只读——咨询轮次不动画布、不产生费用（ask_user 本身是只读的提问，保留）。
 */
export function toolsForIntent(intent: AgentIntent | null | undefined): ToolName[] {
    if (!intent || !(intent in INTENT_GROUPS)) return [...toolNames];
    const groups = INTENT_GROUPS[intent];
    return toolNames.filter((name) => {
        const entry = toolCatalog[name];
        if (!groups.includes(entry.group)) return false;
        if (intent === "ask" && entry.effect !== "readonly") return false;
        return true;
    });
}

/** 外部客户端生成被拒时返回给模型的文案：写明开启路径，模型可原样转述给用户。 */
export const EXTERNAL_GENERATION_REFUSAL = "通过外部 MCP 客户端生成已关闭。请让用户在画布的 Agent 设置（本地状态自检）中打开『外部客户端可生成』，然后重新调用本工具。";

/**
 * 外部生成门控的纯决策：仅当档位为 external、工具属于生成集、且开关未开时返回拒绝文案，其余情况返回 null（放行）。
 */
export function externalGenerationRefusal(toolName: string, profile: McpProfile, externalGenerationEnabled: boolean): string | null {
    if (profile !== "external" || externalGenerationEnabled || !isGenerationTool(toolName)) return null;
    return EXTERNAL_GENERATION_REFUSAL;
}
