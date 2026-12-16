import { spawn } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";

import { answerPendingAsk, cancelPendingAsk, hasPendingAsk } from "../agent/asks.js";
import { interruptClaudeTurn } from "../agent/claude.js";
import { readCostSummary } from "../agent/cost-ledger.js";
import { interruptNativeTurn, isCodexAvailable, isNativeTurnActive, listUpstreamModels, resolveNativeApproval } from "../agent/native.js";
import { ImageProxyValidationError, parseImageEditRequest, parseImageGenerateRequest, proxyImageEdit, proxyImageGenerate } from "../agent/image-proxy.js";
import { MediaProxyUpstreamError, MediaProxyValidationError, parseAudioGetVoiceRequest, parseAudioSpeechRequest, parseAudioT2aRequest, parseChatCompletionsRequest, parseVideoRequest, proxyAudioGetVoice, proxyAudioSpeech, proxyAudioT2a, proxyChatCompletions, proxyVideoRequest } from "../agent/media-proxy.js";
import { agentErrorPayload, createTurnHandle, getProvider, type TurnHandle } from "../agent/host.js";
import { getDefaultNativeHistoryStore, toDisplayMessages } from "../agent/native-history.js";
import { archiveCodexThread, CodexSkillLookupError, configureCodexSkill, generateCodexSkillDraft, interruptCodexTurn, isRecoverableThreadError, listCodexModels, listCodexSkills, listCodexThreads, readCodexThread, resolveCodexApproval, resolveCodexSkill, resumeCodexThread, runCodexTurn, startCodexThread, summarizeCodexThread } from "../agent/codex.js";
import type { CodexReasoningEffort, CodexSkillSelector } from "../agent/codex-protocol.js";
import { messageMetadataStore } from "../agent/message-metadata.js";
import { getDefaultProjectMemoryStore } from "../agent/project-memory.js";
import { emitPlanEvents, getDefaultPlanStore, retryPlan, revisePlan, type PlanRevision, type PlanStore } from "../agent/plans.js";
import { bindNativeProviderDeps, listProviderDescriptors } from "../agent/providers.js";
import { botEventEnvelope, isLegacyTurnEventType } from "../agent/bot-events.js";
import { createCanvasMcpHttpHandler } from "./mcp-http.js";
import { CANVAS_VIEW_ATTACHMENT_KIND, type AgentAttachment, type AgentPermissionMode } from "../agent/types.js";
import { AGENT_PROTOCOL_VERSION, CanvasSession } from "../canvas/session.js";
import { DEFAULT_PORT, ensureSiteWorkspace, loadConfig, saveConfig, updateSiteWorkspace, type CanvasAgentConfig } from "../config.js";
import { logger } from "../utils/logger.js";
import { checkVersions } from "../version-check.js";
import { SkillStore, SkillStoreError } from "../skills/store.js";

/** 通用 provider 回合的在途句柄登记：key = providerId + conversationId，供 provider-interrupt 按 provider（可再按会话）定位停止。 */
const providerTurnHandles = new Map<string, Set<TurnHandle>>();

/**
 * 通用 provider 回合路由（qwen 起的新 provider 共用这一条，不再逐个加专属路由）：
 * POST /agent/provider-turn 经宿主注册表分发一轮对话，事件走既有 SSE 通道（agent 字段 = providerId）；
 * POST /agent/provider-interrupt 按 provider（可选 conversationId）停止在途回合，口径与 /agent/claude/interrupt 同款（有回合 200、无回合 409、未知 provider 404）。
 * 既有 /agent/claude/turn 等专属路由保持不动，面板老路径不回退。
 */
export function registerProviderTurnRoutes(app: express.Express, emit: (type: string, payload: unknown) => void) {
    app.post("/agent/provider-turn", (req, res) => {
        const providerId = String(req.body?.providerId || "").trim();
        const prompt = String(req.body?.prompt || "");
        if (!prompt.trim()) return res.status(400).json({ ok: false, code: "VALIDATION", error: "请输入任务内容" });
        const provider = providerId ? getProvider(providerId) : undefined;
        if (!provider) return res.status(404).json({ ok: false, error: `未知运行时：${providerId || "(未提供 providerId)"}` });
        const attachments = Array.isArray(req.body?.attachments) ? (req.body.attachments as AgentAttachment[]) : undefined;
        if (attachments?.length && !provider.capabilities().attachments) return res.status(400).json({ ok: false, code: "VALIDATION", error: `${provider.label} 不支持附件输入，请去掉附件后重试` });
        const conversationId = String(req.body?.conversationId || "").trim();
        const resumeToken = String(req.body?.resumeToken || "").trim() || undefined;
        const model = String(req.body?.model || "").trim() || undefined;
        const handle = createTurnHandle();
        const key = `${providerId}\0${conversationId}`;
        let handles = providerTurnHandles.get(key);
        if (!handles) {
            handles = new Set();
            providerTurnHandles.set(key, handles);
        }
        handles.add(handle);
        void provider
            .send({ conversationId, userText: prompt, resumeToken, model, attachments }, emit, handle)
            .finally(() => {
                handles.delete(handle);
                if (!handles.size && providerTurnHandles.get(key) === handles) providerTurnHandles.delete(key);
            });
        res.json({ ok: true });
    });
    app.post("/agent/provider-interrupt", (req, res) => {
        const providerId = String(req.body?.providerId || "").trim();
        const provider = providerId ? getProvider(providerId) : undefined;
        if (!provider) return res.status(404).json({ ok: false, error: `未知运行时：${providerId || "(未提供 providerId)"}` });
        const conversationId = String(req.body?.conversationId || "").trim();
        const targets: TurnHandle[] = [];
        for (const [key, handles] of providerTurnHandles) {
            const separator = key.indexOf("\0");
            if (key.slice(0, separator) !== providerId) continue;
            if (conversationId && key.slice(separator + 1) !== conversationId) continue;
            targets.push(...handles);
        }
        if (!targets.length) return res.status(409).json({ ok: false, error: "当前没有可停止的任务" });
        void Promise.all(targets.map((handle) => provider.stop(handle))).catch(() => {});
        res.json({ ok: true });
    });
}

/**
 * 计划卡路由（AG-1 批 2，web 计划卡的调用面；只动计划存储与事件，不碰代理路由与模型参数）：
 * GET /agent/native/plans/:id——最新版 + 全部版本摘要（步骤摘要，供历史留痕入口）；
 * POST /agent/native/plans/:id/revise——按 PlanRevision 出新版（删步/改步/改序），旧版留痕；
 * POST /agent/native/plans/:id/retry——失败计划重试（失败步回 pending、计划回 executing）。
 * 修订/重试成功后都经 emit 下发 plan.updated + plan.detail，面板实时刷新；执行中修订的版本切换
 * 仍由回合入口的步边界切换口径接管（plans.ts 的 switchPlanToLatest），这里不硬切正在跑的步。
 */
export function registerPlanRoutes(app: express.Express, emit: (type: string, payload: unknown) => void, store: PlanStore = getDefaultPlanStore()) {
    app.get("/agent/native/plans/:id", (req, res) => {
        const plan = store.get(req.params.id);
        if (!plan) return res.status(404).json({ ok: false, error: "计划不存在" });
        res.json({ ok: true, plan, versions: planVersionSummaries(store, plan.id) });
    });
    app.post("/agent/native/plans/:id/revise", (req, res) => {
        const plan = store.get(req.params.id);
        if (!plan) return res.status(404).json({ ok: false, error: "计划不存在" });
        const revision = parsePlanRevision(req.body?.revision);
        if (!revision) return res.status(400).json({ ok: false, error: "revision 须包含 removeIndexes、updates 或 move 其中至少一项" });
        let next;
        try {
            next = revisePlan(plan, revision);
        } catch (error) {
            return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : "修订失败" });
        }
        store.save(next);
        emitPlanEvents(emit, next);
        res.json({ ok: true, plan: next });
    });
    app.post("/agent/native/plans/:id/retry", (req, res) => {
        const plan = store.get(req.params.id);
        if (!plan) return res.status(404).json({ ok: false, error: "计划不存在" });
        if (plan.status !== "failed") return res.status(409).json({ ok: false, error: "只有失败的计划可以重试" });
        const next = retryPlan(store, plan.id)!;
        emitPlanEvents(emit, next);
        res.json({ ok: true, plan: next });
    });
}

