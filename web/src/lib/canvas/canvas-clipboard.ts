/**
 * 系统剪贴板读取（画布 Ctrl+V 粘贴外部图片/文字）：权限被拒（NotAllowedError）或接口
 * 异常统一落成 denied 结果，不把异常抛给调用方变成未捕获 rejection；调用方据此给
 * 用户可见提示。图片优先于文字，与既有粘贴行为一致。
 */
export type SystemClipboardRead =
    | { kind: "image"; file: File }
    | { kind: "text"; text: string }
    | { kind: "empty" }
    | { kind: "denied" }
    | { kind: "unavailable" };

export async function readSystemClipboard(): Promise<SystemClipboardRead> {
    if (typeof navigator === "undefined" || !navigator.clipboard?.read) return { kind: "unavailable" };
    try {
        const items = await navigator.clipboard.read();
        const imageItem = items.find((item) => item.types.some((type) => type.startsWith("image/")));
        const imageType = imageItem?.types.find((type) => type.startsWith("image/"));
        if (imageItem && imageType) {
            const blob = await imageItem.getType(imageType);
            return { kind: "image", file: new File([blob], "clipboard-image.png", { type: imageType }) };
        }
        const text = await navigator.clipboard.readText();
        return text ? { kind: "text", text } : { kind: "empty" };
    } catch {
        return { kind: "denied" };
    }
}
