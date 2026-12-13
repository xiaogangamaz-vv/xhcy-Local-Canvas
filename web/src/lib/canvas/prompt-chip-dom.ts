// 提及芯片 DOM 辅助（ComfyReel 中项 #14）：两个提及编辑器（chip-input 用 data-ref-label、
// config-composer 用 data-reference-node-id）共用复制序列化、芯片拖拽移动/交换逻辑。
// tokenText 把芯片元素映射回它在提示词文本中的序列化形态（标签或 @[node:id]）。

export function serializeChipFragment(fragment: DocumentFragment, tokenText: (chip: HTMLElement) => string | null): string {
    let result = "";
    const walk = (nodes: NodeListOf<ChildNode>) => {
        nodes.forEach((node) => {
            if (node.nodeType === Node.TEXT_NODE) result += node.textContent || "";
            if (!(node instanceof HTMLElement)) return;
            const token = tokenText(node);
            if (token !== null) result += token;
            else if (node.tagName === "BR") result += "\n";
            else walk(node.childNodes);
        });
    };
    walk(fragment.childNodes);
    return result.replace(/﻿/g, "");
}

/** 复制/剪切提及：把选区序列化为含芯片 token 的纯文本写进剪贴板，粘贴回编辑器可还原芯片。 */
export function copyChipSelection(event: { clipboardData: DataTransfer | null; preventDefault: () => void }, tokenText: (chip: HTMLElement) => string | null, cut: boolean): boolean {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !event.clipboardData) return false;
    const range = selection.getRangeAt(0);
    const text = serializeChipFragment(range.cloneContents(), tokenText);
    if (!text) return false;
    event.preventDefault();
    event.clipboardData.setData("text/plain", text);
    if (cut) {
        range.deleteContents();
        selection.removeAllRanges();
        selection.addRange(range);
    }
    return true;
}

export function makeChipDraggable(chip: HTMLElement, token: string, onDragStart: (chip: HTMLElement) => void) {
    chip.draggable = true;
    chip.addEventListener("dragstart", (event) => {
        event.stopPropagation();
        onDragStart(chip);
        event.dataTransfer?.setData("text/plain", token);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    });
}

/**
 * 芯片拖放落点：落在另一芯片上 = 两芯片交换位置；落在文本处 = 移动到光标处。
 * 返回是否处理了这次拖放（处理后调用方负责同步序列化值）。
 */
export function dropChip(editor: HTMLElement, dragged: HTMLElement | null, event: { clientX: number; clientY: number; target: EventTarget | null }, chipSelector: string): boolean {
    if (!dragged || !editor.contains(dragged)) return false;
    const targetChip = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(chipSelector) : null;
    if (targetChip && targetChip !== dragged && editor.contains(targetChip)) {
        const placeholder = document.createElement("span");
        dragged.replaceWith(placeholder);
        targetChip.replaceWith(dragged);
        placeholder.replaceWith(targetChip);
        placeCaretAfter(dragged);
        return true;
    }
    const range = caretRangeFromPoint(event.clientX, event.clientY);
    if (!range || !editor.contains(range.startContainer) || dragged.contains(range.startContainer)) return false;
    range.insertNode(dragged);
    placeCaretAfter(dragged);
    return true;
}

export function placeCaretAfter(node: Node) {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
}

function caretRangeFromPoint(x: number, y: number): Range | null {
    const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null; caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
    if (doc.caretRangeFromPoint) return doc.caretRangeFromPoint(x, y);
    const position = doc.caretPositionFromPoint?.(x, y);
    if (!position) return null;
    const range = document.createRange();
    range.setStart(position.offsetNode, position.offset);
    range.collapse(true);
    return range;
}
