// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    countDocuments,
    createDocument,
    emptyDocumentStore,
    findDocument,
    flattenDocuments,
    insertDocument,
    parseDocumentStore,
    removeDocument,
    serializeDocumentStore,
    updateDocument,
    type ProjectDocument,
} from "./document-tree";

const NOW = "2026-12-03T00:00:00.000Z";
const LATER = "2026-12-03T01:00:00.000Z";

const doc = (id: string, title = id, children: ProjectDocument[] = []): ProjectDocument => ({
    ...createDocument({ title }, { id, now: NOW }),
    children,
});

describe("document-tree 消毒与信封", () => {
    test("往返序列化保持结构与只读开关", () => {
        const file = { ...emptyDocumentStore(), agentReadOnly: true, documents: [doc("a", "剧本", [doc("a1", "第一集")])] };
        const parsed = parseDocumentStore(serializeDocumentStore(file));
        expect(parsed?.agentReadOnly).toBe(true);
        expect(parsed?.documents[0].children[0].title).toBe("第一集");
    });

    test("信封层损坏整份拒绝：版本不对、documents 不是数组、内容不是 JSON", () => {
        expect(parseDocumentStore({ version: 99, documents: [] })).toBeNull();
        expect(parseDocumentStore({ version: 1, documents: {} })).toBeNull();
        expect(parseDocumentStore("{not json")).toBeNull();
        expect(parseDocumentStore(null)).toBeNull();
    });

    test("节点层逐棵消毒：非法节点连子树丢弃、字段缺省补默认、重复 id 只留第一棵", () => {
        const parsed = parseDocumentStore({
            version: 1,
            documents: [
                { id: "ok", title: "好文档", kind: "script", content: "正文", revision: 3, createdAt: NOW, updatedAt: NOW, children: [{ id: "kid" }] },
                { title: "没有 id", children: [{ id: "orphan" }] },
                { id: "ok", title: "重复 id" },
                { id: "bare" },
            ],
        });
        expect(parsed?.documents.map((item) => item.id)).toEqual(["ok", "bare"]);
        expect(parsed?.documents[0].children[0]).toMatchObject({ id: "kid", title: "", kind: "note", content: "", revision: 1 });
        expect(parsed?.documents[0].revision).toBe(3);
        // 被丢弃节点的子节点（orphan）不被提升，整棵丢弃。
        expect(flattenDocuments(parsed!.documents).map((row) => row.doc.id)).toEqual(["ok", "kid", "bare"]);
    });
});

describe("document-tree 增删改移", () => {
    test("新建默认 revision 1、kind 缺省 note", () => {
        const created = createDocument({ title: "大纲" }, { id: "x", now: NOW });
        expect(created.revision).toBe(1);
        expect(created.kind).toBe("note");
        expect(created.children).toEqual([]);
    });

    test("更新内容涨 revision；baseRevision 对不上抛冲突且带当前 revision", () => {
        const tree = [doc("a", "旧题")];
        const { documents, doc: updated } = updateDocument(tree, "a", { title: "新题", content: "正文" }, { baseRevision: 1, now: LATER });
        expect(updated.revision).toBe(2);
        expect(updated.updatedAt).toBe(LATER);
        expect(() => updateDocument(documents, "a", { content: "再改" }, { baseRevision: 1 })).toThrow(/当前 revision 2/);
        // 原树不被改动（不可变）。
        expect(tree[0].title).toBe("旧题");
    });

    test("只移动父级不涨 revision；移进自己子树被拒", () => {
        const tree = [doc("a", "A", [doc("a1", "A1")]), doc("b", "B")];
        const { documents, doc: moved } = updateDocument(tree, "a1", { parentId: "b" });
        expect(moved.revision).toBe(1);
        expect(findDocument(documents, "a1")?.parentId).toBe("b");
        expect(() => updateDocument(tree, "a", { parentId: "a1" })).toThrow(/不能把文档/);
        expect(() => updateDocument(tree, "a", { parentId: "a" })).toThrow(/不能把文档/);
        expect(() => updateDocument(tree, "a", { parentId: "missing" })).toThrow(/目标父文档不存在/);
    });

    test("删除连子树一并删，未命中原样返回同引用", () => {
        const tree = [doc("a", "A", [doc("a1", "A1", [doc("a2", "A2")])]), doc("b", "B")];
        expect(countDocuments(tree[0])).toBe(3);
        const next = removeDocument(tree, "a");
        expect(next.map((item) => item.id)).toEqual(["b"]);
        expect(removeDocument(tree, "missing")).toBe(tree);
    });

    test("insertDocument 父级不存在抛错", () => {
        expect(() => insertDocument([], doc("x"), "missing")).toThrow(/目标父文档不存在/);
        const tree = insertDocument([doc("p")], doc("c"), "p");
        expect(findDocument(tree, "c")?.parentId).toBe("p");
    });
});