function planVersionSummaries(store: PlanStore, planId: string) {
    return store.versions(planId).map((version) => ({
        version: version.version,
        title: version.title,
        status: version.status,
        updatedAt: version.updatedAt,
        steps: version.steps.map((step) => ({ index: step.index, action: step.action, expectedOutput: step.expectedOutput, estimatedPaidCalls: step.estimatedPaidCalls, status: step.status })),
    }));
}

function parsePlanRevision(value: unknown): PlanRevision | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const removeIndexes = Array.isArray(record.removeIndexes) ? record.removeIndexes.map(Number).filter((item) => Number.isInteger(item)) : undefined;
    const updates = Array.isArray(record.updates)
        ? record.updates.flatMap((item) => {
              if (!item || typeof item !== "object") return [];
              const entry = item as Record<string, unknown>;
              const index = Number(entry.index);
              if (!Number.isInteger(index)) return [];
              return [{ index, ...(typeof entry.action === "string" ? { action: entry.action } : {}), ...(typeof entry.expectedOutput === "string" ? { expectedOutput: entry.expectedOutput } : {}), ...(entry.estimatedPaidCalls !== undefined ? { estimatedPaidCalls: Number(entry.estimatedPaidCalls) } : {}) }];
          })
        : undefined;
    const moveRaw = record.move && typeof record.move === "object" ? (record.move as Record<string, unknown>) : undefined;
    const move = moveRaw && Number.isInteger(Number(moveRaw.fromIndex)) && Number.isInteger(Number(moveRaw.toIndex)) ? { fromIndex: Number(moveRaw.fromIndex), toIndex: Number(moveRaw.toIndex) } : undefined;
    if (!removeIndexes?.length && !updates?.length && !move) return null;
    return { ...(removeIndexes?.length ? { removeIndexes } : {}), ...(updates?.length ? { updates } : {}), ...(move ? { move } : {}) };
}

