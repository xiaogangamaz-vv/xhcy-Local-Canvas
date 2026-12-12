// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    countDocuments,
    createDocument,
    emptyDocumentStore,
    findDocument,
    flattenDocuments,
    insertDocument,
    mutateProjectDocuments,
    parseDocumentStore,
    removeDocument,
    saveProjectDocumentChecked,
    serializeDocumentStore,
    updateDocument,
    type DocumentStoreFile,
    type DocumentStoreLoad,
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

describe("document-tree 双标签页保存冲突（PT-014）", () => {
    // 内存版共享存储：两个「标签页」共用同一份 current，load 每次回读最新、save 整体替换并计数。
    function sharedStore(initial: DocumentStoreFile) {
        let current = initial;
        let saves = 0;
        const deps = {
            loadStore: async (): Promise<DocumentStoreLoad> => ({ file: current, corrupt: false }),
            saveStore: async (_projectId: string, file: DocumentStoreFile) => {
                saves += 1;
                current = file;
            },
        };
        return { deps, get file() { return current; }, get saves() { return saves; } };
    }

    // Bun 雷区：pending promise 用 expect(p).rejects 会卡死事件循环，拒绝断言走 track() 观察者。
    function track(promise: Promise<unknown>) {
        const state = { settled: false, rejected: false, message: "" };
        const done = promise.then(
            () => { state.settled = true; },
            (error: Error) => { state.settled = true; state.rejected = true; state.message = error?.message || ""; },
        );
        return { state, done };
    }

    const seed = () => ({ ...emptyDocumentStore(), documents: [{ ...doc("a", "剧本"), content: "原稿" }] });

    test("旧基线保存被拒且不落盘，先保存的新内容不被覆盖；按新基线保存正常", async () => {
        const store = sharedStore(seed());
        // 标签一与标签二都基于 revision 1 打开；标签一先保存。
        const first = await saveProjectDocumentChecked("p", "a", { content: "标签一新稿" }, 1, { ...store.deps, now: LATER });
        expect(first.doc.revision).toBe(2);
        const savesAfterFirst = store.saves;
        // 标签二持旧基线 1 保存旧稿：必须冲突拒绝、一次都不许落盘。
        const stale = track(saveProjectDocumentChecked("p", "a", { content: "标签二旧稿" }, 1, store.deps));
        await stale.done;
        expect(stale.state.rejected).toBe(true);
        expect(stale.state.message).toMatch(/已被其他标签页修改（修订 1→2），本次保存已拒绝/);
        expect(store.saves).toBe(savesAfterFirst);
        expect(findDocument(store.file.documents, "a")?.doc).toMatchObject({ content: "标签一新稿", revision: 2 });
        // 标签二重新打开拿到基线 2 后保存正常。
        const reopened = await saveProjectDocumentChecked("p", "a", { content: "标签二在新稿上改" }, 2, store.deps);
        expect(reopened.doc).toMatchObject({ content: "标签二在新稿上改", revision: 3 });
    });

    test("单标签连续保存不误拒：基线随每次成功递增", async () => {
        const store = sharedStore(seed());
        let base = 1;
        for (const content of ["一改", "二改", "三改"]) {
            const saved = await saveProjectDocumentChecked("p", "a", { content }, base, store.deps);
            base = saved.doc.revision;
        }
        expect(base).toBe(4);
        expect(findDocument(store.file.documents, "a")?.doc.content).toBe("三改");
    });

    test("文档已被其他标签页删除时保存被拒，不写回复活", async () => {
        const store = sharedStore(emptyDocumentStore());
        const gone = track(saveProjectDocumentChecked("p", "a", { content: "草稿" }, 1, store.deps));
        await gone.done;
        expect(gone.state.rejected).toBe(true);
        expect(gone.state.message).toMatch(/已被其他标签页删除，本次保存已拒绝/);
        expect(store.saves).toBe(0);
        expect(store.file.documents).toEqual([]);
    });

    test("mutate 在回读的最新内容上改：其他标签页新增的文档不被旧快照抹掉", async () => {
        const store = sharedStore(seed());
        // 标签一新增一篇（存储已变），标签二随后基于旧视图新增另一篇。
        await mutateProjectDocuments("p", (latest) => ({ file: { ...latest, documents: insertDocument(latest.documents, doc("b", "标签一新增"), null) }, result: true }), store.deps);
        await mutateProjectDocuments("p", (latest) => ({ file: { ...latest, documents: insertDocument(latest.documents, doc("c", "标签二新增"), null) }, result: true }), store.deps);
        expect(flattenDocuments(store.file.documents).map((row) => row.doc.id)).toEqual(["a", "b", "c"]);
    });

    test("存储损坏时 mutate 拒写且不落盘", async () => {
        let saves = 0;
        const corrupt = track(
            mutateProjectDocuments("p", (latest) => ({ file: latest, result: true }), {
                loadStore: async () => ({ file: emptyDocumentStore(), corrupt: true }),
                saveStore: async () => { saves += 1; },
            }),
        );
        await corrupt.done;
        expect(corrupt.state.rejected).toBe(true);
        expect(corrupt.state.message).toMatch(/拒绝写入，原文未做任何修改/);
        expect(saves).toBe(0);
    });
});
