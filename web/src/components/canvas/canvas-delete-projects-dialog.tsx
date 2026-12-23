import { App, Button, Modal } from "antd";
import { useTranslation } from "react-i18next";

import { addProjectToTrash } from "@/lib/canvas/project-versions";
import { useAssetStore } from "@/stores/use-asset-store";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";

export function CanvasDeleteProjectsDialog() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const ids = useCanvasUiStore((state) => state.deleteProjectIds);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const removeSelectedIds = useCanvasUiStore((state) => state.removeSelectedProjectIds);
    const deleteProjects = useCanvasStore((state) => state.deleteProjects);
    const cleanupImages = useAssetStore((state) => state.cleanupImages);
    const confirm = async () => {
        // 删除先进回收站（30 天内可恢复）；写回收站失败时中断删除，不先删后写丢数据。
        const projects = useCanvasStore.getState().projects.filter((project) => ids.includes(project.id));
        try {
            for (const project of projects) {
                await addProjectToTrash(project);
            }
        } catch (error) {
            message.error(t("history.error.operationFailed", { message: error instanceof Error ? error.message : String(error) }));
            return;
        }
        deleteProjects(ids);
        cleanupImages();
        removeSelectedIds(ids);
        setDeleteIds([]);
    };

    return (
        <Modal
            title={t("canvas.project.deleteTitle")}
            open={ids.length > 0}
            centered
            onCancel={() => setDeleteIds([])}
            footer={
                <>
                    <Button onClick={() => setDeleteIds([])}>{t("common.cancel")}</Button>
                    <Button danger type="primary" onClick={() => void confirm()}>
                        {t("common.delete")}
                    </Button>
                </>
            }
        >
            <p className="text-sm leading-6 text-muted-foreground">{t("canvas.project.deleteDescription", { count: ids.length })}</p>
        </Modal>
    );
}