/** 启动仅监听本机的 Canvas Agent HTTP 服务。 */
export function startHttpServer() {
    const serverStartedAt = Date.now();
    const config = loadConfig(true);
    const port = Number(process.env.PORT) || Number(new URL(config.url).port) || DEFAULT_PORT;
    config.url = `http://127.0.0.1:${port}`;
    saveConfig(config);

    const initialWorkspace = ensureSiteWorkspace(config);
    const session = new CanvasSession(initialWorkspace.activeThreadId || "", undefined, undefined, { guardEnabled: config.canvasGuard !== false });
    const skillStore = new SkillStore(initialWorkspace.workspacePath);
    // 内置 Agent 的会话级依赖在启动时绑给 native provider；逐轮变化的模型配置随请求经 TurnRequest.modelConfig 传入。
    bindNativeProviderDeps({
        callTool: (name, input) => session.callTool(name, input),
        setTurnContext: (context) => session.setTurnContext(context),
        setTurnBaseVersion: (version) => session.setTurnBaseVersion(version),
        getCanvasSnapshot: () => session.currentCanvasSnapshot(),
        workspacePath: initialWorkspace.workspacePath,
    });
    /** 将 Agent 事件广播到所属线程或全部网页。 */
    const emit = (type: string, payload: unknown) => {
        const value = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : { value: payload };
        if (type === "skills_changed") {
            session.emitAll(type, value);
            return;
        }
        if (type === "agent_bootstrap" && value.phase === "preheat") {
            if (value.type === "mcp.startup") session.updateConversationMcp(String(value.name || ""), startupStatus(value.status), String(value.error || "") || null, String(value.failureReason || "") || null);
            if (value.type === "mcp.complete") session.completeConversationMcpInventory(mcpInventory(value.services));
        }
        const scope = session.codexBusy ? session.codexEventScope : { threadId: "", turnId: "", sourceClientId: "" };
        const threadId = String(value.threadId || value.thread_id || scope.threadId || ensureSiteWorkspace(config).activeThreadId || "");
        const turnId = String(value.turnId || value.turn_id || scope.turnId || "");
        const sourceClientId = String(value.sourceClientId || scope.sourceClientId || "");
        const data = {
            ...value,
            ...(threadId ? { threadId, thread_id: threadId } : {}),
            ...(turnId ? { turnId, turn_id: turnId } : {}),
            ...(sourceClientId ? { sourceClientId } : {}),
        };
        session.trackCodexEvent(type, data);
        // F2：回合方言在 host 边界统一翻译为 BotEvent 信封（SSE 类型 bot_event），面板只消费统一协议；控制面事件（codex_approval/agent_ask 等）保持原样。
        if (isLegacyTurnEventType(type)) {
            const envelope = botEventEnvelope(type, data);
            if (envelope) {
                threadId ? session.emitThread("bot_event", threadId, envelope as unknown as Record<string, unknown>) : session.emitAll("bot_event", envelope as unknown as Record<string, unknown>);
                return;
            }
        }
        threadId ? session.emitThread(type, threadId, data) : session.emitAll(type, data);
    };
    /** 保存并广播当前站点工作空间的活跃线程。 */
    const setActiveThread = (activeThreadId: string, payload: Record<string, unknown> = {}, preserveConversation = false) => {
        const workspace = updateSiteWorkspace(config, { activeThreadId: activeThreadId || undefined });
        if (!preserveConversation) session.activateConversation(activeThreadId, String(payload.sourceClientId || "") || undefined);
        if (!session.codexBusy && session.codexThreadId !== activeThreadId) session.setCodexState({ threadId: activeThreadId, turnId: "" });
        session.emitThread("workspace_changed", activeThreadId, { ...payload, activeThreadId, conversation: session.conversationStateSnapshot });
        return workspace;
    };
    let draftThreadStart: ReturnType<typeof startCodexThread> | null = null;
    let skillDraftRunning = false;
    const prepareDraftThread = (clientId: string, permission: AgentPermissionMode) => {
        if (draftThreadStart) return draftThreadStart;
        const workspace = ensureSiteWorkspace(config);
        let prepared!: ReturnType<typeof startCodexThread>;
        prepared = (async () => {
            emit("agent_bootstrap", { type: "codex.preparing", sourceClientId: clientId });
            try {
                const thread = await startCodexThread(emit, workspace.workspacePath, permission, true);
                if (draftThreadStart !== prepared) return thread;
                const threadId = String((thread as Record<string, unknown>).id || "");
                if (threadId && !ensureSiteWorkspace(config).activeThreadId) {
                    session.completeConversationPreparation(threadId);
                    setActiveThread(threadId, { emptyThread: true, draftThread: true, sourceClientId: clientId }, true);
                }
                return thread;
            } catch (error) {
                if (draftThreadStart === prepared) {
                    const text = error instanceof Error ? error.message : String(error);
                    session.failConversationPreparation(text);
                    emit("agent_bootstrap", { type: "codex.prepare_failed", sourceClientId: clientId, error: text });
                }
                throw error;
            } finally {
                if (draftThreadStart === prepared) draftThreadStart = null;
            }
        })();
        draftThreadStart = prepared;
        return prepared;
    };
    /** 恢复已有线程并等待完整 MCP 清单，供启动恢复和手动切换共用。 */
    const prepareExistingThread = async (threadId: string, clientId = "", permission: AgentPermissionMode = "request") => {
        const workspace = ensureSiteWorkspace(config);
        session.beginConversation({ conversationId: threadId, threadId, sourceClientId: clientId || undefined });
        emit("agent_bootstrap", { type: "codex.preparing", threadId, sourceClientId: clientId || undefined });
        const result = await resumeCodexThread(emit, threadId, workspace.workspacePath, permission, true);
        session.completeConversationPreparation(threadId);
        return result;
    };
    const failPreparedConversation = (error: unknown, threadId: string, clientId = "") => {
        const text = error instanceof Error ? error.message : String(error);
        session.failConversationPreparation(text);
        emit("agent_bootstrap", { type: "codex.prepare_failed", threadId, sourceClientId: clientId || undefined, error: text });
    };
    const app = express();
    app.disable("x-powered-by");
    app.use(express.json({ limit: "30mb" }));
    app.use((req, res, next) => {
        if (!logger.enabled) return next();
        const startedAt = Date.now();
        const url = requestUrl(req, config);
        res.on("finish", () => {
            if (req.method === "OPTIONS" || (res.statusCode < 400 && ["/health", "/canvas/state", "/canvas/activate"].includes(url.pathname))) return;
            logger.debug(`HTTP ${req.method} ${url.pathname}`, { status: res.statusCode, durationMs: Date.now() - startedAt });
        });
        next();
    });
    app.use((req, res, next) => {
        const url = requestUrl(req, config);
        if (!setCors(req, res, url, config)) return void res.status(403).json({ ok: false, error: "origin not allowed" });
        if (req.method === "OPTIONS") return void res.json({});
        next();
    });
    app.get("/health", (_req, res) => res.json(session.health()));
    app.get("/config", (_req, res) => res.json({ ok: true, protocolVersion: AGENT_PROTOCOL_VERSION, url: config.url, hasToken: true }));
    app.use((req, res, next) => {
        if (validToken(req, requestUrl(req, config), config.token)) return next();
        res.status(401).json({ ok: false, error: "invalid token" });
    });
    app.get("/events", (req, res) => {
        session.openEvents(requestUrl(req, config), res, ensureSiteWorkspace(config).activeThreadId || "");
    });
    app.post("/canvas/state", (req, res) => {
        session.updateState(req.body, String(req.query.clientId || "") || undefined);
        res.json({ ok: true });
    });
    app.post("/canvas/activate", (req, res) => {
        session.activateClient(String(req.query.clientId || ""));
        res.json({ ok: true });
    });
    app.post("/canvas/result", (req, res) => {
        const ok = session.resolveResult(String(req.query.clientId || ""), req.body);
        res.status(ok ? 200 : 409).json({ ok });
    });
    app.get("/agent/attachments/:attachmentId", route(async (req, res) => {
        const attachment = session.getTurnAttachment(String(req.query.clientId || ""), routeParam(req.params.attachmentId));
        const data = attachment.dataUrl.split(",", 2)[1];
        if (!data) throw new Error("图片附件内容无效");
        res.setHeader("Cache-Control", "no-store");
        res.type(attachment.type).send(Buffer.from(data, "base64"));
    }));
    app.get("/agent/message-assets/:messageKey/:assetFile", route(async (req, res) => {
        const asset = await messageMetadataStore.readAsset(routeParam(req.params.messageKey), routeParam(req.params.assetFile));
        if (!asset) return void res.status(404).json({ ok: false, error: "message asset not found" });
        res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
        res.type(asset.contentType).send(asset.data);
    }));
    app.post("/agent/local-file/reveal", route(async (req, res) => {
        const filePath = String(req.body?.path || "");
        if (!path.isAbsolute(filePath)) return res.status(400).json({ ok: false, error: "文件路径必须是绝对路径" });
        const file = await stat(filePath);
        await revealLocalFile(filePath, file.isDirectory());
        res.json({ ok: true });
    }));
    app.post("/agent/local-image", route(async (req, res) => {
        const filePath = String(req.body?.path || "");
        if (!path.isAbsolute(filePath) || !/\.(?:avif|gif|jpe?g|png|webp)$/i.test(filePath)) return res.status(400).json({ ok: false, error: "图片路径无效" });
        const file = await stat(filePath);
        if (!file.isFile()) return res.status(400).json({ ok: false, error: "图片文件无效" });
        res.setHeader("Cache-Control", "no-store");
        res.type(path.extname(filePath)).send(await readFile(filePath));
    }));
    app.post("/api/tools", route(async (req, res) => res.json({ ok: true, result: await session.callTool(req.body?.name, req.body?.input || {}) })));
    // F5：MCP-over-HTTP 桥（供 Hermes SSH 远程模式经反向隧道回连工具面）；在本行之前已过 token 中间件，鉴权与 /api/tools 同套。
    app.all("/mcp", createCanvasMcpHttpHandler(() => config));
    app.get("/agent/codex/workspace", (_req, res) => {
        const workspace = ensureSiteWorkspace(config);
        res.json({ ok: true, workspace, conversation: session.conversationStateSnapshot });
    });
    app.get("/agent/codex/models", route(async (_req, res) => res.json({ ok: true, ...(await listCodexModels(emit)) })));
    app.get("/agent/codex/skills", route(async (req, res) => {
        const workspace = ensureSiteWorkspace(config);
        const result = await listCodexSkills(emit, workspace.workspacePath, String(req.query.forceReload || "") === "1");
        res.json({ ok: true, data: result.skills.map((skill) => ({ ...skill, managed: skillStore.isManagedPath(skill.path) })), errors: result.errors });
    }));
    app.post("/agent/codex/skills/draft", codexMutation(async (req, res) => {
        const workspace = ensureSiteWorkspace(config);
        const source = String(req.body?.source || "");
        if (source !== "conversation" && source !== "canvas") return res.status(400).json({ ok: false, error: "Skill 草稿来源无效" });
        const clientId = String(req.body?.clientId || "");
        if (!clientId || !session.hasClient(clientId)) return res.status(409).json({ ok: false, error: "发起提炼的网页已断开，请重新连接后再试" });
        const model = String(req.body?.model || "") || undefined;
        const effort = reasoningEffort(req.body?.effort);
        const previousCodexState = session.codexStateSnapshot;
        skillDraftRunning = true;
        try {
            if (source === "conversation") {
                const threadId = String(req.body?.threadId || "");
                if (!threadId) return res.status(409).json({ ok: false, error: "当前没有可提炼的对话" });
                if (threadId !== (workspace.activeThreadId || "")) return res.status(409).json({ ok: false, error: "当前对话已在其他页面切换，请同步后重试" });
                const history = await readCodexThread(emit, threadId, workspace.workspacePath);
                if (!history.messages.some((message) => message.role === "user" && message.turnId)) return res.status(409).json({ ok: false, error: "当前对话还没有可提炼的已完成内容" });
                session.setCodexState({ busy: true, threadId, turnId: "" }, { preserveReplay: true });
                const data = await generateCodexSkillDraft(emit, workspace.workspacePath, { source, threadId, model, effort });
                if (!session.hasClient(clientId)) return res.status(409).json({ ok: false, error: "发起提炼的网页已断开，请重新连接后再试" });
                return res.json({ ok: true, data });
            }
            const snapshot = session.canvasStateForClient(clientId);
            if (!snapshot || (snapshot as Record<string, unknown>).hasCanvas === false) return res.status(409).json({ ok: false, error: "当前页面没有可提炼的画布" });
            session.setCodexState({ busy: true, threadId: workspace.activeThreadId || "", turnId: "" }, { preserveReplay: true });
            const data = await generateCodexSkillDraft(emit, workspace.workspacePath, { source, snapshot, model, effort });
            if (!session.hasClient(clientId)) return res.status(409).json({ ok: false, error: "发起提炼的网页已断开，请重新连接后再试" });
            return res.json({ ok: true, data });
        } finally {
            skillDraftRunning = false;
            session.setCodexState(previousCodexState, { preserveReplay: true });
        }
    }));
    app.get("/agent/codex/skills/:name", route(async (req, res) => {
        res.json({ ok: true, data: await skillStore.get(routeParam(req.params.name)) });
    }));
    app.post("/agent/codex/skills", codexMutation(async (req, res) => {
        const data = await skillStore.create(req.body);
        session.emitAll("skills_changed", { forceReload: true });
        res.status(201).json({ ok: true, data });
    }));
    app.post("/agent/codex/skills/:name/enabled", codexMutation(async (req, res) => {
        if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ ok: false, error: "Skill 启用状态无效" });
        const workspace = ensureSiteWorkspace(config);
        const selector = skillSelector(req.body);
        if (selector.name !== routeParam(req.params.name)) return res.status(400).json({ ok: false, error: "Skill 选择无效" });
        const data = await configureCodexSkill(emit, workspace.workspacePath, selector, req.body.enabled);
        session.emitAll("skills_changed", { forceReload: true });
        res.json({ ok: true, data });
    }));
    app.post("/agent/codex/skills/:name/delete", codexMutation(async (req, res) => {
        await skillStore.delete(routeParam(req.params.name), String(req.body?.expectedRevision || ""));
        session.emitAll("skills_changed", { forceReload: true });
        res.json({ ok: true });
    }));
    app.post("/agent/codex/skills/:name", codexMutation(async (req, res) => {
        const data = await skillStore.update(routeParam(req.params.name), req.body);
        session.emitAll("skills_changed", { forceReload: true });
        res.json({ ok: true, data });
    }));
    app.get("/agent/codex/threads", route(async (req, res) => {
        const workspace = ensureSiteWorkspace(config);
        const result = await listCodexThreads(emit, { cwd: workspace.workspacePath, searchTerm: String(req.query.searchTerm || "") });
        res.json({ ok: true, workspace, conversation: session.conversationStateSnapshot, ...result });
    }));
    app.post("/agent/codex/threads/new", codexMutation(async (req, res) => {
        const clientId = String(req.body?.clientId || "");
        session.beginConversation({ sourceClientId: clientId });
        setActiveThread("", { emptyThread: true, draftThread: true, sourceClientId: clientId }, true);
        const thread = await prepareDraftThread(clientId, permissionMode(req.body?.permissionMode));
        res.json({ ok: true, workspace: ensureSiteWorkspace(config), conversation: session.conversationStateSnapshot, thread: summarizeCodexThread(thread), messages: [] });
    }));
    app.post("/agent/codex/threads/reset", codexMutation(async (req, res) => {
        const clientId = String(req.body?.clientId || "");
        session.beginConversation({ sourceClientId: clientId });
        setActiveThread("", { emptyThread: true, draftThread: true, sourceClientId: clientId }, true);
        await prepareDraftThread(clientId, permissionMode(req.body?.permissionMode));
        res.json({ ok: true, workspace: ensureSiteWorkspace(config), conversation: session.conversationStateSnapshot });
    }));
    app.get("/agent/codex/threads/:threadId", route(async (req, res) => {
        const workspace = ensureSiteWorkspace(config);
        const threadId = routeParam(req.params.threadId);
        res.json({ ok: true, workspace, conversation: session.conversationStateSnapshot, ...(await readCodexThread(emit, threadId, workspace.workspacePath)) });
    }));
    app.post("/agent/codex/history/ack", (req, res) => {
        const threadId = String(req.body?.threadId || "");
        const turnIds = Array.isArray(req.body?.turnIds) ? req.body.turnIds.map(String) : [];
        session.acknowledgeCodexHistory(threadId, turnIds);
        res.json({ ok: true });
    });
    app.post("/agent/codex/threads/:threadId/resume", codexMutation(async (req, res) => {
        const threadId = routeParam(req.params.threadId);
        const clientId = String(req.body?.clientId || "");
        try {
            const result = await prepareExistingThread(threadId, clientId, permissionMode(req.body?.permissionMode));
            const nextWorkspace = setActiveThread(threadId, { sourceClientId: clientId }, true);
            res.json({ ok: true, workspace: nextWorkspace, conversation: session.conversationStateSnapshot, ...result });
        } catch (error) {
            failPreparedConversation(error, threadId, clientId);
            throw error;
        }
    }));
    app.post("/agent/codex/threads/:threadId/delete", codexMutation(async (req, res) => {
        const workspace = ensureSiteWorkspace(config);
        const threadId = routeParam(req.params.threadId);
        await archiveCodexThread(emit, threadId, workspace.workspacePath);
        const nextWorkspace = setActiveThread(workspace.activeThreadId === threadId ? "" : workspace.activeThreadId || "", { sourceClientId: String(req.body?.clientId || "") });
        res.json({ ok: true, workspace: nextWorkspace, conversation: session.conversationStateSnapshot });
    }));
    app.post("/agent/codex/turn", codexMutation(async (req, res) => {
        const attachments = Array.isArray(req.body?.attachments) ? (req.body.attachments as AgentAttachment[]) : [];
        const workspace = ensureSiteWorkspace(config);
        const prompt = String(req.body?.prompt || "");
        if (!prompt.trim()) return res.status(400).json({ ok: false, error: "请输入任务内容" });
        const clientId = String(req.body?.clientId || "");
        if (!clientId || !session.hasClient(clientId)) return res.status(409).json({ ok: false, error: "发起任务的网页已断开，请重新连接后再试" });
        const requestedThreadId = String(req.body?.threadId || "");
        const activeThreadId = workspace.activeThreadId || "";
        const conversation = session.conversationStateSnapshot;
        const requestedConversationId = String(req.body?.conversationId || "");
        const expectedRevision = Number(req.body?.expectedRevision || 0);
        if (requestedThreadId !== activeThreadId || conversation.threadId !== activeThreadId || (requestedConversationId && requestedConversationId !== conversation.conversationId) || (expectedRevision && expectedRevision !== conversation.revision)) {
            return res.status(409).json({ ok: false, code: "CONVERSATION_STALE", error: "当前会话已切换，已同步最新状态，请确认后重试", state: conversation });
        }
        if (!activeThreadId || !["ready", "warning"].includes(conversation.status)) {
            return res.status(409).json({ ok: false, code: "CONVERSATION_NOT_READY", error: "Codex 对话仍在初始化，请等待 MCP 加载完成", state: conversation });
        }
        const model = String(req.body?.model || "") || undefined;
        const effort = reasoningEffort(req.body?.effort);
        const skill = req.body?.skill === undefined ? undefined : await resolveCodexSkill(emit, workspace.workspacePath, skillSelector(req.body.skill), true);
        const messageId = String(req.body?.messageId || Date.now());
        const messageText = String(req.body?.messageText || prompt || `发送了 ${attachments.length} 张图片`);
        const messageMetadata = await messageMetadataStore.recordPending(messageId, req.body?.messageMetadata);
        let threadId = activeThreadId;
        logger.info("Codex turn accepted", { threadId: req.body?.threadId, model: model || "default", reasoningEffort: effort || "default", promptLength: prompt.length, attachmentCount: attachments.length });
        session.bindClient(clientId);
        session.markConversationRunning(threadId);
        session.setCodexState({ busy: true, threadId, turnId: "" });
        try {
            let turnId = "";
            const attachmentRefs = session.setTurnAttachments(clientId, attachments);
            session.emitThread("chat_message", threadId, {
                sourceClientId: clientId,
                message: { id: `${threadId}:pending:synthetic:user`, itemId: "synthetic:user", clientMessageId: messageId, threadId, turnId: "", role: "user", text: messageText, ...messageMetadata },
            });
            let chatTurnId = "";
            /** 将包装层日志和兜底错误固定广播到当前 turn。 */
            const lifecycleEmit = (type: string, payload: unknown) => {
                const value = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : { value: payload };
                const eventThreadId = String(value.threadId || value.thread_id || threadId);
                const eventTurnId = String(value.turnId || value.turn_id || turnId);
                const sourceClientId = String(value.sourceClientId || clientId);
                const data = {
                    ...value,
                    threadId: eventThreadId,
                    thread_id: eventThreadId,
                    ...(eventTurnId ? { turnId: eventTurnId, turn_id: eventTurnId } : {}),
                    ...(sourceClientId ? { sourceClientId } : {}),
                };
                // F2：Codex 专用路由的回合事件同样在边界翻译为统一 BotEvent 信封。
                if (isLegacyTurnEventType(type)) {
                    const envelope = botEventEnvelope(type, data);
                    if (envelope) {
                        session.emitThread("bot_event", eventThreadId, envelope as unknown as Record<string, unknown>);
                        return;
                    }
                }
                session.emitThread(type, eventThreadId, data);
            };
            // F4：附件预落（上传图先落成画布节点、引用图只注记）替代原先的自助落图说明；项目记忆经 projectId 在回合组装处前缀注入。
            const projectId = String(req.body?.projectId || "").trim() || undefined;
            const effectivePrompt = await attachmentContextWithPreland(session, prompt, attachmentRefs);
            void runCodexTurn(effectivePrompt, lifecycleEmit, attachments, {
                threadId,
                cwd: workspace.workspacePath,
                permissionMode: permissionMode(req.body?.permissionMode),
                model,
                effort,
                ...(projectId ? { projectId } : {}),
                ...(skill ? { skill: { name: skill.name, path: skill.path } } : {}),
                messageText,
                appEmit: emit,
                onStart: () => session.bindClient(clientId),
                onThread: (actualThreadId) => {
                    const threadChanged = actualThreadId !== threadId;
                    void messageMetadataStore.bindThread(messageId, actualThreadId).catch((error) => logger.warn("Failed to bind message metadata to thread", { clientMessageId: messageId, threadId: actualThreadId, error }));
                    if (actualThreadId !== threadId) {
                        threadId = actualThreadId;
                        setActiveThread(threadId, { emptyThread: true, sourceClientId: clientId });
                    }
                    session.markConversationRunning(threadId);
                    session.setCodexState({ busy: true, threadId, turnId: "" });
                    if (threadChanged) {
                        session.emitThread("chat_message", threadId, {
                            sourceClientId: clientId,
                            message: { id: `${threadId}:pending:synthetic:user`, itemId: "synthetic:user", clientMessageId: messageId, threadId, turnId: "", role: "user", text: messageText, ...messageMetadata },
                        });
                    }
                },
                onTurn: (actualTurnId) => {
                    turnId = actualTurnId;
                    void messageMetadataStore.bindTurn(messageId, threadId, turnId).catch((error) => logger.warn("Failed to bind message metadata to turn", { clientMessageId: messageId, threadId, turnId, error }));
                    if (chatTurnId !== turnId) {
                        chatTurnId = turnId;
                        session.emitThread("chat_message", threadId, {
                            turnId,
                            sourceClientId: clientId,
                            message: { id: `${threadId}:${turnId}:synthetic:user`, itemId: "synthetic:user", clientMessageId: messageId, threadId, turnId, role: "user", text: messageText, ...messageMetadata },
                        });
                    }
                    logger.info("Codex turn started", { threadId, turnId, model: model || "default", reasoningEffort: effort || "default" });
                    session.setCodexState({ busy: true, threadId, turnId });
                },
                onFinish: () => {
                    logger.info("Codex turn finished", { threadId, turnId });
                    if (!turnId) void messageMetadataStore.remove(messageId, threadId).catch((error) => logger.warn("Failed to remove unbound message metadata", { clientMessageId: messageId, error }));
                    session.clearTurnAttachments(clientId);
                    if (clientId) session.releaseClient(clientId);
                    session.setCodexState({ busy: false, threadId, turnId });
                    session.finishConversationRun(threadId);
                },
            });
            res.json({ ok: true, threadId });
        } catch (error) {
            await messageMetadataStore.remove(messageId, threadId).catch((metadataError) => logger.warn("Failed to remove rejected message metadata", { clientMessageId: messageId, error: metadataError }));
            session.releaseClient(clientId);
            session.setCodexState({ busy: false, threadId, turnId: "" });
            session.finishConversationRun(threadId);
            throw error;
        }
    }));

    /** 将 Codex 写操作串行化，避免多窗口在异步请求期间交叉修改会话。 */
    function codexMutation(handler: (req: Request, res: Response) => unknown | Promise<unknown>) {
        return route(async (req, res) => {
            if (!session.beginCodexMutation()) return res.status(409).json({ ok: false, code: "CONVERSATION_BUSY", error: "Codex 正在运行或正在切换会话，请稍后重试", state: session.conversationStateSnapshot });
            try {
                return await handler(req, res);
            } finally {
                session.endCodexMutation();
            }
        });
    }
    app.post("/agent/codex/approval", route(async (req, res) => {
        const decision = String(req.body?.decision || "");
        if (!["accept", "acceptForSession", "decline", "cancel"].includes(decision)) return res.status(400).json({ ok: false, error: "无效的审批决定" });
        const ok = (await resolveCodexApproval(String(req.body?.requestId || ""), decision)) || resolveNativeApproval(String(req.body?.requestId || ""), decision);
        res.status(ok ? 200 : 409).json({ ok, ...(ok ? {} : { error: "审批请求已失效" }) });
    }));
    app.post("/agent/codex/interrupt", route(async (req, res) => {
        const ok = await interruptCodexTurn(skillDraftRunning ? undefined : String(req.body?.threadId || ""));
        res.status(ok ? 200 : 409).json({ ok, ...(ok ? {} : { error: "当前没有可停止的任务" }) });
    }));
    // ask_user 提问卡的应答入口：body 带 cancel:true 表示用户跳过；否则按 spec 校验应答，
    // 非法应答回 400 且 pending 保留（卡片不收、用户可改后重交）；提问已收尾（已答/已跳过/已超时）回 409。
    app.post("/agent/asks/:id/answer", (req, res) => {
        const askId = routeParam(req.params.id);
        if (!hasPendingAsk(askId)) return res.status(409).json({ ok: false, error: "提问已失效（已作答、已跳过或已超时）" });
        if (req.body?.cancel === true) {
            cancelPendingAsk(askId);
            return res.json({ ok: true });
        }
        try {
            answerPendingAsk(askId, req.body ?? {});
            res.json({ ok: true });
        } catch (error) {
            res.status(400).json({ ok: false, error: error instanceof Error ? error.message : "应答不合法" });
        }
    });
    app.post("/agent/claude/turn", (req, res) => {
        const prompt = String(req.body?.prompt || "");
        if (!prompt.trim()) return res.status(400).json({ ok: false, error: "请输入任务内容" });
        const conversationId = String(req.body?.conversationId || "").trim();
        const resumeToken = String(req.body?.resumeToken || "").trim() || undefined;
        const model = String(req.body?.model || "").trim() || undefined;
        const projectId = String(req.body?.projectId || "").trim() || undefined;
        const attachments = Array.isArray(req.body?.attachments) ? (req.body.attachments as AgentAttachment[]) : undefined;
        // 经宿主注册表取 claude provider 执行本轮；响应形状与此前直调时一致（{ok:true}，结果走事件流）。
        const claudeProvider = getProvider("claude");
        if (!claudeProvider) {
            emit("agent_error", agentErrorPayload("Claude 运行时未注册", "INTERNAL"));
            emit("agent_done", { agent: "claude", code: 1 });
            return res.json({ ok: true });
        }
        void (async () => {
            // F4：附件登记 + 预落（与 native/codex 同口径）：定不下发起网页时不登记、不预落，图片仍随回合作为多模态内容发给模型；
            // 项目记忆经 projectId 在 claude 组装处进 --append-system-prompt。
            let registeredClientId = "";
            let effectivePrompt = prompt;
            if (attachments?.length) {
                registeredClientId = resolveTurnClientId(session, String(req.body?.clientId || ""));
                if (registeredClientId) {
                    session.bindClient(registeredClientId);
                    const registered = session.setTurnAttachments(registeredClientId, attachments);
                    // refs 与附件里的图片子集保序对应（与 native 路由同款对齐）：把面板带来的 nodeId 回填，引用图才不会被误当上传图重复落图。
                    const imageAttachments = attachments.filter((item) => typeof item.dataUrl === "string" && item.dataUrl.startsWith("data:image/"));
                    const refs = registered.map((ref, index) => {
                        const nodeId = (imageAttachments[index] as AgentAttachment & { nodeId?: unknown })?.nodeId;
                        return { ...ref, ...(typeof nodeId === "string" && nodeId ? { nodeId } : {}) };
                    });
                    effectivePrompt = await attachmentContextWithPreland(session, prompt, refs);
                }
            }
            try {
                await claudeProvider.send({ conversationId, userText: effectivePrompt, resumeToken, model, attachments, ...(projectId ? { projectId } : {}) }, emit, createTurnHandle());
            } finally {
                if (registeredClientId) {
                    session.clearTurnAttachments(registeredClientId);
                    session.releaseClient(registeredClientId);
                }
            }
        })();
        res.json({ ok: true });
    });
    app.post("/agent/claude/interrupt", (req, res) => {
        const ok = interruptClaudeTurn(String(req.body?.conversationId || "").trim() || undefined);
        res.status(ok ? 200 : 409).json({ ok, ...(ok ? {} : { error: "当前没有可停止的任务" }) });
    });
    // 通用 provider 回合路由：qwen 起的新 provider 统一走这一条分发/中断，不再逐个加专属路由。
    registerProviderTurnRoutes(app, emit);
    // 计划卡路由（AG-1 批 2）：修订/历史/重试，见 registerPlanRoutes。
    registerPlanRoutes(app, emit);
    app.post("/agent/native/turn", (req, res) => {
        const prompt = String(req.body?.prompt || "");
        const baseUrl = String(req.body?.baseUrl || "").trim();
        const apiKey = String(req.body?.apiKey || "");
        const model = String(req.body?.model || "").trim();
        if (!prompt.trim()) return res.status(400).json({ ok: false, error: "请输入任务内容" });
        if (!baseUrl || !apiKey || !model) return res.status(400).json({ ok: false, error: "缺少模型配置：需要填写模型服务地址（baseUrl）、API Key 和模型名称（model）" });
        const conversationId = String(req.body?.conversationId || "").trim() || undefined;
        const projectId = String(req.body?.projectId || "").trim() || undefined;
        const skillName = String(req.body?.skillName || "").trim() || undefined;
        // 用户原话（面板未包装的原文）：prompt 是组装后的完整提示词，意图分类/指代消解按原话判读（AG-1 验收实锤）。
        const rawUserText = String(req.body?.userText || "").trim() || undefined;
        const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : undefined;
        const contextLimit = Number(req.body?.contextLimit) > 0 ? Number(req.body.contextLimit) : undefined;
        // 附件注册表补接（与 Codex 路径一致）：先把本轮附件登记到发起网页名下，工具才能按 id 落图。
        // client 解析顺序：body 带来的 clientId 且仍连接 → 用它；否则恰好只有一个已连接网页时用那个；都定不下来就不登记（图仍作为多模态内容发给模型）。
        const bodyAttachments = (attachments ?? []) as Array<Record<string, unknown>>;
        let registeredClientId = "";
        let attachmentRefs: Array<{ id: string; name: string; nodeId?: string; kind?: string }> = [];
        if (bodyAttachments.length) {
            const requestedClientId = String(req.body?.clientId || "");
            if (requestedClientId && session.hasClient(requestedClientId)) registeredClientId = requestedClientId;
            else {
                const connected = session.connectedClientIds();
                if (connected.length === 1) registeredClientId = connected[0];
            }
            if (registeredClientId) {
                session.bindClient(registeredClientId);
                const refs = session.setTurnAttachments(registeredClientId, bodyAttachments as AgentAttachment[]);
                // refs 与附件里的图片子集保序对应（setTurnAttachments 只跳过非图片），按这个子集对齐 nodeId。
                const imageAttachments = bodyAttachments.filter((item) => typeof item.dataUrl === "string" && item.dataUrl.startsWith("data:image/"));
                attachmentRefs = refs.map((ref, index) => {
                    const nodeId = imageAttachments[index]?.nodeId;
                    return { id: ref.id, name: ref.name, ...(typeof nodeId === "string" && nodeId ? { nodeId } : {}), ...(ref.kind ? { kind: ref.kind } : {}) };
                });
            } else {
                logger.warn("Native turn attachments were not registered: no resolvable client", { attachmentCount: bodyAttachments.length });
            }
        }
        const effectivePrompt = attachmentRefs.length ? withAttachmentContext(prompt, attachmentRefs) : prompt;
        // 经宿主注册表取 native provider 执行本轮；请求/响应形状与此前直调 runNativeTurn 时一致。
        const nativeProvider = getProvider("native");
        const turnPromise = nativeProvider
            ? nativeProvider.send({ conversationId: conversationId || "", userText: effectivePrompt, ...(rawUserText ? { rawUserText } : {}), model, modelConfig: { baseUrl, apiKey, model }, projectId, skillName, attachments, contextLimit, ...(attachmentRefs.length ? { attachmentRefs } : {}) }, emit, createTurnHandle())
            : Promise.resolve().then(() => {
                  emit("agent_error", agentErrorPayload("内置 Agent 运行时未注册", "INTERNAL"));
                  emit("agent_done", { agent: "native", code: 1 });
              });
        if (registeredClientId) {
            void turnPromise.finally(() => {
                session.clearTurnAttachments(registeredClientId);
                session.releaseClient(registeredClientId);
            });
        } else {
            void turnPromise;
        }
        res.json({ ok: true });
    });
    /** 面板拉取渠道模型列表的代拉通道：浏览器直连模型服务常被跨域/Cloudflare 挡住，本地 Agent 不受跨域限制，用渠道自己的 Key 代拉一次。 */
    app.post("/agent/models/list", route(async (req, res) => {
        const baseUrl = String(req.body?.baseUrl || "").trim();
        const apiKey = String(req.body?.apiKey || "").trim();
        if (!baseUrl || !apiKey) return res.status(400).json({ ok: false, error: "缺少渠道地址或 API Key" });
        if (/[^\x21-\x7E]/.test(apiKey)) return res.status(400).json({ ok: false, error: "API Key 格式不对：里面混了中文或空格等非法字符，请到渠道设置里换成模型站点生成的真实 Key" });
        const models = await listUpstreamModels(baseUrl, apiKey);
        res.json({ ok: true, models });
    }));
    /** 生图代理：浏览器直连生图会被跨域预检挡住，网页改经本地 Agent 代发（Node 侧无跨域问题），口径与 /agent/models/list 一致：入参校验 400、上游错误带原文经统一错误处理回 { ok:false, error }。 */
    app.post("/agent/images/generate", route(async (req, res) => {
        let input;
        try {
            input = parseImageGenerateRequest(req.body);
        } catch (error) {
            if (error instanceof ImageProxyValidationError) return res.status(400).json({ ok: false, error: error.message });
            throw error;
        }
        const images = await proxyImageGenerate(input);
        res.json({ ok: true, images });
    }));
    app.post("/agent/images/edit", route(async (req, res) => {
        let input;
        try {
            input = parseImageEditRequest(req.body);
        } catch (error) {
            if (error instanceof ImageProxyValidationError) return res.status(400).json({ ok: false, error: error.message });
            throw error;
        }
        const images = await proxyImageEdit(input);
        res.json({ ok: true, images });
    }));
    /** 音频代理：与生图代理同一问题——平台语音渠道浏览器直连被跨域预检挡死，改经本地 Agent 代发 /audio/speech；成功直接回音频字节（二进制，不走 JSON 信封），入参校验 400、上游错误 502 透传原文，其余错误走统一兜底。 */
    app.post("/agent/audio/speech", route(async (req, res) => {
        let input;
        try {
            input = parseAudioSpeechRequest(req.body);
        } catch (error) {
            if (error instanceof MediaProxyValidationError) return res.status(400).json({ ok: false, error: error.message });
            throw error;
        }
        try {
            const result = await proxyAudioSpeech(input);
            res.status(200).set("content-type", result.contentType).send(Buffer.from(result.bytes));
        } catch (error) {
            if (error instanceof MediaProxyUpstreamError) return res.status(502).json({ ok: false, error: error.bodyText || `上游返回 HTTP ${error.status}` });
            throw error;
        }
    }));
    /** 原生语音代理：MiniMax 原生协议（/t2a_v2）的请求/响应都是 JSON，平台语音渠道浏览器直连同样被跨域预检挡死，改经本地 Agent 代发；回 JSON 信封 { ok, status, data }，上游状态与 body 原样保留（含上游错误原文），hex 解码归 web 侧；入参校验 400，其余错误走统一兜底。 */
    app.post("/agent/audio/t2a", route(async (req, res) => {
        let input;
        try {
            input = parseAudioT2aRequest(req.body);
        } catch (error) {
            if (error instanceof MediaProxyValidationError) return res.status(400).json({ ok: false, error: error.message });
            throw error;
        }
        const result = await proxyAudioT2a(input);
        res.json({ ok: true, status: result.status, data: result.data });
    }));
    /** 音色列表代理：POST /v1/get_voice 拉 MiniMax 音色清单（system_voice / voice_cloning / voice_generation），平台语音渠道浏览器直连同样被跨域预检挡死，改经本地 Agent 代发；回 JSON 信封 { ok, status, data }，上游状态与 body 原样保留，解析归 web 侧；入参校验 400，其余错误走统一兜底。 */
    app.post("/agent/audio/get-voice", route(async (req, res) => {
        let input;
        try {
            input = parseAudioGetVoiceRequest(req.body);
        } catch (error) {
            if (error instanceof MediaProxyValidationError) return res.status(400).json({ ok: false, error: error.message });
            throw error;
        }
        const result = await proxyAudioGetVoice(input);
        res.json({ ok: true, status: result.status, data: result.data });
    }));
    /** 文本对话代理：图片节点「优化/翻译」走文本模型直连，平台渠道浏览器跨域预检被拒（生图/音频/视频已有 Agent 代理回退，文本此前没有），改经本地 Agent 代发 /chat/completions；回 JSON 信封 { ok, status, data }，上游状态与 body 原样保留（含上游错误原文），代理强制 stream:false 回完整 JSON 不做流式透传，解析归 web 侧；入参校验 400，其余错误走统一兜底。 */
    app.post("/agent/chat/completions", route(async (req, res) => {
        let input;
        try {
            input = parseChatCompletionsRequest(req.body);
        } catch (error) {
            if (error instanceof MediaProxyValidationError) return res.status(400).json({ ok: false, error: error.message });
            throw error;
        }
        const result = await proxyChatCompletions(input);
        res.json({ ok: true, status: result.status, data: result.data });
    }));
    /** 视频代理：视频是任务式接口（建任务/轮询/取内容），Agent 只做带渠道 Key 的通用转发，任务语义归 web 侧。binary=false 回 JSON 信封 { ok, status, data }（上游状态原样保留，含 404）；binary=true 取内容，成功回二进制、上游错误 502 透传原文。 */
    app.post("/agent/video/request", route(async (req, res) => {
        let input;
        try {
            input = parseVideoRequest(req.body);
        } catch (error) {
            if (error instanceof MediaProxyValidationError) return res.status(400).json({ ok: false, error: error.message });
            throw error;
        }
        try {
            const result = await proxyVideoRequest(input);
            if (input.binary) {
                res.status(200).set("content-type", result.contentType || "application/octet-stream").send(Buffer.from(result.bytes ?? Buffer.alloc(0)));
            } else {
                res.json({ ok: true, status: result.status, data: result.data });
            }
        } catch (error) {
            if (error instanceof MediaProxyUpstreamError) return res.status(502).json({ ok: false, error: error.bodyText || `上游返回 HTTP ${error.status}` });
            throw error;
        }
    }));
    app.post("/agent/native/interrupt", (req, res) => {
        const ok = interruptNativeTurn(String(req.body?.conversationId || "").trim() || undefined);
        res.status(ok ? 200 : 409).json({ ok, ...(ok ? {} : { error: "当前没有可停止的任务" }) });
    });
    app.get("/agent/native/conversations", (_req, res) => {
        res.json({ ok: true, conversations: getDefaultNativeHistoryStore().list() });
    });
    app.get("/agent/native/conversations/:id", (req, res) => {
        const store = getDefaultNativeHistoryStore();
        const summary = store.list().find((item) => item.id === req.params.id);
        if (!summary) return res.status(404).json({ ok: false, error: "会话不存在" });
        const entry = store.getEntry(req.params.id);
        const display = [...(entry?.summary ? [{ role: "system" as const, text: entry.summary.text }] : []), ...toDisplayMessages(store.get(req.params.id))];
        res.json({ ok: true, ...summary, display });
    });
    app.delete("/agent/native/conversations/:id", (req, res) => {
        const ok = getDefaultNativeHistoryStore().delete(req.params.id);
        res.status(ok ? 200 : 404).json({ ok, ...(ok ? {} : { error: "会话不存在" }) });
    });
    app.post("/agent/native/conversations/:id/rewind", (req, res) => {
        const store = getDefaultNativeHistoryStore();
        const id = req.params.id;
        if (isNativeTurnActive(id)) return res.status(409).json({ ok: false, error: "该会话正在运行中，请先停止或等它完成" });
        const toTurn = req.body?.toTurn;
        if (!Number.isInteger(toTurn) || toTurn < 0) return res.status(400).json({ ok: false, error: "toTurn 必须是非负整数" });
        const result = store.rewind(id, toTurn);
        if (!result) return res.status(404).json({ ok: false, error: "会话不存在或回退目标无效" });
        const turns = result.deleted ? 0 : store.list().find((item) => item.id === id)?.turns ?? 0;
        res.json({ ok: true, userText: result.userText, deleted: result.deleted, turns });
    });
    app.post("/agent/native/conversations/:id/fork", (req, res) => {
        const store = getDefaultNativeHistoryStore();
        const id = req.params.id;
        if (isNativeTurnActive(id)) return res.status(409).json({ ok: false, error: "该会话正在运行中，请先停止或等它完成" });
        const toTurn = req.body?.toTurn;
        if (!Number.isInteger(toTurn) || toTurn < 0) return res.status(400).json({ ok: false, error: "toTurn 必须是非负整数" });
        const newId = store.fork(id, toTurn);
        if (!newId) return res.status(404).json({ ok: false, error: "会话不存在或分叉目标无效" });
        const summary = store.list().find((item) => item.id === newId);
        res.json({ ok: true, id: newId, title: summary?.title ?? "", turns: summary?.turns ?? 0 });
    });
    app.get("/agent/project-memory", (req, res) => {
        const projectId = String(req.query.projectId || "").trim();
        if (!projectId) return res.status(400).json({ ok: false, error: "缺少 projectId" });
        const store = getDefaultProjectMemoryStore();
        res.json({ ok: true, projectId, entries: store.listActive(projectId), degraded: store.degraded });
    });
    app.post("/agent/project-memory", (req, res) => {
        const projectId = String(req.body?.projectId || "").trim();
        const label = String(req.body?.label || "").trim();
        const content = typeof req.body?.content === "string" ? req.body.content : "";
        if (!projectId || !label || !content) return res.status(400).json({ ok: false, error: "projectId、label、content 均为必填且 content 不能为空" });
        const entries = getDefaultProjectMemoryStore().upsert(projectId, label, content);
        res.json({ ok: true, entries });
    });
    app.post("/agent/project-memory/invalidate", (req, res) => {
        const projectId = String(req.body?.projectId || "").trim();
        const label = String(req.body?.label || "").trim();
        if (!projectId || !label) return res.status(400).json({ ok: false, error: "projectId 与 label 均为必填" });
        const entries = getDefaultProjectMemoryStore().invalidate(projectId, label);
        res.json({ ok: true, entries });
    });
    app.post("/agent/config", route(async (req, res) => {
        const value = req.body?.externalGeneration;
        if (typeof value !== "boolean") return res.status(400).json({ ok: false, error: "externalGeneration 必须是布尔值" });
        // 以磁盘上的最新配置为底写回，避免覆盖其他字段；同时同步内存中的配置对象。
        saveConfig({ ...loadConfig(), externalGeneration: value });
        config.externalGeneration = value;
        res.json({ ok: true, externalGeneration: value });
    }));
    app.get("/agent/diagnostics", route(async (_req, res) => {
        const workspacePath = ensureSiteWorkspace(config).workspacePath;
        let skillsCount = 0;
        try {
            const entries = await readdir(path.join(workspacePath, ".agents", "skills"), { withFileTypes: true });
            skillsCount = entries.filter((entry) => entry.isDirectory()).length;
        } catch {
            skillsCount = 0;
        }
        const providers = await Promise.all(listProviderDescriptors().map(async (descriptor) => {
            let status: Awaited<ReturnType<typeof descriptor.probe>>;
            try {
                status = await descriptor.probe();
            } catch {
                status = { available: false, version: null, loggedIn: null, detail: "探测失败" };
            }
            // F3：模型清单随诊断一并下发，面板据此给通用 provider 渲染模型选择；清单获取失败降级为空清单，不拖垮整个诊断。
            const models = await descriptor.listModels().catch(() => [] as string[]);
            return { id: descriptor.id, label: descriptor.label, status, capabilities: descriptor.capabilities(), models, modelsSource: descriptor.modelsSource || "none" };
        }));
        const historyStore = getDefaultNativeHistoryStore();
        res.json({ ok: true, uptimeMs: Date.now() - serverStartedAt, workspacePath, skillsCount, codexAvailable: isCodexAvailable(), externalGeneration: config.externalGeneration === true, providers, history: { degraded: historyStore.degraded, restoredFromBackup: historyStore.restoredFromBackup }, projectMemory: { degraded: getDefaultProjectMemoryStore().degraded } });
    }));
    app.get("/agent/costs", (_req, res) => {
        res.json({ ok: true, ...readCostSummary() });
    });
    app.use((_req, res) => res.status(404).json({ ok: false, error: "not found" }));
    app.use((error: Error, req: Request, res: Response, _next: NextFunction) => {
        logger.error("HTTP request failed", { method: req.method, path: req.path, error });
        if (error instanceof SkillStoreError || error instanceof CodexSkillLookupError) return void res.status(error.statusCode).json({ ok: false, error: error.message });
        res.status(500).json({ ok: false, error: error.message });
    });

    app.listen(port, "127.0.0.1", () => {
        console.log("XHCY Canvas Agent");
        checkVersions();
        console.log(`Local URL: ${config.url}`);
        console.log(`Connect token: ${config.token}`);
        console.log("Codex MCP is not installed by this command.");
        console.log("Optional MCP add: codex mcp add xhcy-canvas -- npx -y @xhcy/canvas-agent@latest mcp");
        console.log("Remove manually added MCP: codex mcp remove xhcy-canvas");
        if (logger.enabled) console.log(`Debug log: ${logger.filePath}`);
        logger.info("Canvas Agent started", { url: config.url, workspace: ensureSiteWorkspace(config).workspacePath, debugLog: logger.filePath });
        const nativeHistory = getDefaultNativeHistoryStore();
        logger.info("Native conversation history ready", { conversations: nativeHistory.size, persistent: nativeHistory.persistent });
        const activeThreadId = initialWorkspace.activeThreadId || "";
        if (activeThreadId && session.beginCodexMutation()) {
            void prepareExistingThread(activeThreadId).catch(async (error) => {
                if (!isRecoverableThreadError(error)) return failPreparedConversation(error, activeThreadId);
                session.beginConversation();
                setActiveThread("", { emptyThread: true, draftThread: true }, true);
                await prepareDraftThread("", "request");
            }).finally(() => session.endCodexMutation()).catch(() => undefined);
        }
    });
}

