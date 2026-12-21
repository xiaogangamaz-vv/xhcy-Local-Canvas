import { useState } from "react";
import { Button, Tooltip } from "antd";
import { BookOpen } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PromptSelectDialog } from "@/components/prompts/prompt-select-dialog";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export function CanvasPromptLibrary({ onSelect, buttonClassName }: { onSelect: (prompt: string) => void; buttonClassName?: string }) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <>
            <Tooltip title={t("navigation.prompts")}>
                <Button
                    type="text"
                    className={buttonClassName || "!h-9 !w-9 !min-w-9 shrink-0 !rounded-xl !p-0"}
                    style={{ background: theme.node.fill, color: theme.node.text }}
                    icon={<BookOpen className="size-4" />}
                    onClick={() => setOpen(true)}
                    aria-label={t("navigation.prompts")}
                />
            </Tooltip>
            <PromptSelectDialog open={open} onOpenChange={setOpen} onSelect={onSelect} />
        </>
    );
}
