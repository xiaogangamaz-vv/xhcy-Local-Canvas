import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, App, Button, Input } from "antd";
import { Clapperboard, Download, FileUp, Landmark, LayoutTemplate, Plus, Search, ShoppingBag, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { readZip } from "@/lib/zip";
import { setMediaBlob } from "@/services/file-storage";
import { setImageBlob } from "@/services/image-storage";
import { CanvasDeleteProjectsDialog } from "@/components/canvas/canvas-delete-projects-dialog";
import { FilterChip, PanelEmpty } from "@/components/panel-ui";
import { CanvasProjectCard } from "@/components/canvas/canvas-project-card";
import { sanitizeProjectData, summarizeSanitizeReports, validateCanvasExportFile, type SanitizeReport } from "@/lib/canvas/canvas-project-sanitize";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { hasAgentUrlBootstrap } from "@/lib/agent/agent-url-bootstrap";
import { setPendingAgentMessage } from "@/lib/canvas/pending-agent-message";
import { buildProjectTemplate, type ProjectTemplateId } from "@/lib/canvas/project-templates";

export default function CanvasPage() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const inputRef = useRef<HTMLInputElement>(null);
    const autoOpenRef = useRef(false);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const saveError = useCanvasStore((state) => state.saveError);
    const saveConflict = useCanvasStore((state) => state.saveConflict);
    const resolveSaveConflict = useCanvasStore((state) => state.resolveSaveConflict);
    const projects = useCanvasStore((state) => state.projects);
    const createProject = useCanvasStore((state) => state.createProject);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const importProject = useCanvasStore((state) => state.importProject);
    const selectedIds = useCanvasUiStore((state) => state.selectedProjectIds);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const [projectQuery, setProjectQuery] = useState("");
    const [projectSort, setProjectSort] = useState<"updated" | "oldest" | "title">("updated");
    const visibleProjects = projects
        .filter((project) => !projectQuery.trim() || project.title.toLowerCase().includes(projectQuery.trim().toLowerCase()))
        .slice()
        .sort((a, b) => (projectSort === "title" ? a.title.localeCompare(b.title) : projectSort === "oldest" ? Date.parse(a.updatedAt) - Date.parse(b.updatedAt) : Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));

    const mode = searchParams.get("mode");
    const agentMode = mode === "new" || mode === "recent" || mode === "choose";
    const agentQuery = agentMode ? `?${searchParams.toString()}` : "";
    const enterProject = (id: string) => {
        const agentHash = hasAgentUrlBootstrap(window.location.hash) ? window.location.hash : "";
        navigate(`/canvas/${id}${agentQuery}${agentHash}`, { replace: Boolean(agentHash) });
    };
    const createAndEnter = () => enterProject(createProject(t("canvas.defaultTitle", { count: projects.length + 1 })));
    // 一句话入口：建新项目 → 把这句话存为该项目的待发消息 → 进项目页，面板打开后自动作为首条消息发出。
    const [sentence, setSentence] = useState("");
    const startFromSentence = async () => {
        const text = sentence.trim();
        if (!text) return;
        const id = createProject(t("canvas.defaultTitle", { count: projects.length + 1 }));
        await setPendingAgentMessage(id, text);
        enterProject(id);
    };
    // 起手模板（G3）：构造器是 project-templates 的纯函数，这里只负责走既有建项目路径落盘——
    // 建项目 → 有预置内容则 updateProject 写入节点/连线 → 有待发消息则暂存 → 进项目。
    // 江南古镇沿用 M1 口径：项目名走默认标题、只带待发消息（构造器内单一出处）。
    const startFromTemplate = async (templateId: ProjectTemplateId) => {
        if (templateId === "blank") {
            createAndEnter();
            return;
        }
        const title = templateId === "storyboard-short" ? t("canvas.templates.storyboardShort.title") : templateId === "ecommerce-set" ? t("canvas.templates.ecommerceSet.title") : t("canvas.defaultTitle", { count: projects.length + 1 });
        const id = createProject(title);
        const build = buildProjectTemplate(templateId, {
            script: t("canvas.templates.nodes.script"),
            storyboardBoard: t("canvas.templates.nodes.storyboardBoard"),
            config: t("canvas.templates.nodes.config"),
            productImage: t("canvas.templates.nodes.productImage"),
            sellingPoints: t("canvas.templates.nodes.sellingPoints"),
        });
        if (build.nodes.length || build.connections.length) updateProject(id, { nodes: build.nodes, connections: build.connections });
        if (build.pendingAgentMessage) await setPendingAgentMessage(id, build.pendingAgentMessage);
        enterProject(id);
    };
    const importCanvas = async (file?: File) => {
        if (!file) return;
        try {
            const zip = await readZip(file);
            const projectFile = zip.get("projects.json");
            if (!projectFile) throw new Error("压缩包里缺少 projects.json");
            let parsed: unknown;
            try {
                parsed = JSON.parse(await projectFile.text());
            } catch {
                throw new Error("projects.json 不是有效的 JSON");
            }
            const validation = validateCanvasExportFile(parsed);
            if (!validation.ok) throw new Error(validation.reason);
            const data = validation.file;
            const missingMedia: string[] = [];
            const sizeMismatch: string[] = [];
            await Promise.all(
                data.projects.flatMap((project) =>
                    project.files.map(async (item) => {
                        const blob = zip.get(item.path);
                        if (!blob) {
                            missingMedia.push(item.storageKey);
                            return;
                        }
                        // B5 恢复核对：清单字节与包内实际不一致要点名，不显示完整恢复。
                        if (typeof item.bytes === "number" && blob.size !== item.bytes) sizeMismatch.push(`${item.storageKey}（清单 ${item.bytes} 字节，包内 ${blob.size} 字节）`);
                        const typedBlob = blob.type ? blob : blob.slice(0, blob.size, item.mimeType);
                        await (item.storageKey.startsWith("image:") ? setImageBlob(item.storageKey, typedBlob) : setMediaBlob(item.storageKey, typedBlob));
                    }),
                ),
            );
            const reports: SanitizeReport[] = [];
            data.projects.forEach((item) => {
                const { project, report } = sanitizeProjectData(item.project);
                reports.push(report);
                importProject(project);
            });
            message.success(t("canvas.imported", { count: data.projects.length }));
            const summary = summarizeSanitizeReports(reports);
            if (summary) message.warning(`导入时已自动处理坏数据：${summary}`);
            if (missingMedia.length) message.warning(`有 ${missingMedia.length} 个媒体文件在压缩包中缺失，对应节点将显示为空：${missingMedia.join("、")}`);
            if (sizeMismatch.length) message.warning(`有 ${sizeMismatch.length} 个媒体文件字节与清单不一致，恢复不完整：${sizeMismatch.join("、")}`);
        } catch (error) {
            message.error(`${t("canvas.importFailed")}：${error instanceof Error ? error.message : String(error)}`);
        } finally {
            if (inputRef.current) inputRef.current.value = "";
        }
    };
    const exportSelected = async () => {
        const { missing } = await exportCanvasProjects(
            projects.filter((project) => selectedIds.includes(project.id)),
            `${t("canvas.title")}-${selectedIds.length}`,
        );
        if (missing.length) message.warning(`导出完成，但有 ${missing.length} 个媒体文件读取不到、未打包：${missing.map((item) => `${item.projectTitle}（${item.storageKey}）`).join("、")}`);
    };

    useEffect(() => {
        if (!hydrated || autoOpenRef.current || (mode !== "new" && mode !== "recent")) return;
        autoOpenRef.current = true;
        enterProject(mode === "new" ? createProject(t("canvas.defaultTitle", { count: projects.length + 1 })) : projects[0]?.id || createProject(t("canvas.defaultTitle", { count: projects.length + 1 })));
    }, [createProject, hydrated, mode, projects, t]);

    if (hydrated && (mode === "new" || mode === "recent")) return <main className="flex h-full items-center justify-center bg-background text-sm text-muted-foreground">{t("canvas.opening")}</main>;

    return (
        <main className="thin-scrollbar h-full overflow-auto bg-background text-foreground">
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-10">
                <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
                    <div>
                        <p className="text-xs tracking-wide text-muted-foreground">{t("canvas.library")}</p>
                        <h1 className="mt-3 text-3xl font-semibold">{t("canvas.title")}</h1>
                    </div>
                    <div className="flex items-center gap-2">
                        {selectedIds.length ? (
                            <>
                                <Button disabled={!hydrated} icon={<Download className="size-4" />} onClick={() => void exportSelected()}>
                                    {t("canvas.exportSelected")}
                                </Button>
                                <Button disabled={!hydrated} onClick={() => setDeleteIds(selectedIds)}>
                                    {t("canvas.deleteSelected")}
                                </Button>
                            </>
                        ) : null}
                        {projects.length ? (
                            <Button disabled={!hydrated} onClick={() => setDeleteIds(projects.map((project) => project.id))}>
                                {t("canvas.deleteAll")}
                            </Button>
                        ) : null}
                        <Button disabled={!hydrated} icon={<FileUp className="size-4" />} onClick={() => inputRef.current?.click()}>
                            {t("canvas.import")}
                        </Button>
                        <Button disabled={!hydrated} type="primary" icon={<Plus className="size-4" />} onClick={createAndEnter}>
                            {t("canvas.create")}
                        </Button>
                    </div>
                </header>

                {saveError ? <Alert type="error" showIcon message={`保存失败：最近的修改未保存（${saveError}）`} action={<Button size="small" danger onClick={() => void exportCanvasProjects(useCanvasStore.getState().projects, "救援副本-未保存项目")}>导出救援副本</Button>} /> : null}
                {saveConflict ? (
                    <Alert
                        type="warning"
                        showIcon
                        message={`保存冲突：项目「${saveConflict.titles.join("、")}」已被另一个标签页修改，本页的修改尚未保存，继续保存将覆盖对方的版本。`}
                        action={
                            <span className="flex gap-2">
                                <Button size="small" danger onClick={() => resolveSaveConflict("overwrite")}>
                                    仍然覆盖保存
                                </Button>
                                <Button size="small" onClick={() => resolveSaveConflict("reload")}>
                                    放弃本页修改并重新加载
                                </Button>
                            </span>
                        }
                    />
                ) : null}

                {hydrated ? (
                    <section className="flex flex-col gap-4">
                        {/* 一句话入口（M1）：文案走 canvas.oneSentence.* / canvas.jiangnanTemplate.* */}
                        <div className="flex flex-wrap items-center gap-2">
                            <Input
                                className="min-w-64 flex-1"
                                value={sentence}
                                onChange={(event) => setSentence(event.target.value)}
                                onPressEnter={() => void startFromSentence()}
                                placeholder={t("canvas.oneSentence.placeholder")}
                                prefix={<Sparkles className="size-4 text-muted-foreground" />}
                            />
                            <Button type="primary" disabled={!sentence.trim()} onClick={() => void startFromSentence()}>
                                {t("canvas.oneSentence.start")}
                            </Button>
                        </div>
                        {/* 起手模板（G3）：四张模板卡，江南古镇沿用 M1 的待发消息口径。 */}
                        <div className="flex flex-col gap-2">
                            <p className="text-xs text-muted-foreground">{t("canvas.templates.title")}</p>
                            <div className="grid gap-3 sm:grid-cols-2">
                                {(
                                    [
                                        { id: "blank", icon: LayoutTemplate, title: t("canvas.templates.blank.title"), description: t("canvas.templates.blank.description") },
                                        { id: "storyboard-short", icon: Clapperboard, title: t("canvas.templates.storyboardShort.title"), description: t("canvas.templates.storyboardShort.description") },
                                        { id: "ecommerce-set", icon: ShoppingBag, title: t("canvas.templates.ecommerceSet.title"), description: t("canvas.templates.ecommerceSet.description") },
                                        { id: "jiangnan-town", icon: Landmark, title: t("canvas.jiangnanTemplate.title"), description: t("canvas.jiangnanTemplate.description") },
                                    ] as const
                                ).map(({ id, icon: Icon, title, description }) => (
                                    <button
                                        key={id}
                                        type="button"
                                        onClick={() => void startFromTemplate(id)}
                                        className="flex items-center gap-4 rounded-3xl border border-border bg-card px-5 py-4 text-left text-card-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                                    >
                                        <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-muted text-muted-foreground">
                                            <Icon className="size-5" />
                                        </span>
                                        <span>
                                            <span className="block font-medium">{title}</span>
                                            <span className="mt-1 block text-sm text-muted-foreground">{description}</span>
                                        </span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    </section>
                ) : null}

                {!hydrated ? (
                    <section className="flex min-h-[360px] items-center justify-center rounded-3xl border border-dashed border-border bg-muted/30 text-sm text-muted-foreground">{t("canvas.loading")}</section>
                ) : projects.length ? (
                    <section className="flex flex-col gap-4">
                        <div className="flex flex-wrap items-center gap-3">
                            <Input
                                className="w-64"
                                value={projectQuery}
                                onChange={(event) => setProjectQuery(event.target.value)}
                                placeholder={t("canvas.projectSearch", { defaultValue: "搜索项目" })}
                                prefix={<Search className="size-4 text-muted-foreground" />}
                                allowClear
                            />
                            <div className="flex items-center gap-1.5">
                                <span className="text-xs text-muted-foreground">{t("assets.sort.label")}</span>
                                {(
                                    [
                                        { value: "updated", label: t("canvas.projectSort.updated", { defaultValue: "最近更新" }) },
                                        { value: "oldest", label: t("canvas.projectSort.oldest", { defaultValue: "最早更新" }) },
                                        { value: "title", label: t("canvas.projectSort.title", { defaultValue: "按名称" }) },
                                    ] as const
                                ).map((option) => (
                                    <FilterChip key={option.value} active={projectSort === option.value} onClick={() => setProjectSort(option.value)}>
                                        {option.label}
                                    </FilterChip>
                                ))}
                            </div>
                            <span className="ml-auto text-xs text-muted-foreground">{t("canvas.projectCount", { count: visibleProjects.length, defaultValue: "共 {{count}} 个项目" })}</span>
                        </div>
                        {visibleProjects.length ? (
                            <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                                {visibleProjects.map((project) => (
                                    <CanvasProjectCard key={project.id} project={project} />
                                ))}
                            </div>
                        ) : (
                            <PanelEmpty title={t("canvas.projectNoMatch", { defaultValue: "没有匹配的项目" })} description={t("canvas.projectNoMatchHint", { defaultValue: "换个关键词试试，或清空搜索看全部项目" })} />
                        )}
                    </section>
                ) : (
                    <PanelEmpty
                        className="min-h-[360px]"
                        title={t("canvas.empty")}
                        description={t("canvas.emptyDescription")}
                        action={
                            <Button type="primary" icon={<Plus className="size-4" />} onClick={createAndEnter}>
                                {t("canvas.create")}
                            </Button>
                        }
                    />
                )}
            </div>

            <input ref={inputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importCanvas(event.target.files?.[0])} />
            <CanvasDeleteProjectsDialog />
        </main>
    );
}
