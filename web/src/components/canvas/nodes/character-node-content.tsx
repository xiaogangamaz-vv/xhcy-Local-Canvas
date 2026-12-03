import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, RefreshCw } from "lucide-react";

import { imageMetadata } from "@/lib/canvas/canvas-node-factory";
import { uploadImage } from "@/services/image-storage";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";

/** 角色卡：节点标题即角色名，content 存角色锁定图（作为图片参考参与生成），prompt 存外貌/服装/声线等设定文本。 */
export function CharacterNodeContent({ node, theme, onMetadataChange }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    const fileRef = useRef<HTMLInputElement | null>(null);
    const image = node.metadata?.content;

    const pickImage = async (file: File | undefined) => {
        if (!file) return;
        const uploaded = await uploadImage(file);
        onMetadataChange?.(node.id, imageMetadata(uploaded));
    };

    return (
        <div className="flex h-full w-full flex-col">
            <div className="relative min-h-0 flex-1">
                {image ? (
                    <>
                        <img src={image} alt={node.title} className="h-full w-full object-cover" draggable={false} />
                        <button
                            type="button"
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={() => fileRef.current?.click()}
                            className="absolute bottom-2 right-2 flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-white transition hover:opacity-85"
                            style={{ background: "rgba(0,0,0,0.55)" }}
                        >
                            <RefreshCw className="size-3" />
                            {t("canvas.character.replace")}
                        </button>
                    </>
                ) : (
                    <button
                        type="button"
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => fileRef.current?.click()}
                        className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                    >
                        <ImagePlus className="size-6" />
                        {t("canvas.character.upload")}
                    </button>
                )}
            </div>
            <textarea
                value={node.metadata?.prompt || ""}
                onChange={(event) => onMetadataChange?.(node.id, { prompt: event.target.value })}
                onMouseDown={(event) => event.stopPropagation()}
                placeholder={t("canvas.character.promptPlaceholder")}
                className="h-24 w-full shrink-0 resize-none bg-transparent px-3 py-2 text-xs leading-5 outline-none"
                style={{ color: theme.node.text, borderTop: `1px solid ${theme.node.stroke}` }}
            />
            <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(event) => {
                    void pickImage(event.target.files?.[0]);
                    event.target.value = "";
                }}
            />
        </div>
    );
}
