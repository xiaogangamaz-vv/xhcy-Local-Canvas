import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { App, Button, Input, Modal, Popconfirm, Switch, Tabs } from "antd";
import { AlertTriangle, Download, Puzzle, RefreshCw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { HIGH_RISK_CAPABILITY_KEYS, HOST_GRANTED_CAPABILITIES } from "@/lib/canvas/plugin-admission";
import { installPluginFromUrl, revokePluginTrust, setPluginEnabled, trustPlugin, uninstallPlugin, updatePlugin } from "@/lib/canvas/plugin-loader";
import { fetchOfficialPlugins, hasUpgrade, type OfficialPluginEntry } from "@/lib/canvas/plugin-registry";
import { pendingTrustState, pluginTrustState, type PluginTrustState } from "@/lib/canvas/plugin-trust";
import { useThemeStore } from "@/stores/use-theme-store";
import { usePluginStore, type InstalledPlugin, type PendingPlugin } from "@/stores/canvas/use-plugin-store";

export function CanvasPluginManagerModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { message } = App.useApp();
    const plugins = usePluginStore((state) => state.plugins);
    const pending = usePluginStore((state) => state.pending);
    const trust = usePluginStore((state) => state.trust);
    const loadIssues = usePluginStore((state) => state.loadIssues);
    const [url, setUrl] = useState("");
    const [installing, setInstalling] = useState(false);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [trustTarget, setTrustTarget] = useState<{ pending?: PendingPlugin; record?: InstalledPlugin } | null>(null);
    const [trusting, setTrusting] = useState(false);

    const [official, setOfficial] = useState<OfficialPluginEntry[]>([]);
    const [loadingOfficial, setLoadingOfficial] = useState(false);
    const [officialError, setOfficialError] = useState<string | null>(null);

    const recordById = useMemo(() => new Map(plugins.map((item) => [item.id, item])), [plugins]);
    const pendingByUrl = useMemo(() => new Map(pending.map((item) => [item.url, item])), [pending]);
    const localPlugins = useMemo(() => plugins.filter((item) => item.local), [plugins]);
    const localPending = useMemo(() => pending.filter((item) => item.local), [pending]);
    const thirdPartyPlugins = useMemo(() => plugins.filter((item) => !item.local && !item.official), [plugins]);
    const thirdPartyPending = useMemo(() => pending.filter((item) => !item.local && !item.official), [pending]);
    const stateOf = useCallback((record: InstalledPlugin): PluginTrustState => pluginTrustState(record.id, record.sourceHash, trust, record.admissionErrors), [trust]);

    const loadOfficial = useCallback(async () => {
        setLoadingOfficial(true);
        setOfficialError(null);
        try {
            setOfficial(await fetchOfficialPlugins());
        } catch (error) {
            setOfficialError(error instanceof Error ? error.message : String(error));
        } finally {
            setLoadingOfficial(false);
        }
    }, []);

    // Fetch the official registry when opening the panel, but only if it has not been loaded yet.
    useEffect(() => {
        if (open && official.length === 0 && !loadingOfficial && !officialError) void loadOfficial();
    }, [open, official.length, loadingOfficial, officialError, loadOfficial]);

    // B1：安装只下载登记、不运行代码，装完停在「未信任」态等用户点信任。
    const handleInstallUrl = async () => {
        const target = url.trim();
        if (!target) return;
        setInstalling(true);
        try {
            await installPluginFromUrl(target);
            message.success(t("canvas.plugins.stagedPending"));
            setUrl("");
        } catch (error) {
            message.error(t("canvas.plugins.installFailed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            setInstalling(false);
        }
    };

    const handleInstallOfficial = async (entry: OfficialPluginEntry) => {
        setBusyId(entry.id);
        try {
            await installPluginFromUrl(entry.url, { official: true, declared: { id: entry.id, name: entry.name, version: entry.version, description: entry.description } });
            message.success(t("canvas.plugins.stagedPending"));
        } catch (error) {
            message.error(t("canvas.plugins.installFailed", { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            setBusyId(null);
        }
    };

    const handleTrustConfirm = async () => {
        if (!trustTarget) return;
        setTrusting(true);
        try {
            const result = await trustPlugin(trustTarget.pending ? { pendingUrl: trustTarget.pending.url } : { recordId: trustTarget.record?.id });
            if (result.ok) message.success(t("canvas.plugins.trustedEnabled", { name: result.name || "" }));
            else message.error(t("canvas.plugins.trustRejected"));
            setTrustTarget(null);
        } catch (error) {
            message.error(error instanceof Error ? error.message : String(error));
        } finally {
            setTrusting(false);
        }
    };

    const handleUpdate = async (record: InstalledPlugin) => {
        setBusyId(record.id);
        try {
            const result = await updatePlugin(record);
            message.success(t(result.changed ? "canvas.plugins.updatedNeedsTrust" : "canvas.plugins.updated"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : String(error));
        } finally {
            setBusyId(null);
        }
    };

    const runOnPlugin = async (record: InstalledPlugin, action: () => Promise<void>, successText: string) => {
        setBusyId(record.id);
        try {
            await action();
            message.success(successText);
        } catch (error) {
            message.error(`${error instanceof Error ? error.message : String(error)}`);
        } finally {
            setBusyId(null);
        }
    };

    // B1 信任态徽标：未信任（琥珀）/ 已拒绝（红）/ 已信任（中性）。
    const trustTag = (state: PluginTrustState) => (
        <span
            className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px]"
            style={
                state === "rejected"
                    ? { background: `${theme.error.strong}1f`, color: theme.error.strong }
                    : state === "untrusted"
                      ? { background: "#f59e0b1f", color: "#d97706" }
                      : { background: theme.toolbar.activeBg, color: theme.node.muted }
            }
        >
            {t(state === "rejected" ? "canvas.plugins.trustStateRejected" : state === "untrusted" ? "canvas.plugins.trustStateUntrusted" : "canvas.plugins.trustStateTrusted")}
        </span>
    );

    // Installed plugin actions, by trust state (B1):
    // - untrusted: only the "trust and enable" entry (opens the confirmation with the capability surface);
    // - rejected: no enable path for this source; update/uninstall only;
    // - trusted: enable toggle, revoke-trust, plus update/uninstall for non-local plugins.
    // Highlight the update action when a newer remote version is available.
    const installedControls = (record: InstalledPlugin, upgradable = false) => {
        const state = stateOf(record);
        return (
            <>
                {trustTag(state)}
                {state === "untrusted" ? (
                    <Button type="primary" size="small" loading={busyId === record.id} onClick={() => setTrustTarget({ record })}>
                        {t("canvas.plugins.trustAndEnable")}
                    </Button>
                ) : state === "trusted" ? (
                    <>
                        <Switch size="small" checked={record.enabled} loading={busyId === record.id} onChange={(checked) => runOnPlugin(record, () => setPluginEnabled(record, checked), t(checked ? "canvas.plugins.enabled" : "canvas.plugins.disabled"))} />
                        <Popconfirm
                            title={t("canvas.plugins.revokeTrustTitle")}
                            okText={t("canvas.plugins.revokeTrust")}
                            cancelText={t("canvas.editors.cancel")}
                            onConfirm={() => {
                                revokePluginTrust(record.id);
                                message.success(t("canvas.plugins.trustRevoked"));
                            }}
                        >
                            <Button type="text" size="small" loading={busyId === record.id}>
                                {t("canvas.plugins.revokeTrust")}
                            </Button>
                        </Popconfirm>
                    </>
                ) : null}
                {!record.local && (
                    <>
                        <Button
                            type={upgradable ? "primary" : "text"}
                            size="small"
                            icon={<RefreshCw className="size-4" />}
                            loading={busyId === record.id}
                            title={t(upgradable ? "canvas.plugins.upgradeAvailable" : "canvas.plugins.updateFromSource")}
                            onClick={() => handleUpdate(record)}
                        />
                        <Popconfirm title={t("canvas.plugins.uninstallTitle")} okText={t("canvas.plugins.uninstall")} cancelText={t("canvas.editors.cancel")} onConfirm={() => uninstallPlugin(record.id)}>
                            <Button type="text" size="small" danger icon={<Trash2 className="size-4" />} title={t("canvas.plugins.uninstall")} />
                        </Popconfirm>
                    </>
                )}
            </>
        );
    };

    // Pending (staged, never evaluated) plugin actions: trust entry, or removal when rejected.
    const pendingControls = (item: PendingPlugin) => (
        <>
            {trustTag(pendingTrustState(item.admissionErrors))}
            {pendingTrustState(item.admissionErrors) === "untrusted" ? (
                <Button type="primary" size="small" onClick={() => setTrustTarget({ pending: item })}>
                    {t("canvas.plugins.trustAndEnable")}
                </Button>
            ) : null}
            <Popconfirm title={t("canvas.plugins.uninstallTitle")} okText={t("canvas.plugins.uninstall")} cancelText={t("canvas.editors.cancel")} onConfirm={() => usePluginStore.getState().removePending(item.url)}>
                <Button type="text" size="small" danger icon={<Trash2 className="size-4" />} title={t("canvas.plugins.uninstall")} />
            </Popconfirm>
        </>
    );

    // Add a green dot at the icon's top-right corner when an update is available.
    // A card-colored box shadow separates the dot visually from the icon.
    const withUpgradeDot = (icon: ReactNode) => (
        <span className="relative inline-flex">
            {icon}
            <span className="absolute -right-1 -top-1 size-2 rounded-full" style={{ background: "#22c55e", boxShadow: `0 0 0 2px ${theme.node.fill}` }} title={t("canvas.plugins.newVersion")} />
        </span>
    );

    const versionTag = (version: string) => (
        <span className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px]" style={{ background: theme.toolbar.activeBg, color: theme.node.muted }}>
            v{version}
        </span>
    );

    const emptyHint = (text: string) => (
        <div className="py-10 text-center text-sm" style={{ color: theme.node.muted }}>
            {text}
        </div>
    );

    const capabilityChip = (key: string) => {
        const high = HIGH_RISK_CAPABILITY_KEYS.has(key);
        return (
            <span key={key} className="rounded-full px-1.5 py-0.5 text-[10px]" style={high ? { background: `${theme.error.strong}1f`, color: theme.error.strong } : { background: theme.toolbar.activeBg, color: theme.node.muted }}>
                {t(`canvas.plugins.capabilities.${key}`)}
            </span>
        );
    };

    // Admission detail under each installed row: load failure first (red), then the derived
    // capability surface, the self-declared permissions and any admission warnings.
    const pluginDetails = (record: InstalledPlugin) => {
        const hasAdmission = Array.isArray(record.capabilities);
        if (!record.loadError && !hasAdmission && !record.admissionErrors?.length) return null;
        return (
            <div className="space-y-1 px-3 pb-1 pt-1.5 text-xs leading-5">
                {record.admissionErrors?.length ? (
                    <div style={{ color: theme.error.strong }}>
                        {t("canvas.plugins.admissionErrorsLabel")}：{record.admissionErrors.join("；")}
                    </div>
                ) : null}
                {record.loadError ? (
                    <div style={{ color: theme.error.strong }}>
                        {t("canvas.plugins.loadErrorLabel")}：{record.loadError}
                    </div>
                ) : null}
                {hasAdmission ? (
                    <>
                        <div className="flex flex-wrap items-center gap-1">
                            <span style={{ color: theme.node.muted }}>{t("canvas.plugins.capabilitySurface")}：</span>
                            {(record.capabilities || []).map(capabilityChip)}
                        </div>
                        <div style={{ color: theme.node.muted }}>
                            {t("canvas.plugins.declaredPermissions")}：
                            {record.permissions?.length ? record.permissions.map((permission) => t(`canvas.plugins.permissions.${permission}`)).join("、") : t("canvas.plugins.noDeclaredPermissions")}
                        </div>
                        {(record.admissionWarnings || []).map((warning) => (
                            <div key={warning} className="text-amber-600 dark:text-amber-500">
                                {t("canvas.plugins.admissionWarning", { warning })}
                            </div>
                        ))}
                    </>
                ) : null}
            </div>
        );
    };

    const installedRow = (record: InstalledPlugin) => (
        <div key={record.id}>
            {row(record.id, <Puzzle className="size-4" />, record.name, record.version, record.description || record.url, installedControls(record))}
            {pluginDetails(record)}
        </div>
    );

    // Pending row: only declared metadata (registry) or the URL itself — the plugin object
    // does not exist yet because nothing has been evaluated.
    const pendingRow = (item: PendingPlugin) => (
        <div key={item.url}>
            {row(item.url, <Puzzle className="size-4" />, item.declared?.name || t("canvas.plugins.pendingName"), item.declared?.version || "—", item.declared?.description || item.url, pendingControls(item))}
            {item.admissionErrors?.length ? (
                <div className="space-y-1 px-3 pb-1 pt-1.5 text-xs leading-5" style={{ color: theme.error.strong }}>
                    {t("canvas.plugins.admissionErrorsLabel")}：{item.admissionErrors.join("；")}
                </div>
            ) : null}
        </div>
    );

    // Shared plugin row: icon, title with name and version, description, and actions.
    const row = (key: string, icon: ReactNode, name: string, version: string, subtitle: string | undefined, right: ReactNode) => (
        <div key={key} className="flex items-center gap-3 rounded-xl border px-3 py-2.5" style={{ borderColor: theme.node.stroke, background: theme.node.fill }}>
            <span className="grid size-9 shrink-0 place-items-center rounded-lg text-base" style={{ background: theme.toolbar.activeBg, color: theme.node.muted }}>
                {icon}
            </span>
            <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2 text-sm font-medium" style={{ color: theme.node.text }}>
                    <span className="truncate">{name}</span>
                    {versionTag(version)}
                </div>
                {subtitle ? (
                    <div className="mt-0.5 truncate text-xs" style={{ color: theme.node.muted }}>
                        {subtitle}
                    </div>
                ) : null}
            </div>
            {right}
        </div>
    );

    const officialTab = (
        <div className="space-y-2">
            <div className="flex items-center justify-between">
                <div className="text-xs" style={{ color: theme.node.muted }}>
                    {t("canvas.plugins.officialDescription")}
                </div>
                <Button type="text" size="small" icon={<RefreshCw className={`size-4 ${loadingOfficial ? "animate-spin" : ""}`} />} onClick={loadOfficial} disabled={loadingOfficial}>
                    {t("canvas.plugins.refresh")}
                </Button>
            </div>
            {officialError ? (
                <div className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                    {t("canvas.plugins.loadFailed", { error: officialError })}
                </div>
            ) : loadingOfficial && official.length === 0 ? (
                emptyHint(t("canvas.plugins.loadingOfficial"))
            ) : official.length === 0 ? (
                emptyHint(t("canvas.plugins.noOfficial"))
            ) : (
                <div className="thin-scrollbar max-h-[46vh] space-y-2 overflow-auto">
                    {official.map((entry) => {
                        const record = recordById.get(entry.id);
                        const staged = pendingByUrl.get(entry.url);
                        // Show the update dot and highlight the action when the remote version is newer.
                        const upgradable = Boolean(record && hasUpgrade(record.version, entry.version));
                        const icon = entry.icon || <Puzzle className="size-4" />;
                        return row(
                            entry.id,
                            upgradable ? withUpgradeDot(icon) : icon,
                            entry.name,
                            // Show local and remote versions in the title so the update target is explicit.
                            upgradable && record ? `${record.version} → ${entry.version}` : entry.version,
                            entry.description,
                            record ? (
                                installedControls(record, upgradable)
                            ) : staged ? (
                                pendingControls(staged)
                            ) : (
                                <Button type="primary" size="small" icon={<Download className="size-4" />} loading={busyId === entry.id} onClick={() => handleInstallOfficial(entry)}>
                                    {t("canvas.plugins.install")}
                                </Button>
                            ),
                        );
                    })}
                </div>
            )}
        </div>
    );

    const localTab = (
        <div className="thin-scrollbar max-h-[52vh] space-y-2 overflow-auto">
            {localPlugins.length === 0 && localPending.length === 0 ? emptyHint(t("canvas.plugins.noLocal")) : [...localPending.map(pendingRow), ...localPlugins.map(installedRow)]}
        </div>
    );

    const thirdPartyTab = (
        <div className="space-y-3">
            <div className="flex gap-2">
                <Input placeholder={t("canvas.plugins.urlPlaceholder")} value={url} onChange={(event) => setUrl(event.target.value)} onPressEnter={handleInstallUrl} allowClear />
                <Button type="primary" loading={installing} onClick={handleInstallUrl} icon={<Puzzle className="size-4" />}>
                    {t("canvas.plugins.install")}
                </Button>
            </div>
            <div className="thin-scrollbar max-h-[42vh] space-y-2 overflow-auto">
                {thirdPartyPlugins.length === 0 && thirdPartyPending.length === 0 ? emptyHint(t("canvas.plugins.noThirdParty")) : [...thirdPartyPending.map(pendingRow), ...thirdPartyPlugins.map(installedRow)]}
            </div>
        </div>
    );

    const tabs = [
        { key: "official", label: t("canvas.plugins.official"), children: officialTab },
        ...(localPlugins.length > 0 || localPending.length > 0 ? [{ key: "local", label: t("canvas.plugins.local"), children: localTab }] : []),
        { key: "third", label: t("canvas.plugins.thirdParty"), children: thirdPartyTab },
    ];

    const manager = (
        <Modal title={t("canvas.plugins.title")} open={open} onCancel={onClose} footer={null} centered width={640}>
            <div className="space-y-3">
                <div className="flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-5" style={{ borderColor: "#f59e0b55", background: "#f59e0b14", color: theme.node.text }}>
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
                    <span>
                        {t("canvas.plugins.warning")}
                        <br />
                        {t("canvas.plugins.warningTier")}
                    </span>
                </div>
                {Object.keys(loadIssues).length ? (
                    <div className="space-y-1 rounded-lg border px-3 py-2 text-xs leading-5" style={{ borderColor: `${theme.error.strong}55`, color: theme.node.text }}>
                        <div className="font-medium" style={{ color: theme.error.strong }}>
                            {t("canvas.plugins.loadIssuesTitle", { count: Object.keys(loadIssues).length })}
                        </div>
                        {Object.entries(loadIssues).map(([url, error]) => (
                            <div key={url} className="break-all">
                                {url}：{error}
                            </div>
                        ))}
                    </div>
                ) : null}
                <Tabs defaultActiveKey="official" items={tabs} />
            </div>
        </Modal>
    );

    // B1 信任确认：点「信任并启用」前把宿主恒开放能力面（高危标红）、同权运行警告与
    // 上一版本的准入提示（源码变化后重新信任时）摆到用户面前，确认才触发同意求值。
    const trustConfirm = (
        <Modal
            title={t("canvas.plugins.trustConfirmTitle")}
            open={!!trustTarget}
            onCancel={() => setTrustTarget(null)}
            onOk={handleTrustConfirm}
            okText={t("canvas.plugins.trustAndEnable")}
            cancelText={t("canvas.editors.cancel")}
            confirmLoading={trusting}
            centered
            width={560}
        >
            {trustTarget ? (
                <div className="space-y-2 text-sm leading-6" style={{ color: theme.node.text }}>
                    <div className="font-medium">
                        {trustTarget.pending ? trustTarget.pending.declared?.name || t("canvas.plugins.pendingName") : trustTarget.record?.name}
                        <span className="ml-2 text-xs font-normal" style={{ color: theme.node.muted }}>
                            {trustTarget.pending ? trustTarget.pending.url : trustTarget.record?.url}
                        </span>
                    </div>
                    <div className="flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-5" style={{ borderColor: "#f59e0b55", background: "#f59e0b14" }}>
                        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
                        <span>{t("canvas.plugins.trustWarning")}</span>
                    </div>
                    <div className="text-xs" style={{ color: theme.node.muted }}>
                        {t("canvas.plugins.trustCapabilityNote")}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">{HOST_GRANTED_CAPABILITIES.map((capability) => capabilityChip(capability.key))}</div>
                    <div className="text-xs" style={{ color: theme.node.muted }}>
                        {t("canvas.plugins.trustExtraNote")}
                    </div>
                    {trustTarget.record?.capabilities?.length ? (
                        <>
                            <div className="text-xs text-amber-600 dark:text-amber-500">{t("canvas.plugins.trustStaleNote")}</div>
                            {(trustTarget.record.admissionWarnings || []).map((warning) => (
                                <div key={warning} className="text-xs text-amber-600 dark:text-amber-500">
                                    {t("canvas.plugins.admissionWarning", { warning })}
                                </div>
                            ))}
                        </>
                    ) : null}
                </div>
            ) : null}
        </Modal>
    );

    return (
        <>
            {manager}
            {trustConfirm}
        </>
    );
}
