import { Button, Drawer, Input, Segmented, Select, Space, type InputRef } from "antd";
import { ListPlus, PlugZap, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { normalizeChannelBaseUrl, probeChannelConnection, validateChannelDraft, type ChannelProbeResult } from "@/lib/channel-probe";
import { addCustomChannelModel, defaultBaseUrlForApiFormat, normalizeChannelModels, reconcileChannelModels, type ApiCallFormat, type ChannelModel, type ModelCapability, type ModelChannel } from "@/stores/use-config-store";
import { StatusTag } from "@/components/panel-ui";
import { ModelScriptEditor } from "./model-script-editor";
import { ModelSelectModal } from "./model-select-modal";

type ScriptTarget = { name: string; capability: ModelCapability; value: string };
type ProbeState = { status: "idle" } | { status: "probing" } | { status: "done"; result: ChannelProbeResult };

export function ChannelEditorDrawer({ open, channel, onSave, onClose }: { open: boolean; channel: ModelChannel | null; onSave: (channel: ModelChannel) => void; onClose: () => void }) {
    const { t } = useTranslation();
    const [draft, setDraft] = useState<ModelChannel | null>(channel);
    const [selectOpen, setSelectOpen] = useState(false);
    const [scriptTarget, setScriptTarget] = useState<ScriptTarget | null>(null);
    const [touched, setTouched] = useState<{ baseUrl?: boolean; apiKey?: boolean }>({});
    const [attemptedSave, setAttemptedSave] = useState(false);
    const [probe, setProbe] = useState<ProbeState>({ status: "idle" });
    const [customName, setCustomName] = useState("");
    const [customCapability, setCustomCapability] = useState<ModelCapability>("image");
    const [customError, setCustomError] = useState("");
    const baseUrlRef = useRef<InputRef>(null);
    const apiKeyRef = useRef<InputRef>(null);
    const apiFormatOptions: Array<{ label: string; value: ApiCallFormat }> = [
        { label: "OpenAI", value: "openai" },
        { label: "OpenAI 兼容（chat/completions）", value: "openai-compat" },
        { label: "Gemini", value: "gemini" },
        { label: "MiniMax 原生语音", value: "minimax" },
    ];
    const capabilityOptions: Array<{ label: string; value: ModelCapability }> = ["image", "video", "text", "audio"].map((value) => ({ label: t(`config.channelEditor.capabilities.${value}`), value: value as ModelCapability }));

    useEffect(() => {
        if (open && channel) {
            setDraft(channel);
            setTouched({});
            setAttemptedSave(false);
            setProbe({ status: "idle" });
            setCustomName("");
            setCustomError("");
        }
    }, [open, channel]);

    if (!draft) return null;

    const errors = validateChannelDraft(draft);
    const showError = (field: "baseUrl" | "apiKey") => Boolean(errors[field] && (attemptedSave || touched[field]));
    const focusFirstError = () => {
        if (errors.baseUrl) baseUrlRef.current?.focus();
        else if (errors.apiKey) apiKeyRef.current?.focus();
    };

    const patch = (value: Partial<ModelChannel>) => {
        // 连接相关字段一变，之前的探测结论立即作废，避免拿旧结果误导。
        if ("baseUrl" in value || "apiKey" in value || "apiFormat" in value) setProbe({ status: "idle" });
        setDraft((current) => (current ? { ...current, ...value } : current));
    };
    const setModels = (models: ChannelModel[]) => patch({ models });

    const changeApiFormat = (apiFormat: ApiCallFormat) => {
        const baseUrl = !draft.baseUrl.trim() || draft.baseUrl.trim() === defaultBaseUrlForApiFormat(draft.apiFormat) ? defaultBaseUrlForApiFormat(apiFormat) : draft.baseUrl;
        patch({ apiFormat, baseUrl });
    };

    const applySelection = (names: string[], fetchedNames: string[] | null, manualNames: string[]) => {
        // 本次拉取到但被取消勾选的模型记入 dismissed：自动同步不再把它们加回来；
        // 重新勾选的从 dismissed 移除。没拉取时 dismissed 保持原样。
        if (fetchedNames) {
            const selected = new Set(names);
            const dismissed = new Set(draft.dismissedModelNames || []);
            for (const name of fetchedNames) {
                if (selected.has(name)) dismissed.delete(name);
                else dismissed.add(name);
            }
            patch({ models: reconcileChannelModels(draft.models, names, fetchedNames, manualNames), dismissedModelNames: dismissed.size ? [...dismissed] : undefined });
            return;
        }
        setModels(reconcileChannelModels(draft.models, names, fetchedNames, manualNames));
    };

    const addCustom = () => {
        const result = addCustomChannelModel(draft.models, customName, customCapability);
        if (!result.ok) {
            setCustomError(
                result.error === "empty"
                    ? t("config.customModels.addEmpty", { defaultValue: "先输入自定义模型 ID" })
                    : result.error === "invalid"
                      ? t("config.customModels.addInvalid", { defaultValue: "模型 ID 不能含空格或 ::" })
                      : t("config.customModels.addDuplicate", { defaultValue: "该模型已在列表中" }),
            );
            return;
        }
        setModels(result.models);
        setCustomName("");
        setCustomError("");
    };

    const convertToCustom = (name: string) => setModels(draft.models.map((model) => (model.name === name ? { ...model, custom: true, missing: undefined } : model)));

    const setCapability = (name: string, capability: ModelCapability) => setModels(draft.models.map((model) => (model.name === name ? { ...model, capability, capabilityManual: true } : model)));
    const setVision = (name: string, vision: "auto" | "yes" | "no") => setModels(draft.models.map((model) => (model.name === name ? { ...model, vision: vision === "auto" ? undefined : vision === "yes" } : model)));
    const setScript = (name: string, script: string) => setModels(draft.models.map((model) => (model.name === name ? { ...model, script: script || undefined } : model)));
    const removeModel = (name: string) =>
        patch({
            models: draft.models.filter((model) => model.name !== name),
            // 移除即明确不要：自动同步不加回（想恢复去「选择模型」重新勾选）。
            dismissedModelNames: [...new Set([...(draft.dismissedModelNames || []), name])],
        });

    const save = () => {
        if (errors.baseUrl || errors.apiKey) {
            setAttemptedSave(true);
            focusFirstError();
            return;
        }
        onSave({ ...draft, name: draft.name.trim() || t("config.channels.unnamed"), baseUrl: normalizeChannelBaseUrl(draft.baseUrl), models: normalizeChannelModels(draft.models) });
        onClose();
    };

    const testConnection = async () => {
        if (probe.status === "probing") return;
        if (errors.baseUrl || errors.apiKey) {
            setAttemptedSave(true);
            focusFirstError();
            return;
        }
        setProbe({ status: "probing" });
        const result = await probeChannelConnection({ ...draft, baseUrl: normalizeChannelBaseUrl(draft.baseUrl) }, { timeoutMessage: t("config.channelEditor.probeTimeout") });
        setProbe({ status: "done", result });
    };

    return (
        <Drawer
            open={open}
            width={640}
            title={t("config.channelEditor.title")}
            onClose={onClose}
            styles={{ body: { paddingTop: 16 } }}
            classNames={{ body: "thin-scrollbar" }}
            extra={
                <Space>
                    <Button onClick={onClose}>{t("common.cancel")}</Button>
                    <Button type="primary" onClick={save}>
                        {t("common.save")}
                    </Button>
                </Space>
            }
        >
            <div className="grid gap-4 md:grid-cols-2">
                <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.name")}</span>
                    <Input value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
                </label>
                <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.protocol")}</span>
                    <Select className="w-full" value={draft.apiFormat} options={apiFormatOptions} onChange={changeApiFormat} />
                </label>
                <label className="block md:col-span-2">
                    <span className="mb-1 block text-sm font-medium">{t("config.channelEditor.baseUrl")}</span>
                    <Input
                        ref={baseUrlRef}
                        value={draft.baseUrl}
                        status={showError("baseUrl") ? "error" : undefined}
                        onChange={(event) => patch({ baseUrl: event.target.value })}
                        onBlur={() => setTouched((current) => ({ ...current, baseUrl: true }))}
                        placeholder="https://api.example.com"
                    />
                    {showError("baseUrl") ? <span className="mt-1 block text-xs text-destructive">{t(errors.baseUrl === "required" ? "config.channelEditor.baseUrlRequired" : "config.channelEditor.baseUrlInvalid")}</span> : null}
                </label>
                <label className="block md:col-span-2">
                    <span className="mb-1 block text-sm font-medium">API Key</span>
                    <Input.Password
                        ref={apiKeyRef}
                        value={draft.apiKey}
                        status={showError("apiKey") ? "error" : undefined}
                        onChange={(event) => patch({ apiKey: event.target.value })}
                        onBlur={() => setTouched((current) => ({ ...current, apiKey: true }))}
                        placeholder="sk-..."
                    />
                    {showError("apiKey") ? <span className="mt-1 block text-xs text-destructive">{t("config.channelEditor.apiKeyRequired")}</span> : null}
                </label>
            </div>

            <div className="mt-4 flex flex-wrap items-start gap-3">
                <Button icon={<PlugZap className="size-4" />} loading={probe.status === "probing"} disabled={probe.status === "probing"} onClick={() => void testConnection()}>
                    {t("config.channelEditor.testConnection")}
                </Button>
                {probe.status === "done" && probe.result.ok ? (
                    <div className="min-w-0 flex-1 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-600 dark:text-emerald-400">
                        {t("config.channelEditor.probeSuccess", { count: probe.result.models.length })}
                        {probe.result.via === "agent" ? t("config.channelEditor.probeViaAgent") : ""}
                        {probe.result.models.length ? (
                            <span className="block truncate text-xs text-muted-foreground" title={probe.result.models.join(", ")}>
                                {probe.result.models.slice(0, 5).join(", ")}
                                {probe.result.models.length > 5 ? " …" : ""}
                            </span>
                        ) : null}
                    </div>
                ) : null}
                {probe.status === "done" && !probe.result.ok ? (
                    <div role="alert" className="min-w-0 flex-1 rounded-2xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                        <span className="font-medium">{t(`config.channelEditor.probeKind.${probe.result.kind}`)}</span>
                        <span className="block break-words text-xs">{probe.result.message}</span>
                    </div>
                ) : null}
            </div>

            <div className="mt-6 mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                    <div className="text-sm font-semibold">{t("config.channelEditor.models")}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{t("config.channelEditor.modelDescription", { count: draft.models.length })}</div>
                </div>
                <Button type="primary" icon={<ListPlus className="size-4" />} onClick={() => setSelectOpen(true)}>
                    {t("config.channelEditor.selectModels")}
                </Button>
            </div>

            <div className="mb-3 rounded-2xl border border-border bg-muted/40 p-4">
                <div className="text-sm font-medium">{t("config.customModels.addTitle", { defaultValue: "添加自定义模型" })}</div>
                <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                    {t("config.customModels.addDescription", {
                        defaultValue: "渠道列表没有的模型可手动登记 ID 并指定能力，加入后出现在模型选择器，生成走本渠道请求路径。自定义工作流属本地形态，本页不做、也不冒充支持。",
                    })}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Input
                        className="min-w-[200px] flex-1"
                        value={customName}
                        placeholder={t("config.customModels.addPlaceholder", { defaultValue: "自定义模型 ID，如 vendor-image-pro" })}
                        onChange={(event) => {
                            setCustomName(event.target.value);
                            setCustomError("");
                        }}
                        onPressEnter={addCustom}
                    />
                    <Segmented value={customCapability} options={capabilityOptions} onChange={(value) => setCustomCapability(value as ModelCapability)} />
                    <Button onClick={addCustom}>{t("config.customModels.addButton", { defaultValue: "添加" })}</Button>
                </div>
                {customError ? <span className="mt-1 block text-xs text-destructive">{customError}</span> : null}
            </div>

            <div className="space-y-1 rounded-2xl border border-border bg-card p-2 text-card-foreground">
                {draft.models.length ? (
                    draft.models.map((model) => (
                        <div key={model.name} className="flex flex-wrap items-center gap-3 rounded-xl px-2 py-1.5 transition-colors hover:bg-accent">
                            <span className="min-w-0 flex-1 truncate text-sm" title={model.name}>
                                {model.name}
                                {model.missing ? (
                                    <span className="ml-2 align-middle">
                                        <StatusTag tone="warning">{t("config.customModels.missingTag", { defaultValue: "渠道未返回/不可用" })}</StatusTag>
                                    </span>
                                ) : null}
                                {model.custom ? (
                                    <span className="ml-2 align-middle">
                                        <StatusTag>{t("config.customModels.customTag", { defaultValue: "自定义" })}</StatusTag>
                                    </span>
                                ) : null}
                            </span>
                            {model.missing ? (
                                <Button size="small" onClick={() => convertToCustom(model.name)}>
                                    {t("config.customModels.convertToCustom", { defaultValue: "转为自定义" })}
                                </Button>
                            ) : null}
                            <div className="flex shrink-0 items-center gap-2">
                                <Segmented size="small" value={model.capability} options={capabilityOptions} onChange={(value) => setCapability(model.name, value as ModelCapability)} />
                                {model.capability === "text" ? (
                                    <Select
                                        size="small"
                                        style={{ width: 118 }}
                                        value={model.vision === undefined ? "auto" : model.vision ? "yes" : "no"}
                                        options={[
                                            { label: t("config.channelEditor.visionAuto"), value: "auto" },
                                            { label: t("config.channelEditor.visionYes"), value: "yes" },
                                            { label: t("config.channelEditor.visionNo"), value: "no" },
                                        ]}
                                        onChange={(value) => setVision(model.name, value as "auto" | "yes" | "no")}
                                    />
                                ) : null}
                                <Button size="small" type={model.script ? "primary" : "default"} ghost={Boolean(model.script)} onClick={() => setScriptTarget({ name: model.name, capability: model.capability, value: model.script || "" })}>
                                    {t(model.script ? "config.channelEditor.scriptReady" : "config.channelEditor.script")}
                                </Button>
                                <Button size="small" danger type="text" icon={<Trash2 className="size-3.5" />} onClick={() => removeModel(model.name)} />
                            </div>
                        </div>
                    ))
                ) : (
                    <div className="px-2 py-8 text-center text-sm text-muted-foreground">{t("config.channelEditor.empty")}</div>
                )}
            </div>

            <ModelSelectModal
                open={selectOpen}
                channel={draft}
                selectedNames={draft.models.map((model) => model.name)}
                missingNames={draft.models.filter((model) => model.missing).map((model) => model.name)}
                onConfirm={applySelection}
                onClose={() => setSelectOpen(false)}
            />

            <ModelScriptEditor
                open={Boolean(scriptTarget)}
                capability={scriptTarget?.capability || "text"}
                modelName={scriptTarget?.name || ""}
                value={scriptTarget?.value || ""}
                onSave={(script) => scriptTarget && setScript(scriptTarget.name, script)}
                onClose={() => setScriptTarget(null)}
            />
        </Drawer>
    );
}
