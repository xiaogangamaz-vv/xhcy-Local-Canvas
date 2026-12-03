import { GENERATION_TOOL_NAMES } from "../agent/cost-ledger.js";
import { toolNames, type ToolName } from "./schemas.js";

/** 工具所属的功能域，仅用于目录组织与分档，不改变工具本身的定义。 */
export type ToolDomain = "site" | "read" | "edit" | "attachment" | "generation" | "assets" | "memory" | "interact";

/** 工具可见性：internal 只给第一方通道（Codex / 内置运行时），不对外部 MCP 客户端注册。 */
export type ToolVisibility = "public" | "internal";

/** MCP 服务端运行档位：internal 为第一方拉起，external 为用户自行配置的外部 MCP 客户端。 */
export type McpProfile = "internal" | "external";

export type ToolCatalogEntry = { domain: ToolDomain; visibility: ToolVisibility };

/**
 * 工具目录：给 schemas.ts 的 44 个工具补上分域与可见性元数据。
 * 生成判定不在这里另立名单——isGenerationTool 直接查 cost-ledger 的 GENERATION_TOOL_NAMES，
 * 保证审批门、预算计数与外部生成门控永远用同一份生成集。
 */
export const toolCatalog: Record<ToolName, ToolCatalogEntry> = {
    site_navigate: { domain: "site", visibility: "internal" },
    canvas_list_projects: { domain: "read", visibility: "public" },
    canvas_get_state: { domain: "read", visibility: "public" },
    canvas_get_node: { domain: "read", visibility: "public" },
    canvas_get_selection: { domain: "read", visibility: "public" },
    canvas_export_snapshot: { domain: "read", visibility: "public" },
    canvas_apply_ops: { domain: "edit", visibility: "public" },
    canvas_create_node: { domain: "edit", visibility: "public" },
    canvas_create_attachment_nodes: { domain: "attachment", visibility: "internal" },
    canvas_create_text_node: { domain: "edit", visibility: "public" },
    canvas_create_text_nodes: { domain: "edit", visibility: "public" },
    canvas_create_config_node: { domain: "edit", visibility: "public" },
    canvas_create_image_prompt_flow: { domain: "edit", visibility: "public" },
    canvas_create_generation_flow: { domain: "edit", visibility: "public" },
    canvas_generate_text: { domain: "generation", visibility: "public" },
    canvas_generate_image: { domain: "generation", visibility: "public" },
    canvas_generate_video: { domain: "generation", visibility: "public" },
    canvas_generate_audio: { domain: "generation", visibility: "public" },
    canvas_update_node: { domain: "edit", visibility: "public" },
    canvas_update_node_text: { domain: "edit", visibility: "public" },
    canvas_move_nodes: { domain: "edit", visibility: "public" },
    canvas_resize_node: { domain: "edit", visibility: "public" },
    canvas_delete_nodes: { domain: "edit", visibility: "public" },
    canvas_connect_nodes: { domain: "edit", visibility: "public" },
    canvas_select_nodes: { domain: "edit", visibility: "public" },
    canvas_set_viewport: { domain: "edit", visibility: "public" },
    canvas_run_generation: { domain: "generation", visibility: "public" },
    generation_get_status: { domain: "generation", visibility: "public" },
    workbench_image_get_config: { domain: "generation", visibility: "public" },
    workbench_image_generate: { domain: "generation", visibility: "public" },
    workbench_video_get_config: { domain: "generation", visibility: "public" },
    workbench_video_generate: { domain: "generation", visibility: "public" },
    prompts_search: { domain: "assets", visibility: "public" },
    assets_list: { domain: "assets", visibility: "public" },
    assets_add: { domain: "assets", visibility: "public" },
    canvas_subjects_save: { domain: "assets", visibility: "public" },
    canvas_subjects_list: { domain: "assets", visibility: "public" },
    canvas_docs_tree: { domain: "read", visibility: "public" },
    canvas_docs_read: { domain: "read", visibility: "public" },
    canvas_docs_write: { domain: "edit", visibility: "public" },
    canvas_docs_delete: { domain: "edit", visibility: "public" },
    project_memory_update: { domain: "memory", visibility: "public" },
    // 向用户提问依赖本产品的面板提问卡，外部 MCP 客户端没有这张卡，故只给第一方通道。
    ask_user: { domain: "interact", visibility: "internal" },
    // 子任务分发只能由内置 Agent（原生模式）在回合内执行，外部 MCP 客户端没有原生引擎，故只给第一方通道。
    run_subagents: { domain: "interact", visibility: "internal" },
};

/** 是否为会真正触发付费生成的工具（与审批门、预算计数共用同一份名单）。 */
export function isGenerationTool(name: string) {
    return GENERATION_TOOL_NAMES.has(name);
}

/** 某档位下应注册的工具名列表：internal 全量，external 剔除 internal 工具。 */
export function toolsForProfile(profile: McpProfile): ToolName[] {
    return toolNames.filter((name) => profile === "internal" || toolCatalog[name].visibility === "public");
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
