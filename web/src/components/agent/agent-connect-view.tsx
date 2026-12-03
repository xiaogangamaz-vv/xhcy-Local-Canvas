import { Fragment, useCallback, useEffect, useState } from "react";
import { App, Button, Input, Switch, Tooltip } from "antd";
import copyToClipboard from "copy-to-clipboard";
import { Copy, KeyRound, Link2, PlugZap, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { fetchAgentCosts, fetchAgentJson, setAgentExternalGeneration, type AgentCostsResponse } from "@/services/api/canvas-agent";
import { useAgentStore, type AgentProviderDiagnostics, type AgentRuntime } from "@/stores/use-agent-store";

import { findProvider, runtimeOptionIds } from "./agent-runtimes";

type AgentDiagnostics = { ok?: boolean; uptimeMs?: number; workspacePath?: string; skillsCount?: number; codexAvailable?: boolean; externalGeneration?: boolean; providers?: AgentProviderDiagnostics[] };

// 白标：默认不展示任何上游安装命令。需要恢复时用 VITE_AGENT_COMMAND 指定自己的
// 启动命令、VITE_AGENT_PLUGIN_ID 指定自己的 Codex 插件 ID。
const AGENT_COMMAND = import.meta.env.VITE_AGENT_COMMAND || "";
const AGENT_PLUGIN_ID = import.meta.env.VITE_AGENT_PLUGIN_ID || "";
const AGENT_PLUGIN_REMOVE_COMMAND = `codex plugin remove ${AGENT_PLUGIN_ID}`;
const AGENT_MCP_REMOVE_COMMAND = `codex mcp remove ${AGENT_PLUGIN_ID}`;

export function AgentConnectView({
    theme,
    url,
    token,
    enabled,
    connected,
    activity,
    connectError,
    runtime,
    onRuntimeChange,
    onUrlChange,
    onTokenChange,
    onToggleEnabled,
}: {
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    url: string;
    token: string;
    enabled: boolean;
    connected: boolean;
    activity: string;
    connectError: string;
    runtime: AgentRuntime;
    onRuntimeChange: (runtime: AgentRuntime) => void;
    onUrlChange: (value: string) => void;
    onTokenChange: (value: string) => void;
    onToggleEnabled: () => void;
}) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const steps = [
        ...(AGENT_PLUGIN_ID ? [{ title: t("agent.connect.pluginTitle"), text: t("agent.connect.pluginText") }] : []),
        ...(AGENT_COMMAND ? [{ title: t("agent.connect.directTitle"), text: t("agent.connect.directText"), command: AGENT_COMMAND }] : []),
    ];
    const statusText = connectError ? t("agent.status.failed") : connected ? activity : enabled ? t("agent.status.connecting") : t("agent.status.disconnected");
    const statusColor = connectError ? "#dc2626" : connected ? "#16a34a" : enabled ? "#d97706" : theme.node.muted;
    const copyCommand = (command: string) => {
        copyToClipboard(command);
        message.success(t("agent.connect.commandCopied"));
    };
    const [diagnostics, setDiagnostics] = useState<AgentDiagnostics | null>(null);
    const [diagnosticsFailed, setDiagnosticsFailed] = useState(false);
    const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
    const [costs, setCosts] = useState<AgentCostsResponse | null>(null);
    const loadDiagnostics = useCallback(async () => {
        setDiagnosticsLoading(true);
        const endpoint = url.trim().replace(/\/$/, "");
        try {
            const data = await fetchAgentJson<AgentDiagnostics>(endpoint, token, "/agent/diagnostics");
            setDiagnostics(data);
            setDiagnosticsFailed(false);
            // providers[] 是运行时全集，镜像进 store 供面板（发送路径的能力判定、事件标题、运行时名）消费；
            // 本页的自检卡与切换列表仍读本地 diagnostics，两边同源同一次请求。
            useAgentStore.getState().setAgentState({ providers: data.providers ?? [] });
        } catch {
            setDiagnostics(null);
            setDiagnosticsFailed(true);
        } finally {
            setDiagnosticsLoading(false);
        }
        // 用量统计独立加载：失败就静默不显示，不影响自检卡片其他内容。
        try {
            const data = await fetchAgentCosts(endpoint, token);
            setCosts(data.today ? data : null);
        } catch {
            setCosts(null);
        }
    }, [url, token]);
    useEffect(() => {
        if (connected) void loadDiagnostics();
    }, [connected, loadDiagnostics]);
    const [externalGenerationSaving, setExternalGenerationSaving] = useState(false);
    // 「外部客户端可生成」开关：先本地同步显示，请求失败再回滚并提示。
    const changeExternalGeneration = async (value: boolean) => {
        const endpoint = url.trim().replace(/\/$/, "");
        setExternalGenerationSaving(true);
        setDiagnostics((current) => (current ? { ...current, externalGeneration: value } : current));
        try {
            const data = await setAgentExternalGeneration(endpoint, token, value);
            setDiagnostics((current) => (current ? { ...current, externalGeneration: data.externalGeneration ?? value } : current));
        } catch {
            setDiagnostics((current) => (current ? { ...current, externalGeneration: !value } : current));
            message.error(t("agent.diagnostics.externalGenerationFailed"));
        } finally {
            setExternalGenerationSaving(false);
        }
    };
    // 运行时列表数据驱动：以 diagnostics 的 providers[] 全集与顺序为准（新 provider 服务端注册后自动出现）；
    // 某家探到不可用时置灰并把原因（detail）写进条目说明；还没探到（未连接/未返回 providers）时只显示内置兜底。
    const runtimeOptions = runtimeOptionIds(diagnostics?.providers).map((id) => {
        const provider = findProvider(diagnostics?.providers, id);
        const unavailable = Boolean(provider && !provider.status.available);
        const title = id === "native" ? t("agent.runtimeSelect.native") : id === "codex" ? t("agent.runtimeSelect.codex") : id === "claude" ? t("agent.runtimeSelect.claude") : provider?.label || id;
        const hint = unavailable
            ? provider?.status.detail || t("agent.runtimeSelect.providerUnavailable")
            : id === "native"
                ? t("agent.runtimeSelect.nativeHint")
                : id === "codex"
                    ? t("agent.runtimeSelect.codexHint")
                    : id === "claude"
                        ? t("agent.runtimeSelect.claudeHint")
                        : t("agent.runtimeSelect.genericHint");
        return { value: id as AgentRuntime, title, hint, disabled: unavailable };
    });
    const todayCosts = connected ? costs?.today : undefined;
    const costTokensText = todayCosts && todayCosts.promptTokens != null && todayCosts.completionTokens != null ? (todayCosts.promptTokens + todayCosts.completionTokens).toLocaleString() : "—";
    const uptimeText = (() => {
        const ms = diagnostics?.uptimeMs;
        if (typeof ms !== "number" || ms < 60_000) return t("agent.diagnostics.uptimeJustNow");
        const minutes = Math.floor(ms / 60_000);
        if (minutes < 60) return t("agent.diagnostics.uptimeMinutes", { count: minutes });
        return t("agent.diagnostics.uptimeHours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
    })();
    const codexPluginReminder = (
        <div className="rounded-lg border px-3 py-2.5 text-xs leading-5" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
            <div className="font-medium" style={{ color: theme.node.text }}>
                {t("agent.connect.pluginReminder")}
            </div>
            <div className="mt-1">{t("agent.connect.pluginReminderText")}</div>
            <div className="mt-2 grid gap-1.5">
                {[
                    [t("agent.connect.removePlugin"), AGENT_PLUGIN_REMOVE_COMMAND],
                    [t("agent.connect.removeMcp"), AGENT_MCP_REMOVE_COMMAND],
                ].map(([label, command]) => (
                    <div key={command} className="flex items-center gap-2 rounded-md border bg-transparent px-2 py-1.5" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
                        <span className="shrink-0 text-[11px]" style={{ color: theme.node.muted }}>
                            {label}
                        </span>
                        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[11px] leading-5">{command}</code>
                        <Tooltip title={t("agent.connect.copyCommand")}>
                            <Button size="small" type="text" className="!h-6 !w-6 !min-w-6" icon={<Copy className="size-3.5" />} onClick={() => copyCommand(command)} />
                        </Tooltip>
                    </div>
                ))}
            </div>
        </div>
    );
    return (
        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
            <div className="space-y-4">
                <div>
                    <div className="text-base font-semibold leading-6">{t("agent.connect.title")}</div>
                    <div className="mt-1 text-xs leading-5" style={{ color: theme.node.muted }}>
                        {t("agent.connect.description")}
                    </div>
                </div>
                <div className="space-y-2">
                    {steps.map((step, index) => {
                        const command = "command" in step ? step.command : "";
                        return (
                            <Fragment key={step.title}>
                                <div className="rounded-lg px-3 py-2.5">
                                    <div className="text-sm font-medium leading-5">{step.title}</div>
                                    <div className="mt-1 text-xs leading-5" style={{ color: theme.node.muted }}>
                                        {step.text}
                                    </div>
                                    {command ? (
                                        <div className="mt-2 flex items-center gap-2 rounded-md border bg-transparent px-2 py-1.5" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
                                            <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[11px] leading-5">{command}</code>
                                            <Tooltip title={t("agent.connect.copyCommand")}>
                                                <Button size="small" type="text" className="!h-6 !w-6 !min-w-6" icon={<Copy className="size-3.5" />} onClick={() => copyCommand(command)} />
                                            </Tooltip>
                                        </div>
                                    ) : null}
                                </div>
                                {AGENT_PLUGIN_ID && index === 0 ? codexPluginReminder : null}
                            </Fragment>
                        );
                    })}
                </div>
                <div className="rounded-lg border p-3" style={{ borderColor: theme.node.stroke }}>
                    <div className="text-sm font-medium leading-5">{t("agent.runtimeSelect.title")}</div>
                    <div className="mt-1 text-xs leading-5" style={{ color: theme.node.muted }}>
                        {t("agent.runtimeSelect.description")}
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                        {runtimeOptions.map((option) => {
                            const selected = runtime === option.value;
                            return (
                                <button
                                    key={option.value}
                                    type="button"
                                    aria-pressed={selected}
                                    disabled={option.disabled}
                                    className="rounded-md border px-3 py-2 text-left transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent dark:hover:bg-white/10 dark:disabled:hover:bg-transparent"
                                    style={{ borderColor: selected ? theme.node.text : theme.node.stroke, color: theme.node.text }}
                                    onClick={() => onRuntimeChange(option.value)}
                                >
                                    <span className={`block text-sm leading-5 ${selected ? "font-medium" : ""}`}>{option.title}</span>
                                    <span className="mt-0.5 block text-[11px] leading-4" style={{ color: theme.node.muted }}>
                                        {option.hint}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
                <div className="rounded-lg border p-3" style={{ borderColor: theme.node.stroke }}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 items-center gap-2">
                                <span className="shrink-0 text-sm font-medium leading-5">{t("agent.connect.webConnection")}</span>
                                <span
                                    className="inline-flex min-w-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-4"
                                    style={{ borderColor: connected || enabled || connectError ? statusColor : theme.node.stroke, color: statusColor }}
                                >
                                    <span className="size-1.5 shrink-0 rounded-full" style={{ background: statusColor }} />
                                    <span className="truncate">{statusText}</span>
                                </span>
                            </div>
                            <div className="mt-1 text-xs leading-5" style={{ color: theme.node.muted }}>
                                {t("agent.connect.autoDiscover")}
                            </div>
                        </div>
                        <Button className="!h-8 !px-3" type={enabled ? "default" : "primary"} icon={<PlugZap className="size-4" />} onClick={onToggleEnabled}>
                            {t(enabled ? "agent.connect.disconnect" : "agent.connect.connect")}
                        </Button>
                    </div>
                    <div className="mt-3 grid gap-2.5">
                        <label className="grid gap-1.5">
                            <span className="flex items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.muted }}>
                                <Link2 className="size-3.5" />
                                {t("agent.connect.localAddress")}
                                <span className="font-normal opacity-70">Local URL</span>
                            </span>
                            <Input size="large" prefix={<Link2 className="mr-1 size-4" style={{ color: theme.node.faint }} />} value={url} onChange={(event) => onUrlChange(event.target.value)} placeholder={t("agent.connect.urlPlaceholder")} />
                        </label>
                        <label className="grid gap-1.5">
                            <span className="flex items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.muted }}>
                                <KeyRound className="size-3.5" />
                                {t("agent.connect.token")}
                                <span className="font-normal opacity-70">Connect token</span>
                            </span>
                            <Input.Password
                                size="large"
                                prefix={<KeyRound className="mr-1 size-4" style={{ color: theme.node.faint }} />}
                                value={token}
                                onChange={(event) => onTokenChange(event.target.value)}
                                placeholder={t("agent.connect.tokenPlaceholder")}
                            />
                        </label>
                        {connectError ? (
                            <div className="rounded-md border px-2.5 py-2 text-xs leading-5" style={{ borderColor: "rgba(220,38,38,.35)", color: "#dc2626" }}>
                                {connectError}
                            </div>
                        ) : null}
                    </div>
                </div>
                <div className="rounded-lg border p-3" style={{ borderColor: theme.node.stroke }}>
                    <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-medium leading-5">{t("agent.diagnostics.title")}</div>
                        {connected ? (
                            <Button size="small" type="text" className="!h-6 !px-1.5" icon={<RefreshCw className="size-3.5" />} loading={diagnosticsLoading} onClick={() => void loadDiagnostics()}>
                                {t("agent.diagnostics.refresh")}
                            </Button>
                        ) : null}
                    </div>
                    {!connected ? (
                        <div className="mt-1 text-xs leading-5" style={{ color: theme.node.muted }}>
                            {t("agent.diagnostics.connectHint")}
                        </div>
                    ) : diagnosticsFailed ? (
                        <div className="mt-1 text-xs leading-5" style={{ color: "#dc2626" }}>
                            {t("agent.diagnostics.loadFailed")}
                        </div>
                    ) : !diagnostics ? (
                        <div className="mt-1 text-xs leading-5" style={{ color: theme.node.muted }}>
                            {t("agent.diagnostics.loading")}
                        </div>
                    ) : (
                        <>
                        <div className="mt-2 grid gap-1.5 text-xs leading-5">
                            <div className="flex items-baseline justify-between gap-3">
                                <span style={{ color: theme.node.muted }}>{t("agent.diagnostics.service")}</span>
                                <span style={{ color: diagnostics.ok === false ? "#dc2626" : theme.node.text }}>
                                    {diagnostics.ok === false ? t("agent.diagnostics.serviceDown") : `${t("agent.diagnostics.serviceOk")} · ${uptimeText}`}
                                </span>
                            </div>
                            <div className="flex items-baseline justify-between gap-3">
                                <span style={{ color: theme.node.muted }}>{t("agent.diagnostics.skills")}</span>
                                <span style={{ color: theme.node.text }}>{t("agent.diagnostics.skillsCount", { count: diagnostics.skillsCount ?? 0 })}</span>
                            </div>
                            {runtime === "codex" ? (
                                <div className="flex items-baseline justify-between gap-3">
                                    <span style={{ color: theme.node.muted }}>{t("agent.diagnostics.codex")}</span>
                                    <span style={{ color: diagnostics.codexAvailable ? theme.node.text : "#d97706" }}>{diagnostics.codexAvailable ? t("agent.diagnostics.codexOk") : t("agent.diagnostics.codexMissing")}</span>
                                </div>
                            ) : null}
                            {diagnostics.workspacePath ? (
                                <div className="flex items-baseline justify-between gap-3">
                                    <span className="shrink-0" style={{ color: theme.node.muted }}>
                                        {t("agent.diagnostics.workspace")}
                                    </span>
                                    <span className="min-w-0 truncate" style={{ color: theme.node.text }} title={diagnostics.workspacePath}>
                                        {diagnostics.workspacePath}
                                    </span>
                                </div>
                            ) : null}
                        </div>
                        {diagnostics.providers?.length ? (
                            <div className="mt-3 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                                <div className="text-xs font-medium leading-5">{t("agent.diagnostics.providers")}</div>
                                <div className="mt-1.5 grid gap-2.5">
                                    {diagnostics.providers.map((provider) => {
                                        const loginText = provider.status.loggedIn === null ? t("agent.diagnostics.providerLoginUnknown") : provider.status.loggedIn ? t("agent.diagnostics.providerLoggedIn") : t("agent.diagnostics.providerLoggedOut");
                                        const rows: Array<[string, string]> = [
                                            ...(provider.status.version ? [[t("agent.diagnostics.providerVersion"), provider.status.version] as [string, string]] : []),
                                            [t("agent.diagnostics.providerLogin"), loginText],
                                            [t("agent.diagnostics.providerSession"), provider.capabilities.stateful ? t("agent.diagnostics.providerStateful") : t("agent.diagnostics.providerStateless")],
                                            [t("agent.diagnostics.providerTools"), provider.capabilities.tools],
                                            [t("agent.diagnostics.providerAttachments"), provider.capabilities.attachments ? t("agent.diagnostics.providerSupported") : t("agent.diagnostics.providerUnsupported")],
                                            [t("agent.diagnostics.providerContext"), provider.capabilities.contextWindow === null ? t("agent.diagnostics.providerContextByModel") : t("agent.diagnostics.providerContextTokens", { count: provider.capabilities.contextWindow.toLocaleString() })],
                                            // F3：模型清单数量与来源如实显示；清单为空（未配置/首回合前无目录）显示暂无，不编造模型名。
                                            [t("agent.diagnostics.providerModels"), provider.models?.length ? `${provider.models.length} · ${t(`agent.diagnostics.modelsSource.${provider.modelsSource || "none"}`)}` : t("agent.diagnostics.providerModelsEmpty")],
                                            // F4：三件上下文能力逐项如实显示；服务端未声明 context 时按全不支持处理。
                                            [t("agent.diagnostics.contextMemory"), provider.capabilities.context?.projectMemory ? t("agent.diagnostics.providerSupported") : t("agent.diagnostics.providerUnsupported")],
                                            [t("agent.diagnostics.contextScreenshot"), provider.capabilities.context?.screenshot ? t("agent.diagnostics.providerSupported") : t("agent.diagnostics.providerUnsupported")],
                                            [t("agent.diagnostics.contextPreland"), provider.capabilities.context?.attachmentPreland ? t("agent.diagnostics.providerSupported") : t("agent.diagnostics.providerUnsupported")],
                                        ];
                                        return (
                                            <div key={provider.id} className="grid gap-1.5 text-xs leading-5">
                                                <div className="flex items-baseline justify-between gap-3">
                                                    <span className="font-medium" style={{ color: theme.node.text }}>
                                                        {provider.label}
                                                    </span>
                                                    <span style={{ color: provider.status.available ? theme.node.text : "#d97706" }}>{provider.status.available ? t("agent.diagnostics.providerAvailable") : t("agent.diagnostics.providerUnavailable")}</span>
                                                </div>
                                                {provider.status.detail ? <div style={{ color: theme.node.muted }}>{provider.status.detail}</div> : null}
                                                {rows.map(([label, value]) => (
                                                    <div key={label} className="flex items-baseline justify-between gap-3">
                                                        <span style={{ color: theme.node.muted }}>{label}</span>
                                                        <span style={{ color: theme.node.text }}>{value}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        ) : null}
                        </>
                    )}
                    <div className="mt-3 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-xs font-medium leading-5">{t("agent.diagnostics.externalGeneration")}</span>
                            <Switch size="small" checked={Boolean(diagnostics?.externalGeneration)} loading={externalGenerationSaving} disabled={!connected || externalGenerationSaving} onChange={(value) => void changeExternalGeneration(value)} />
                        </div>
                        <div className="mt-1 text-xs leading-5" style={{ color: theme.node.muted }}>
                            {t("agent.diagnostics.externalGenerationHint")}
                        </div>
                    </div>
                    {todayCosts ? (
                        <div className="mt-3 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                            <div className="text-xs font-medium leading-5">{t("agent.diagnostics.costToday")}</div>
                            <div className="mt-1.5 grid gap-1.5 text-xs leading-5">
                                {(
                                    [
                                        [t("agent.diagnostics.costTurns"), todayCosts.turns],
                                        [t("agent.diagnostics.costModelCalls"), todayCosts.modelCalls],
                                        [t("agent.diagnostics.costToolCalls"), todayCosts.toolCalls],
                                        [t("agent.diagnostics.costGenerationCalls"), todayCosts.generationCalls],
                                    ] as Array<[string, number]>
                                ).map(([label, value]) => (
                                    <div key={label} className="flex items-baseline justify-between gap-3">
                                        <span style={{ color: theme.node.muted }}>{label}</span>
                                        <span style={{ color: theme.node.text }}>{value.toLocaleString()}</span>
                                    </div>
                                ))}
                                <div className="flex items-baseline justify-between gap-3">
                                    <span style={{ color: theme.node.muted }}>{t("agent.diagnostics.costTokens")}</span>
                                    <span style={{ color: theme.node.text }}>{costTokensText}</span>
                                </div>
                            </div>
                        </div>
                    ) : null}
                </div>
            </div>
        </div>
    );
}
