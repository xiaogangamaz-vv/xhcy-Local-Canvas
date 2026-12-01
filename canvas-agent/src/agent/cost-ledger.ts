import fs from "node:fs";
import path from "node:path";

import { CONFIG_DIR } from "../config.js";
import { logger } from "../utils/logger.js";

/** 会真正触发一次付费生成的画布工具名（canvas_generate_* / workbench_*_generate / canvas_run_generation）。 */
export const GENERATION_TOOL_NAMES = new Set([
    "canvas_generate_text",
    "canvas_generate_image",
    "canvas_generate_video",
    "canvas_generate_audio",
    "canvas_run_generation",
    "workbench_image_generate",
    "workbench_video_generate",
]);

/** 账本一行：一次模型调用（type=call）或一整轮任务的汇总（type=turn）。只含数字、模型名与会话 ID。 */
export type CostLedgerEntry = {
    type: "call" | "turn";
    ts: string;
    conversationId: string | null;
    /** 本轮事务 id（native 回合入口铸造）：与操作审计 ops-audit.jsonl 共用的关联键，按它能把一轮的费用与画布操作对上。 */
    txnId?: string;
    model: string;
    promptTokens: number | null;
    completionTokens: number | null;
    toolCalls: number;
    generationCalls: number;
};

/** 成本聚合口径：turns 只数 type=turn 的行；modelCalls 与 token/工具/生成次数只累加 type=call 的行（token 缺失按 0）——turn 行自带整轮汇总，聚合时不再重复计入。 */
export type CostTotals = { turns: number; modelCalls: number; promptTokens: number; completionTokens: number; toolCalls: number; generationCalls: number };

const LEDGER_FILE_NAME = "cost-ledger.jsonl";

function emptyTotals(): CostTotals {
    return { turns: 0, modelCalls: 0, promptTokens: 0, completionTokens: 0, toolCalls: 0, generationCalls: 0 };
}

/** 追加一行成本账本。账本绝不记录 apiKey 与 prompt 正文；写入失败只记日志，不影响任务执行。 */
export function appendCostEntry(entry: CostLedgerEntry, dir: string = CONFIG_DIR) {
    try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.appendFileSync(path.join(dir, LEDGER_FILE_NAME), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch (error) {
        logger.warn("成本账本写入失败", { error });
    }
}

/** 读取账本并聚合当日与总计；文件不存在返回全 0，损坏行跳过。 */
export function readCostSummary(dir: string = CONFIG_DIR, now = new Date()): { today: CostTotals; total: CostTotals } {
    const today = emptyTotals();
    const total = emptyTotals();
    let raw: string;
    try {
        raw = fs.readFileSync(path.join(dir, LEDGER_FILE_NAME), "utf8");
    } catch {
        return { today, total };
    }
    const todayKey = now.toDateString();
    for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let entry: CostLedgerEntry;
        try {
            entry = JSON.parse(line) as CostLedgerEntry;
        } catch {
            continue;
        }
        if (entry.type !== "call" && entry.type !== "turn") continue;
        applyEntry(total, entry);
        const ts = new Date(entry.ts);
        if (!Number.isNaN(ts.getTime()) && ts.toDateString() === todayKey) applyEntry(today, entry);
    }
    return { today, total };
}

/** 把一行账本累加进聚合结果：turn 行只计轮次，数字只从 call 行累加，避免与 turn 汇总重复计数。 */
function applyEntry(totals: CostTotals, entry: CostLedgerEntry) {
    if (entry.type === "turn") {
        totals.turns += 1;
        return;
    }
    totals.modelCalls += 1;
    totals.promptTokens += entry.promptTokens || 0;
    totals.completionTokens += entry.completionTokens || 0;
    totals.toolCalls += entry.toolCalls || 0;
    totals.generationCalls += entry.generationCalls || 0;
}