/** 将异步 Express 路由异常交给统一错误处理中间件。 */
function route(handler: (req: Request, res: Response) => Promise<unknown>) {
    return (req: Request, res: Response, next: NextFunction) => void handler(req, res).catch(next);
}

/** 从 Express 路由参数中读取单个字符串。 */
function routeParam(value: string | string[]) {
    return Array.isArray(value) ? value[0] || "" : value;
}

function permissionMode(value: unknown): AgentPermissionMode {
    return value === "automatic" || value === "full" ? value : "request";
}

function reasoningEffort(value: unknown): CodexReasoningEffort | undefined {
    return value === "minimal" || value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max" || value === "ultra" ? value : undefined;
}

function startupStatus(value: unknown): "starting" | "ready" | "failed" | "cancelled" {
    return value === "starting" || value === "ready" || value === "failed" ? value : "cancelled";
}

function mcpInventory(value: unknown) {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return [];
        const server = item as Record<string, unknown>;
        const name = String(server.name || "");
        return name ? [{ name, authStatus: String(server.authStatus || "") || undefined }] : [];
    });
}

/** 读取浏览器提交的 Skill 选择器；真实路径随后必须通过原生列表校验。 */
function skillSelector(value: unknown): CodexSkillSelector {
    const selector = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const name = typeof selector.name === "string" ? selector.name : "";
    const skillPath = typeof selector.path === "string" ? selector.path : "";
    if (!name || !skillPath) throw new CodexSkillLookupError("Skill 选择无效", 400);
    return { name, path: skillPath };
}

