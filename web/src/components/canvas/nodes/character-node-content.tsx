import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageOff, ImagePlus, RefreshCw } from "lucide-react";

import { imageMetadata } from "@/lib/canvas/canvas-node-factory";
import { getImageBlob, uploadImage } from "@/services/image-storage";
import type { CanvasNodeContentProps } from "@/types/canvas-plugin";

/** 角色卡：节点标题即角色名，content 存角色锁定图（作为图片参考参与生成），prompt 存外貌/服装/声线等设定文本。 */
export function CharacterNodeContent({ node, theme, onMetadataChange }: CanvasNodeContentProps) {
    const { t } = useTranslation();
    const fileRef = useRef<HTMLInputElement | null>(null);
    const image = node.metadata?.content;
    const storageKey = node.metadata?.storageKey;
    // 源缺失/加载失败面（ComfyReel 小项 #2）：content 非空但指向死资源时不再只剩破图。
    // failed="missing" 为 getImageBlob 定性（本地 blob 已不在），"load" 为一般加载失败；文案 i18n 静态串，不拼 storageKey/URL。
    // 前提：hydrate 已覆盖 Character（canvas-generation-helpers），正常角色卡重载会先换新 blob URL，不会被误报。
    const [failed, setFailed] = useState<"missing" | "load" | null>(null);
    const imageRef = useRef(image);
    imageRef.current = image;
    // 换图（更换/重新上传）清失败态。
    useEffect(() => {
        setFailed(null);
    }, [image]);

    const pickImage = async (file: File | undefined) => {
        if (!file) return;
        const uploaded = await uploadImage(file);
        onMetadataChange?.(node.id, imageMetadata(uploaded));
    };

    const handleImageError = () => {
        const atImage = image;
        if (!storageKey) {
            setFailed("load");
            return;
        }
        void getImageBlob(storageKey)
            .catch(() => null)
            .then((blob) => {
                if (imageRef.current === atImage) setFailed(blob ? "load" : "missing");
            });
    };

    return (
        <div className="flex h-full w-full flex-col">
            <div className="relative min-h-0 flex-1">
                {image && failed ? (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: theme.node.text }}>
                        <ImageOff className="size-7 opacity-35" />
                        <span className="text-xs leading-5">{t(failed === "missing" ? "canvas.node.mediaSourceMissing" : "canvas.node.characterLoadFailed")}</span>
                        <button
                            type="button"
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={() => fileRef.current?.click()}
                            className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]"
                            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                        >
                            <RefreshCw className="size-3.5" />
                            {t("canvas.character.replace")}
                        </button>
                    </div>
                ) : image ? (
                    <>
                        <img src={image} alt={node.title} className="h-full w-full object-cover" draggable={false} onError={handleImageError} />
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
