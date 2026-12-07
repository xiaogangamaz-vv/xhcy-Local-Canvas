import i18n from "@/i18n";
import type { CanvasAgentSnapshot } from "@/lib/canvas/canvas-agent-ops";
import type { AgentReasoningEffort } from "@/stores/use-agent-store";

type AgentConfigResponse = { ok?: boolean; protocolVersion?: number; url?: string; token?: string; hasToken?: boolean };
const AGENT_MESSAGE_ASSET_PATTERN = /^agent-asset:([a-f0-9]{64})\/([a-f0-9]{64}\.(?:gif|jpe?g|png|webp))$/;

export class AgentApiError<T = unknown> extends Error {
    constructor(readonly status: number, readonly response: T & { code?: string; error?: string; msg?: string }) {
        super(response.error || response.msg || i18n.t("agent.state.requestFailed"));
        this.name = "AgentApiError";
    }
}

export type AgentSkillScope = "user" | "repo" | "system" | "admin";
export type AgentSkillInterface = { displayName?: string | null; shortDescription?: string | null; defaultPrompt?: string | null };
export type AgentSkillSummary = {
    name: string;
    description: string;
    shortDescription?: string | null;
    interface?: AgentSkillInterface | null;
    dependencies?: unknown;
    path: string;
    scope: AgentSkillScope;
    enabled: boolean;
    managed: boolean;
};
export type AgentSkillDetail = {
    name: string;
    description: string;
    instructions: string;
    interface?: AgentSkillInterface | null;
    path: string;
    managed: true;
    revision: string;
};
export type AgentSkillInput = { name?: string; description: string; instructions: string; interface?: AgentSkillInterface | null; expectedRevision?: string };
export type AgentSkillDraft = { name: string; displayName: string; description: string; instructions: string; shortDescription: string; defaultPrompt: string };
export type AgentSkillDraftInput = { source: "conversation" | "canvas"; threadId: string; clientId: string; model?: string; effort?: AgentReasoningEffort };
export type AgentSkillsResponse = { ok?: boolean; data?: AgentSkillSummary[]; errors?: unknown[] };
export type AgentSkillResponse = { ok?: boolean; data?: AgentSkillDetail };
export type AgentSkillDraftResponse = { ok?: boolean; data?: AgentSkillDraft };