/** 使用当前操作系统的文件管理器定位本地文件。 */
function revealLocalFile(filePath: string, isDirectory: boolean) {
    const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
    const args = process.platform === "darwin"
        ? ["-R", filePath]
        : process.platform === "win32"
            ? [isDirectory ? filePath : `/select,${filePath}`]
            : [isDirectory ? filePath : path.dirname(filePath)];
    return new Promise<void>((resolve, reject) => {
        const child = spawn(command, args, { detached: true, stdio: "ignore" });
        child.once("spawn", () => {
            child.unref();
            resolve();
        });
        child.once("error", reject);
    });
}

/** 结合服务配置解析当前请求 URL。 */
function requestUrl(req: Request, config: CanvasAgentConfig) {
    return new URL(req.originalUrl || req.url || "/", config.url);
}

/** 设置跨域响应头并记录通过 token 授权的来源。 */
function setCors(req: Request, res: Response, url: URL, config: CanvasAgentConfig) {
    const origin = req.headers.origin;
    res.setHeader("Access-Control-Allow-Origin", origin || "*");
    res.setHeader("Access-Control-Allow-Headers", "content-type,x-canvas-agent-token");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    if (!origin || req.method === "OPTIONS" || url.pathname === "/health" || url.pathname === "/config") return true;
    config.origins ||= [];
    if (validToken(req, url, config.token) && !config.origins.includes(origin)) {
        config.origins.push(origin);
        saveConfig(config);
    }
    res.setHeader("Vary", "Origin");
    return config.origins.includes(origin);
}

