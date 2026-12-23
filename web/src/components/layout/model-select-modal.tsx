import { App, Button, Checkbox, Input, Modal } from "antd";
import { RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PanelEmpty, PanelTabs, StatusTag } from "@/components/panel-ui";
import { fetchAgentModelList } from "@/services/api/canvas-agent";
import { fetchChannelModels } from "@/services/api/image";
import { useAgentStore } from "@/stores/use-agent-store";
import type { ModelChannel } from "@/stores/use-config-store";

// Channel model selector: fetch upstream models or add them manually, then include checked models in the channel list.
// onConfirm 回传本次拉取名单（null=没拉取）与手动名单，渠道编辑器据此对账：
// 已配置但拉取未返回的标「渠道未返回/不可用」保留，手动的转自定义模型。
export function ModelSelectModal({
    open,
    channel,
    selectedNames,
    missingNames = [],
    onConfirm,
    onClose,
}: {
    open: boolean;
    channel: ModelChannel | null;
    selectedNames: string[];
    missingNames?: string[];
    onConfirm: (names: string[], fetchedNames: string[] | null, manualNames: string[]) => void;
    onClose: () => void;
}) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const [existing, setExisting] = useState<string[]>([]);
    const [fetched, setFetched] = useState<string[]>([]);
    const [fetchedOnce, setFetchedOnce] = useState(false);
    const [manualNames, setManualNames] = useState<string[]>([]);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [activeTab, setActiveTab] = useState("new");
    const [search, setSearch] = useState("");
    const [manual, setManual] = useState("");
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!open) return;
        setExisting(selectedNames);
        setFetched([]);
        setFetchedOnce(false);
        setManualNames([]);
        setSelected(new Set(selectedNames));
        setActiveTab(selectedNames.length ? "existing" : "new");
        setSearch("");
        setManual("");
    }, [open, selectedNames]);

    // 本次拉取未返回的已配置模型（手动转自定义的不算缺失）；未拉取时沿用打开时的缺失标注。
    const missingAfterFetch = fetchedOnce ? existing.filter((name) => !fetched.includes(name) && !manualNames.includes(name)) : missingNames;

    const currentList = activeTab === "new" ? fetched : existing;
    const visibleList = useMemo(() => {
        const keyword = search.trim().toLowerCase();
        return keyword ? currentList.filter((name) => name.toLowerCase().includes(keyword)) : currentList;
    }, [currentList, search]);
    const visibleSelectedCount = visibleList.filter((name) => selected.has(name)).length;

    const toggle = (name: string, checked: boolean) =>
        setSelected((current) => {
            const next = new Set(current);
            if (checked) next.add(name);
            else next.delete(name);
            return next;
        });

    const selectVisible = (checked: boolean) =>
        setSelected((current) => {
            const next = new Set(current);
            visibleList.forEach((name) => (checked ? next.add(name) : next.delete(name)));
            return next;
        });

    const addManual = () => {
        const name = manual.trim();
        if (!name) return;
        if (!fetched.includes(name) && !existing.includes(name)) setFetched((current) => [name, ...current]);
        setManualNames((current) => (current.includes(name) ? current : [...current, name]));
        setSelected((current) => new Set(current).add(name));
        setManual("");
        setActiveTab("new");
    };

    const fetchModels = async () => {
        if (!channel) return;
        if (!channel.baseUrl.trim() || !channel.apiKey.trim()) {
            message.error(t("config.modelSelect.missingConfig"));
            return;
        }
        setLoading(true);
        try {
            let models: string[];
            try {
                models = await fetchChannelModels(channel);
            } catch (directError) {
                // 浏览器直连常被模型服务的跨域/Cloudflare 挡住：本地 Agent 已连接时改走 Agent 代拉，两边都失败才报直连的错误。
                const agent = useAgentStore.getState();
                const endpoint = agent.url.trim().replace(/\/$/, "");
                const agentToken = agent.token.trim();
                if (!endpoint || !agentToken || channel.apiFormat === "gemini") throw directError;
                models = await fetchAgentModelList(endpoint, agentToken, channel.baseUrl, channel.apiKey);
            }
            setFetched(models);
            setFetchedOnce(true);
            setActiveTab("new");
            message.success(t("config.modelSelect.fetched", { count: models.length }));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("config.modelSelect.fetchFailed"));
        } finally {
            setLoading(false);
        }
    };

    const confirm = () => {
        const ordered = [...existing, ...fetched].filter((name, index, list) => list.indexOf(name) === index).filter((name) => selected.has(name));
        onConfirm(ordered, fetchedOnce ? fetched : null, manualNames);
        onClose();
    };

    return (
        <Modal
            open={open}
            width={880}
            centered
            onCancel={onClose}
            title={
                <span>
                    {t("config.modelSelect.title")} <span className="ml-2 text-xs font-normal text-muted-foreground">{t("config.modelSelect.selected", { selected: selected.size, total: new Set([...existing, ...fetched]).size })}</span>
                </span>
            }
            styles={{ body: { maxHeight: "62vh", overflowY: "auto" } }}
            classNames={{ body: "thin-scrollbar" }}
            footer={[
                <Button key="cancel" onClick={onClose}>
                    {t("common.cancel")}
                </Button>,
                <Button key="confirm" type="primary" onClick={confirm}>
                    {t("config.modelSelect.confirm")}
                </Button>,
            ]}
        >
            <div className="flex flex-wrap items-center gap-3">
                <Input className="min-w-[200px] flex-1" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("config.modelSelect.search")} prefix={<Search className="size-4 text-muted-foreground" />} allowClear />
                <Input className="min-w-[180px] flex-1" value={manual} onChange={(event) => setManual(event.target.value)} onPressEnter={addManual} placeholder={t("config.modelSelect.modelName")} />
                <Button onClick={addManual}>{t("config.modelSelect.add")}</Button>
                <Button icon={<RefreshCw className="size-4" />} loading={loading} onClick={() => void fetchModels()}>
                    {t("config.modelSelect.fetch")}
                </Button>
            </div>
            <div className="mt-2 text-xs leading-5 text-muted-foreground">{t("config.modelSelect.description")}</div>
            {missingAfterFetch.length ? (
                <div role="alert" className="mt-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-700 dark:text-amber-300">
                    {t("config.customModels.missingNotice", {
                        count: missingAfterFetch.length,
                        names: missingAfterFetch.join("、"),
                        defaultValue: "{{count}} 个已配置模型渠道未返回（{{names}}）：保留勾选将标「渠道未返回/不可用」留在列表里，不会静默消失；取消勾选则移除，手动输入同名可转为自定义模型继续用。",
                    })}
                </div>
            ) : null}

            <div className="mt-4">
                <PanelTabs
                    activeKey={activeTab}
                    onChange={setActiveTab}
                    items={[
                        { key: "new", label: t("config.modelSelect.fetchedTab", { count: fetched.length }) },
                        { key: "existing", label: t("config.modelSelect.existingTab", { count: existing.length }) },
                    ]}
                />
            </div>
            <div className="mb-3 flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">{t("config.modelSelect.visibleSelected", { selected: visibleSelectedCount, total: visibleList.length })}</span>
                <div className="flex gap-2">
                    <Button size="small" disabled={!visibleList.length} onClick={() => selectVisible(true)}>
                        {t("config.modelSelect.selectVisible")}
                    </Button>
                    <Button size="small" disabled={!visibleSelectedCount} onClick={() => selectVisible(false)}>
                        {t("config.modelSelect.clearVisible")}
                    </Button>
                </div>
            </div>

            {visibleList.length ? (
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    {visibleList.map((name) => (
                        <Checkbox
                            key={name}
                            checked={selected.has(name)}
                            onChange={(event) => toggle(name, event.target.checked)}
                            className={`rounded-xl border px-3 py-2 transition-colors hover:bg-accent ${selected.has(name) ? "border-foreground/50 bg-accent" : "border-border"}`}
                        >
                            <span className="truncate" title={name}>
                                {name}
                                {missingAfterFetch.includes(name) ? (
                                    <span className="ml-2 align-middle">
                                        <StatusTag tone="warning">{t("config.customModels.missingTag", { defaultValue: "渠道未返回/不可用" })}</StatusTag>
                                    </span>
                                ) : null}
                                {manualNames.includes(name) ? (
                                    <span className="ml-2 align-middle">
                                        <StatusTag>{t("config.customModels.customTag", { defaultValue: "自定义" })}</StatusTag>
                                    </span>
                                ) : null}
                            </span>
                        </Checkbox>
                    ))}
                </div>
            ) : (
                <PanelEmpty title={t(activeTab === "new" ? "config.modelSelect.fetchedEmpty" : "config.modelSelect.existingEmpty")} />
            )}
        </Modal>
    );
}