export async function postState(endpoint: string, token: string, clientId: string, snapshot: CanvasAgentSnapshot | null) {
    try {
        const response = await fetch(`${endpoint}/canvas/state?token=${encodeURIComponent(token)}&clientId=${encodeURIComponent(clientId)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(snapshot ? { ...snapshot, hasCanvas: true } : { hasCanvas: false }),
        });
        return response.ok;
    } catch {
        return false;
    }
}

export async function activateAgentClient(endpoint: string, token: string, clientId: string) {
    try {
        await fetch(`${endpoint}/canvas/activate?token=${encodeURIComponent(token)}&clientId=${encodeURIComponent(clientId)}`, { method: "POST" });
    } catch {}
}

export async function postToolResult(endpoint: string, token: string, clientId: string, body: { requestId: string; result?: unknown; error?: string }) {
    await fetchAgentJson(endpoint, token, `/canvas/result?clientId=${encodeURIComponent(clientId)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export async function postCodexApproval(endpoint: string, token: string, requestId: string, decision: "accept" | "acceptForSession" | "decline") {
    await fetchAgentJson(endpoint, token, "/agent/codex/approval", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId, decision }) });
}

/**
 * 提交 ask_user 提问卡的应答（或 body.cancel=true 跳过）。应答不合法时服务端回 400 且提问保留，
 * fetchAgentJson 会把服务端原文作为错误信息抛出，卡片据此保留可改；提问已失效回 409。
 */
export async function postAskAnswer(endpoint: string, token: string, askId: string, body: Record<string, unknown>) {
    await fetchAgentJson(endpoint, token, `/agent/asks/${encodeURIComponent(askId)}/answer`, jsonPost(body));
}

export async function interruptCodexTurn(endpoint: string, token: string, threadId?: string) {
    await fetchAgentJson(endpoint, token, "/agent/codex/interrupt", jsonPost({ threadId }));
}

/** kind 为内部标记："canvas-view" 表示面板自动截的画布视图截图，仅供模型本轮观看，Agent 侧不登记、不落成画布节点；无标记即普通用户附件。 */
export type AgentNativeAttachment = { name: string; type: string; dataUrl: string; nodeId?: string; kind?: string };
export type AgentNativeTurnInput = { prompt: string; userText?: string; baseUrl: string; apiKey: string; model: string; conversationId?: string; clientId?: string; projectId?: string; attachments?: AgentNativeAttachment[]; skillName?: string; contextLimit?: number };

/** 内置 Agent 回合：只提交 prompt 与站点模型配置，结果事件走现有 /events 通道（与 /agent/claude/turn 同款契约）。 */
export async function postNativeTurn(endpoint: string, token: string, input: AgentNativeTurnInput) {
    await fetchAgentJson(endpoint, token, "/agent/native/turn", jsonPost(input));
}

/** 中断进行中的内置 Agent 回合，结束信号仍走 bot_event 的 error/done 事件。 */
export async function interruptNativeTurn(endpoint: string, token: string, conversationId: string) {
    await fetchAgentJson(endpoint, token, "/agent/native/interrupt", jsonPost({ conversationId }));
}

/** kind 为内部标记："canvas-view" 表示面板自动截的画布视图截图（口径同 AgentNativeAttachment）；nodeId 标记该附件是某个画布节点的引用图（服务端据此只注记不重复落图）。 */
export type AgentClaudeAttachment = { name?: string; type?: string; dataUrl?: string; kind?: string; nodeId?: string };
export type AgentClaudeTurnInput = { prompt: string; conversationId?: string; resumeToken?: string; model?: string; clientId?: string; projectId?: string; attachments?: AgentClaudeAttachment[] };

/** Claude Code 回合：只提交 prompt（会话/模型/附件可选），服务端按 conversationId 自动续接 Claude 会话，结果事件走现有 /events 通道（与内置同款契约）。 */
export async function postClaudeTurn(endpoint: string, token: string, input: AgentClaudeTurnInput) {
    await fetchAgentJson(endpoint, token, "/agent/claude/turn", jsonPost(input));
}

/** 中断进行中的 Claude 回合（按会话 id 定位，不带时停当前回合），结束信号仍走 bot_event 的 error/done 事件。 */
export async function interruptClaudeTurn(endpoint: string, token: string, conversationId?: string) {
    await fetchAgentJson(endpoint, token, "/agent/claude/interrupt", jsonPost({ conversationId }));
}

export type AgentProviderTurnInput = { providerId: string; prompt: string; conversationId?: string; model?: string; attachments?: AgentClaudeAttachment[] };

/**
 * 通用 provider 回合：bespoke 三家（native/codex/claude）之外的运行时一律走这里，
 * 服务端按 providerId 分发到对应 provider；事件方言与 native/claude 同形（agent 字段 = providerId）。
 * 附件形状与 Claude 契约一致（name/type/dataUrl），是否随附由该 provider 的 capabilities.attachments 决定（面板侧把关）。
 */
export async function postProviderTurn(endpoint: string, token: string, input: AgentProviderTurnInput) {
    await fetchAgentJson(endpoint, token, "/agent/provider-turn", jsonPost(input));
}

/** 中断进行中的通用 provider 回合（按 providerId + 会话 id 定位），结束信号仍走 bot_event 的 error/done 事件。 */
export async function interruptProviderTurn(endpoint: string, token: string, input: { providerId: string; conversationId?: string }) {
    await fetchAgentJson(endpoint, token, "/agent/provider-interrupt", jsonPost(input));
}

/** 经本地 Agent 代拉渠道模型列表：浏览器直连模型服务被跨域/Cloudflare 挡住时的回退通道，返回该 Key 可见的全部模型 ID。 */
export async function fetchAgentModelList(endpoint: string, token: string, baseUrl: string, apiKey: string) {
    const data = await fetchAgentJson<{ ok?: boolean; models?: string[] }>(endpoint, token, "/agent/models/list", jsonPost({ baseUrl, apiKey }));
    return data.models || [];
}

export type AgentCostBucket = { turns: number; modelCalls: number; promptTokens: number | null; completionTokens: number | null; toolCalls: number; generationCalls: number };
export type AgentCostsResponse = { ok?: boolean; today?: AgentCostBucket; total?: AgentCostBucket };

/** 本地 Agent 的用量统计（今日与累计），供连接页自检卡片展示。 */
export function fetchAgentCosts(endpoint: string, token: string) {
    return fetchAgentJson<AgentCostsResponse>(endpoint, token, "/agent/costs");
}

export type AgentExternalGenerationResponse = { ok?: boolean; externalGeneration?: boolean };

/** 设置「外部客户端可生成」开关（POST /agent/config）：打开后，外部 MCP 客户端调用生成工具会直接消耗额度；关闭时只能读取和编辑画布。 */
export function setAgentExternalGeneration(endpoint: string, token: string, value: boolean) {
    return fetchAgentJson<AgentExternalGenerationResponse>(endpoint, token, "/agent/config", jsonPost({ externalGeneration: value }));
}

export type AgentNativeConversationSummary = { id: string; title: string; updatedAt: number; turns: number; model?: string };
export type AgentNativeDisplayMessage = { role: "user" | "assistant" | "tool" | "system"; text: string };

/** 内置 Agent 的历史会话列表（标题由首条消息派生，按最近更新倒序）。 */
export function fetchNativeConversations(endpoint: string, token: string) {
    return fetchAgentJson<{ ok?: boolean; conversations?: AgentNativeConversationSummary[] }>(endpoint, token, "/agent/native/conversations");
}

/** 读取一个历史会话的展示消息，用于恢复到面板继续对话。 */
export function fetchNativeConversation(endpoint: string, token: string, id: string) {
    return fetchAgentJson<{ ok?: boolean; display?: AgentNativeDisplayMessage[] }>(endpoint, token, `/agent/native/conversations/${encodeURIComponent(id)}`);
}

/** 删除一个内置 Agent 历史会话。 */
export async function deleteNativeConversation(endpoint: string, token: string, id: string) {
    await fetchAgentJson(endpoint, token, `/agent/native/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export type AgentNativeRewindResponse = { ok?: boolean; userText?: string; deleted?: boolean; turns?: number };
export type AgentNativeForkResponse = { ok?: boolean; id?: string; title?: string; turns?: number };

/** 回退内置 Agent 会话：删除第 toTurn 轮（按 user 消息计数，从 0 起）及之后的所有轮次，返回该轮的用户原文；deleted 表示会话已空被删。 */
export function rewindNativeConversation(endpoint: string, token: string, id: string, toTurn: number) {
    return fetchAgentJson<AgentNativeRewindResponse>(endpoint, token, `/agent/native/conversations/${encodeURIComponent(id)}/rewind`, jsonPost({ toTurn }));
}

/** 从第 toTurn 轮（含该轮）分叉内置 Agent 会话，返回新会话的 id 与标题。 */
export function forkNativeConversation(endpoint: string, token: string, id: string, toTurn: number) {
    return fetchAgentJson<AgentNativeForkResponse>(endpoint, token, `/agent/native/conversations/${encodeURIComponent(id)}/fork`, jsonPost({ toTurn }));
}

/** AG-1 批 2：计划卡的服务端调用面（与 agent 侧 registerPlanRoutes 同契约）。 */
export type AgentPlanRevisionInput = {
    removeIndexes?: number[];
    updates?: Array<{ index: number; action?: string; expectedOutput?: string; estimatedPaidCalls?: number }>;
    move?: { fromIndex: number; toIndex: number };
};
export type AgentPlanResponse = { ok?: boolean; plan?: Record<string, unknown>; error?: string };
export type AgentPlanVersionsResponse = { ok?: boolean; plan?: Record<string, unknown>; versions?: Array<Record<string, unknown>>; error?: string };

/** 读取计划最新版与全部版本摘要（历史留痕入口）。 */
export function fetchAgentPlan(endpoint: string, token: string, id: string) {
    return fetchAgentJson<AgentPlanVersionsResponse>(endpoint, token, `/agent/native/plans/${encodeURIComponent(id)}`);
}

/** 修订计划（删步/改步/改序）：服务端出新版并下发 plan.updated + plan.detail，返回新版计划。 */
export function reviseAgentPlan(endpoint: string, token: string, id: string, revision: AgentPlanRevisionInput) {
    return fetchAgentJson<AgentPlanResponse>(endpoint, token, `/agent/native/plans/${encodeURIComponent(id)}/revise`, jsonPost({ revision }));
}

/** 重试失败的计划：失败步回 pending、计划回 executing；非失败计划服务端回 409。 */
export function retryAgentPlan(endpoint: string, token: string, id: string) {
    return fetchAgentJson<AgentPlanResponse>(endpoint, token, `/agent/native/plans/${encodeURIComponent(id)}/retry`, jsonPost({}));
}

export type AgentProjectMemoryEntry = { label: string; content: string; updatedAt: number };
export type AgentProjectMemoryResponse = { ok?: boolean; projectId?: string; entries?: AgentProjectMemoryEntry[]; degraded?: boolean };

/** 读取某个画布项目的项目记忆（仅有效条目，按 label 唯一）；degraded 表示服务端记忆文件损坏、当前为临时模式。 */
export function fetchProjectMemory(endpoint: string, token: string, projectId: string) {
    return fetchAgentJson<AgentProjectMemoryResponse>(endpoint, token, `/agent/project-memory?projectId=${encodeURIComponent(projectId)}`);
}

/** 新增或覆盖一条项目记忆（按 label upsert），返回保存后的有效条目全量。 */
export function saveProjectMemoryEntry(endpoint: string, token: string, projectId: string, label: string, content: string) {
    return fetchAgentJson<AgentProjectMemoryResponse>(endpoint, token, "/agent/project-memory", jsonPost({ projectId, label, content }));
}

/** 把一条项目记忆标记失效（不物理删除，数据文件里仍可找回），返回失效后的有效条目全量。 */
export function invalidateProjectMemoryEntry(endpoint: string, token: string, projectId: string, label: string) {
    return fetchAgentJson<AgentProjectMemoryResponse>(endpoint, token, "/agent/project-memory/invalidate", jsonPost({ projectId, label }));
}

export async function acknowledgeCodexHistory(endpoint: string, token: string, threadId: string, turnIds: string[]) {
    await fetchAgentJson(endpoint, token, "/agent/codex/history/ack", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ threadId, turnIds }) });
}

export async function revealAgentLocalFile(endpoint: string, token: string, path: string) {
    await fetchAgentJson(endpoint, token, "/agent/local-file/reveal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) });
}

export function resolveAgentMessageAssetUrl(endpoint: string, token: string, value: string) {
    const match = AGENT_MESSAGE_ASSET_PATTERN.exec(value);
    if (!match) return value.startsWith("agent-asset:") ? "" : value;
    const baseUrl = endpoint.trim().replace(/\/$/, "");
    return baseUrl && token ? `${baseUrl}/agent/message-assets/${match[1]}/${match[2]}?token=${encodeURIComponent(token)}` : "";
}

export function fetchCodexSkills(endpoint: string, token: string, forceReload = false) {
    return fetchAgentJson<AgentSkillsResponse>(endpoint, token, `/agent/codex/skills${forceReload ? "?forceReload=1" : ""}`);
}

export function fetchCodexSkill(endpoint: string, token: string, name: string) {
    return fetchAgentJson<AgentSkillResponse>(endpoint, token, `/agent/codex/skills/${encodeURIComponent(name)}`);
}

export function createCodexSkill(endpoint: string, token: string, input: AgentSkillInput) {
    return fetchAgentJson<AgentSkillResponse>(endpoint, token, "/agent/codex/skills", jsonPost(input));
}

export function createCodexSkillDraft(endpoint: string, token: string, input: AgentSkillDraftInput) {
    return fetchAgentJson<AgentSkillDraftResponse>(endpoint, token, "/agent/codex/skills/draft", jsonPost(input));
}

export function updateCodexSkill(endpoint: string, token: string, name: string, input: AgentSkillInput) {
    return fetchAgentJson<AgentSkillResponse>(endpoint, token, `/agent/codex/skills/${encodeURIComponent(name)}`, jsonPost(input));
}

export function deleteCodexSkill(endpoint: string, token: string, name: string, expectedRevision: string) {
    return fetchAgentJson<{ ok?: boolean }>(endpoint, token, `/agent/codex/skills/${encodeURIComponent(name)}/delete`, jsonPost({ expectedRevision }));
}

export function setCodexSkillEnabled(endpoint: string, token: string, skill: Pick<AgentSkillSummary, "name" | "path">, enabled: boolean) {
    return fetchAgentJson<{ ok?: boolean }>(endpoint, token, `/agent/codex/skills/${encodeURIComponent(skill.name)}/enabled`, jsonPost({ ...skill, enabled }));
}

export async function fetchAgentJson<T>(endpoint: string, token: string, path: string, init?: RequestInit) {
    const url = `${endpoint}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
    const res = await fetch(url, init);
    const data = (await res.json().catch(() => ({}))) as T & { error?: string; msg?: string };
    if (!res.ok) throw new AgentApiError(res.status, data);
    return data;
}

/** 二进制版的 Agent 请求：成功返回 blob 与 content-type；失败按 JSON 错误体抛 AgentApiError（与 fetchAgentJson 同口径）。 */
export async function fetchAgentBinary(endpoint: string, token: string, path: string, init?: RequestInit) {
    const url = `${endpoint}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
    const res = await fetch(url, init);
    if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; msg?: string };
        throw new AgentApiError(res.status, data);
    }
    return { blob: await res.blob(), contentType: res.headers.get("content-type") || "" };
}

export async function discoverAgentConfig(endpoint: string) {
    try {
        const res = await fetch(`${endpoint}/config`);
        if (!res.ok) return null;
        const data = (await res.json()) as AgentConfigResponse;
        return data.ok ? data : null;
    } catch {
        return null;
    }
}

function jsonPost(body: unknown): RequestInit {
    return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}