/** 校验请求查询参数或请求头中的连接 token。 */
function validToken(req: Request, url: URL, token: string) {
    const header = req.headers["x-canvas-agent-token"];
    return url.searchParams.get("token") === token || header === token || (Array.isArray(header) && header.includes(token));
}

/** 向 Agent 提示词追加本轮图片附件引用说明；内部截图附件（kind = canvas-view）只供本轮观看，不列入可落图清单。 */
function withAttachmentContext(prompt: string, attachments: Array<{ id: string; name: string; kind?: string }>) {
    const landable = attachments.filter((item) => item.kind !== CANVAS_VIEW_ATTACHMENT_KIND);
    if (!landable.length) return prompt;
    const list = landable.map((item, index) => `${index + 1}. attachmentId=${item.id}, name=${JSON.stringify(item.name)}`).join("\n");
    return `${prompt}\n\n本轮可用图片附件（顺序与图片输入一致）：\n${list}\n需要把附件放入画布或作为生成参考图时，先调用 canvas_create_attachment_nodes，再使用返回的画布节点 ID 创建生成流程。`;
}

/**
 * 解析本轮附件登记用的网页 client（与 native 路由同口径）：请求带来的 clientId 且仍连接 → 用它；
 * 否则恰好只有一个已连接网页时用那个；都定不下来返回空串（不登记，图片仍随回合发给模型看）。
 */
