// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import {
    executeDocsDelete,
    executeDocsOps,
    executeDocsWrite,
    getDocumentTreeForAgent,
    readDocumentForAgent,
    validateDocsDeleteInput,
    validateDocsWriteInput,
    type DocsAgentDeps,
} from "./document-agent";
import { createDocument, emptyDocumentStore, DOC_CONTENT_MAX_CHARS, type DocumentStoreFile, type DocumentStoreLoad } from "./document-tree";

const NOW = "2026-12-03T00:00:00.000Z";
const PROJECT = "project-1";

/** 内存版文档存储：load 读当前信封、save 整体替换，并记录 save 次数（断言拒写时一次都不许落盘）。 */
function memoryStore(initial: DocumentStoreFile = emptyDocumentStore()) {
    let current = initial;
    let saves = 0;
    const deps: DocsAgentDeps = {
        loadStore: async () => ({ file: current, corrupt: false }) satisfies DocumentStoreLoad,
        saveStore: async (_projectId, file) => {
            saves += 1;
            current = file;
        },
        now: NOW,
    };
    return { deps, get file() { return current; }, get saves() { return saves; } };
}

describe("document-agent 校验", () => {
    test("新建缺 title、更新空 patch、超长正文都被拦", () => {
        expect(validateDocsWriteInput({ content: "x" })).toMatch(/需要 title/);
        expect(validateDocsWriteInput({ docId: "a" })).toMatch(/至少要给一项/);
        expect(validateDocsWriteInput({ title: "t", content: "x".repeat(DOC_CONTENT_MAX_CHARS + 1) })).toMatch(/超长/);
        expect(validateDocsWriteInput({ title: "t", kind: "novel" as never })).toMatch(/kind 不合法/);
        expect(validateDocsWriteInput({ title: "t", content: "正文" })).toBeNull();
        expect(validateDocsDeleteInput({})).toMatch(/缺少 docId/);
        expect(validateDocsDeleteInput({ docId: "a" })).toBeNull();
    });
});

describe("document-agent 执行", () => {
    test("新建 → 更新（revision 涨）→ 树摘要不含正文 → 读回全文", async () => {
        const store = memoryStore();
        const created = await executeDocsWrite(PROJECT, { title: "第一集剧本", kind: "script", content: "正文一" }, { ...store.deps, id: "doc-1" });
        expect(created.action).toBe("created");
        expect(created.doc.revision).toBe(1);

        const updated = await executeDocsWrite(PROJECT, { docId: "doc-1", content: "正文二", baseRevision: 1 }, store.deps);
        expect(updated.action).toBe("updated");
        expect(updated.doc.revision).toBe(2);
        expect(updated.doc.title).toBe("第一集剧本");

        const tree = await getDocumentTreeForAgent(PROJECT, store.deps);
        expect(tree.totalDocuments).toBe(1);
        expect(tree.documents[0]).toMatchObject({ id: "doc-1", charCount: 3, revision: 2 });
        expect(JSON.stringify(tree)).not.toContain("正文二");

        const read = await readDocumentForAgent(PROJECT, "doc-1", store.deps);
        expect(read.content).toBe("正文二");
        expect(read.truncated).toBeUndefined();
    });

    test("baseRevision 冲突报错且不落盘", async () => {
        const store = memoryStore({ ...emptyDocumentStore(), documents: [createDocument({ title: "设定", content: "v2" }, { id: "d", now: NOW })] });
        const before = store.saves;
        await expect(executeDocsWrite(PROJECT, { docId: "d", content: "v3", baseRevision: 99 }, store.deps)).rejects.toThrow(/当前 revision 1/);
        expect(store.saves).toBe(before);
    });

    test("只读开关打开时写/删都被拒且不落盘", async () => {
        const store = memoryStore({ ...emptyDocumentStore(), agentReadOnly: true, documents: [createDocument({ title: "大纲" }, { id: "d", now: NOW })] });
        await expect(executeDocsWrite(PROJECT, { title: "新文档" }, store.deps)).rejects.toThrow(/只读/);
        await expect(executeDocsDelete(PROJECT, { docId: "d" }, store.deps)).rejects.toThrow(/只读/);
        expect(store.saves).toBe(0);
        // 读不受只读开关影响。
        const tree = await getDocumentTreeForAgent(PROJECT, store.deps);
        expect(tree.agentReadOnly).toBe(true);
        expect(tree.totalDocuments).toBe(1);
    });

    test("存储损坏时读写都抛错、绝不落盘", async () => {
        const deps: DocsAgentDeps = { loadStore: async () => ({ file: emptyDocumentStore(), corrupt: true }), saveStore: async () => { throw new Error("不许落盘"); } };
        await expect(executeDocsWrite(PROJECT, { title: "x" }, deps)).rejects.toThrow(/已损坏/);
        await expect(getDocumentTreeForAgent(PROJECT, deps)).rejects.toThrow(/已损坏/);
    });

    test("删除连子树删除，批量执行逐条记账（失败不拖垮整批）", async () => {
        const parent = { ...createDocument({ title: "父" }, { id: "p", now: NOW }), children: [createDocument({ title: "子" }, { id: "c", now: NOW })] };
        const store = memoryStore({ ...emptyDocumentStore(), documents: [parent] });
        const outcome = await executeDocsOps(PROJECT, [
            { index: 0, type: "docs_delete", input: { docId: "p" } },
            { index: 1, type: "docs_delete", input: { docId: "missing" } },
            { index: 2, type: "docs_write", input: { title: "新笔记" } },
        ], { ...store.deps, id: "n1" });
        expect(outcome.applied).toBe(2);
        expect(outcome.failed).toEqual([{ index: 1, type: "docs_delete", error: expect.stringContaining("文档不存在") }]);
        expect(outcome.docs.map((item) => item.action)).toEqual(["deleted", "created"]);
        expect(store.file.documents.map((item) => item.id)).toEqual(["n1"]);
    });

    test("超长文档读回截断并注明原长（存储原文完好）", async () => {
        const long = "字".repeat(DOC_CONTENT_MAX_CHARS + 5);
        const store = memoryStore({ ...emptyDocumentStore(), documents: [createDocument({ title: "长剧本", content: long }, { id: "long", now: NOW })] });
        const read = await readDocumentForAgent(PROJECT, "long", store.deps);
        expect(read.content.length).toBe(DOC_CONTENT_MAX_CHARS);
        expect(read.truncated).toEqual({ originalChars: DOC_CONTENT_MAX_CHARS + 5 });
        expect(store.file.documents[0].content.length).toBe(DOC_CONTENT_MAX_CHARS + 5);
    });
});