function resolveTurnClientId(session: CanvasSession, requestedClientId: string): string {
    if (requestedClientId && session.hasClient(requestedClientId)) return requestedClientId;
    const connected = session.connectedClientIds();
    return connected.length === 1 ? connected[0] : "";
}

/**
 * F4 附件预落 + 引用注记（codex/claude 路由共用，注记文案与 native 路径同口径）：
 * 引用图（附件 id 形如 canvas:<nodeId>，面板引用图的既有约定）只追加一行节点说明；
 * 上传图先由系统直接调 canvas_create_attachment_nodes 落成画布节点，模型引用节点即可，不必再猜附件 id；
 * 预落失败不中断回合，退回 withAttachmentContext 的自助落图说明。截图附件（canvas-view）不预落、不注记。
 */
async function attachmentContextWithPreland(session: CanvasSession, prompt: string, refs: Array<{ id: string; name: string; kind?: string; nodeId?: string }>): Promise<string> {
    const visible = refs.filter((ref) => ref.kind !== CANVAS_VIEW_ATTACHMENT_KIND);
    if (!visible.length) return prompt;
    // 引用图识别两路：附件自带 nodeId（claude 路由按登记顺序对齐回填），或附件 id 是 canvas:<nodeId>（codex 面板约定）。
    const referencedNodeId = (ref: { id: string; nodeId?: string }) => ref.nodeId || (ref.id.startsWith("canvas:") ? ref.id.slice("canvas:".length) : "");
    const referenced = visible.filter((ref) => referencedNodeId(ref));
    const uploads = visible.filter((ref) => !referencedNodeId(ref));
    let result = prompt;
    if (referenced.length) {
        result += `\n\n（系统）本轮引用的画布图片：${referenced.map((ref) => `${ref.name} → 节点 ${referencedNodeId(ref)}`).join("；")}，可直接引用。`;
    }
    if (!uploads.length) return result;
    try {
        const placed = (await session.callTool("canvas_create_attachment_nodes", { attachmentIds: uploads.map((ref) => ref.id) })) as { nodes?: Array<{ id?: unknown; attachmentId?: unknown; title?: unknown }>; missingAttachmentIds?: unknown } | null;
        const placedNodes = Array.isArray(placed?.nodes) ? placed.nodes : [];
        const placedByAttachment = new Map(placedNodes.filter((node) => node.attachmentId && node.id).map((node) => [String(node.attachmentId), node]));
        const placedDescriptions = uploads.filter((ref) => placedByAttachment.has(ref.id)).map((ref) => `${String(placedByAttachment.get(ref.id)?.title || ref.name)} → 节点 ${String(placedByAttachment.get(ref.id)?.id)}`);
        if (placedDescriptions.length) {
            result += `\n\n（系统）本轮上传的图片已放上画布：${placedDescriptions.join("；")}。生成或编辑时直接引用这些节点作为参考图，不要再调用 canvas_create_attachment_nodes 重复落图。`;
        }
        const missingIds = Array.isArray(placed?.missingAttachmentIds) ? placed.missingAttachmentIds.map((id) => String(id)) : uploads.filter((ref) => !placedByAttachment.has(ref.id)).map((ref) => ref.id);
        if (missingIds.length) {
            result += `\n\n（系统）有 ${missingIds.length} 张上传图片未能放上画布（附件 id：${missingIds.join("、")}），需要时可调用 canvas_create_attachment_nodes 重试，若仍失败请向用户说明。`;
        }
        if (!placedDescriptions.length && !missingIds.length) throw new Error("落图工具未返回任何节点");
        return result;
    } catch {
        return withAttachmentContext(result, uploads);
    }
}
