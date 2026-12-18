/**
* 口播粗剪（LibTV 对照泳道 B）：ASR 时间戳 → 删区间提案（口水词/长停顿/重复）
* → 用户逐条确认后应用到时间线。纯函数层，不发请求：真 ASR 调用走既有
* services/api/audio-unlock.transcribeAudio（付费、须确认），本模块只吃它的结果。
*
* 粒度口径（不冒充）：有词级时间戳（segment.words）时口水词/结巴重复按词切；
* 只有段级时口水词只能整段命中（整段就是口水词才提案），段内口水词数出来
* 明示「段级粒度切不掉」，不按字数比例编造词时间。无时间戳直接无提案并明示。
*
* 应用口径：时间线既有 splits（源时长偏移分割点，0.1 秒粒度）+ disabledSegments
* （停用段不计入成片/导出）承接删区间——切分删除、保留段自然拼接；走宿主
* onEditsChange 单条历史，撤销一次全回。删区间贴边过近（分割点须 >0.2 且
* <时长-0.2，见 sequence-model 组装过滤）无法精确表达时整条跳过并回报原因，
* 绝不扩大删除范围凑数。
*/

import { asrTimestampGranularity, type AsrSegment} from "./audio-unlock";
import type { SequenceEdits} from "./sequence-model";

/** 默认口水词表（可配置：UI 文本框整表替换）。只收无实义填充词，不收「然后/所以」等连接词。 */
export const ROUGH_CUT_DEFAULT_FILLER_WORDS: readonly string[] = ["嗯", "啊", "呃", "额", "那个", "就是", "就是说", "然后呢", "对吧", "你知道", "怎么说呢", "um", "uh", "er", "like", "you know"];

/**
* 边界值披露（仓库口径：改行为的边界值具名说明）：以下三值无生产样本口径，
* 按口播粗剪保守档取并在 UI 可调——停顿阈值 1.0s（正常句间停顿多在 1s 内，
* 超过才提案）、保留停顿 0.3s（删完不贴死，留呼吸感）、最短删除 0.15s
* （更短的区间删了也听不出，还徒增切点）。真机粗剪后优先调这三值。
*/
export const ROUGH_CUT_DEFAULT_PAUSE_THRESHOLD_SEC = 1.0;
export const ROUGH_CUT_DEFAULT_KEEP_PAUSE_SEC = 0.3;
export const ROUGH_CUT_MIN_DELETE_SEC = 0.08;

export type RoughCutOptions = {
fillerWords?: readonly string[];
pauseThresholdSec?: number;
keepPauseSec?: number;
minDeleteSec?: number;
};

export type RoughCutProposalKind = "filler" | "pause" | "repeat";

export type RoughCutProposal = {
id: string;
kind: RoughCutProposalKind;
/** 删区间（秒，源媒体时间轴）。 */
startSec: number;
endSec: number;
/** 命中的原文（口水词/重复句；停顿为空串）。 */
text: string;
/** 给用户看的理由（中文，含粒度说明）。 */
reason: string;
};

export type RoughCutPlan = {
proposals: RoughCutProposal[];
granularity: "word" | "segment" | "none";
/** 明示项：降级/切不掉/无时间戳等，UI 必须原样展示，不静默。 */
notices: string[];
/** 全部提案都接受时可删总时长（秒，去重叠后）。 */
removableSec: number;
};

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** 归一比较文本：去标点空白、小写。重复/口水词判定共用。 */
export function normalizeSpeechText(text: string): string {
return text.replace(/[\s，。！？、；：,.!?;:"'“”‘’（）()[\]…—-]+/g, "").toLowerCase();
}

function fillerSet(words: readonly string[] | undefined): Set<string> {
const list = words?.length? words: ROUGH_CUT_DEFAULT_FILLER_WORDS;
return new Set(list.map(normalizeSpeechText).filter(Boolean));
}

/**
* 生成粗剪提案。segments 为 ASR 结果（段级或带词级）；options 缺省走披露默认值。
* 提案按开始时间排序；重叠提案不预先合并（用户逐条勾选，应用时再合并区间）。
*/
export function buildRoughCutPlan(segments: readonly AsrSegment[], options: RoughCutOptions = {}): RoughCutPlan {
const granularity = asrTimestampGranularity(segments);
const notices: string[] = [];
if (granularity === "none") {
return { proposals: [], granularity, notices: ["ASR 结果没有时间戳，无法生成粗剪提案（不编造时间轴）。先完成带时间戳的转写再粗剪。"], removableSec: 0};
}
const fillers = fillerSet(options.fillerWords);
const pauseThreshold = options.pauseThresholdSec?? ROUGH_CUT_DEFAULT_PAUSE_THRESHOLD_SEC;
const keepPause = Math.max(0, options.keepPauseSec?? ROUGH_CUT_DEFAULT_KEEP_PAUSE_SEC);
const minDelete = options.minDeleteSec?? ROUGH_CUT_MIN_DELETE_SEC;
const sorted = [...segments].filter((segment) => segment.endSec > segment.startSec).sort((a, b) => a.startSec - b.startSec);
const proposals: RoughCutProposal[] = [];
let seq = 0;
const push = (kind: RoughCutProposalKind, startSec: number, endSec: number, text: string, reason: string) => {
if (endSec - startSec < minDelete) return;
proposals.push({ id: `rc-${seq++}`, kind, startSec: round3(startSec), endSec: round3(endSec), text, reason});
};

let segmentLevelFillerHits = 0;
for (const segment of sorted) {
if (segment.words?.length) {
const words = [...segment.words].sort((a, b) => a.startSec - b.startSec);
words.forEach((word, index) => {
if (fillers.has(normalizeSpeechText(word.text))) {
push("filler", word.startSec, word.endSec, word.text, `口水词「${word.text}」（词级时间戳）`);
}
// 结巴重复：与下一词同文（且不是口水词本身，避免双提案）删前一个。
const next = words[index + 1];
if (next && normalizeSpeechText(word.text) && normalizeSpeechText(word.text) === normalizeSpeechText(next.text) &&!fillers.has(normalizeSpeechText(word.text))) {
push("repeat", word.startSec, word.endSec, word.text, `结巴重复「${word.text}」连说两遍，删前一遍`);
}
});
} else {
const normalized = normalizeSpeechText(segment.text);
if (fillers.has(normalized)) {
push("filler", segment.startSec, segment.endSec, segment.text, `整段是口水词「${segment.text}」（段级时间戳整段删）`);
} else {
// 段内含口水词但无词级时间戳：数出来明示，不提案假切。
for (const filler of fillers) {
if (filler.length >= 2 && normalized.includes(filler)) segmentLevelFillerHits += 1;
}
}
}
}
if (granularity === "segment") {
notices.push(
segmentLevelFillerHits
? `本次 ASR 只有段级时间戳（无词级）：段内检出约 ${segmentLevelFillerHits} 处口水词切不掉，只能整段命中时提案；停顿与重复句提案不受影响。`
: "本次 ASR 只有段级时间戳（无词级）：口水词只能整段命中时提案；停顿与重复句提案不受影响。",
);
}

// 长停顿：相邻段间隔超阈值，删中间、两头各留 keepPause/2。
for (let index = 1; index < sorted.length; index += 1) {
const gapStart = sorted[index - 1].endSec;
const gapEnd = sorted[index].startSec;
const gap = gapEnd - gapStart;
if (gap >= pauseThreshold) {
push("pause", gapStart + keepPause / 2, gapEnd - keepPause / 2, "", `长停顿 ${gap.toFixed(1)} 秒，删至保留约 ${keepPause.toFixed(1)} 秒`);
}
}

// 重复句：相邻两段归一后相同（或后段是前段的完整重说且更长），删前一遍留后一遍
// （口播重说通常后一遍才是定稿）。只判相邻，避免把正常复述误判。
for (let index = 1; index < sorted.length; index += 1) {
const prev = normalizeSpeechText(sorted[index - 1].text);
const current = normalizeSpeechText(sorted[index].text);
if (prev.length >= 4 && (prev === current || (current.startsWith(prev) && current.length > prev.length))) {
push("repeat", sorted[index - 1].startSec, sorted[index - 1].endSec, sorted[index - 1].text, `与下一句重复（重说），删前一遍保留后一遍：「${sorted[index - 1].text}」`);
}
}

proposals.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
proposals.forEach((proposal, index) => (proposal.id = `rc-${index}`));
return { proposals, granularity, notices, removableSec: round3(mergeIntervals(proposals).reduce((sum, item) => sum + (item.endSec - item.startSec), 0))};
}

export type TimeInterval = { startSec: number; endSec: number};

/** 区间合并（重叠/相接并成一段），升序返回。 */
export function mergeIntervals(intervals: readonly TimeInterval[]): TimeInterval[] {
const sorted = intervals.filter((item) => item.endSec > item.startSec).map((item) => ({...item})).sort((a, b) => a.startSec - b.startSec);
const merged: TimeInterval[] = [];
for (const item of sorted) {
const last = merged[merged.length - 1];
if (last && item.startSec <= last.endSec + 0.001) last.endSec = Math.max(last.endSec, item.endSec);
else merged.push(item);
}
return merged;
}

/** 保留区间 = [0,duration] 减删区间（展示/校验用）。 */
export function keepIntervals(durationSec: number, deleteIntervals: readonly TimeInterval[]): TimeInterval[] {
const merged = mergeIntervals(deleteIntervals.map((item) => ({ startSec: Math.max(0, item.startSec), endSec: Math.min(durationSec, item.endSec)})));
const keeps: TimeInterval[] = [];
let cursor = 0;
for (const item of merged) {
if (item.startSec > cursor) keeps.push({ startSec: round3(cursor), endSec: round3(item.startSec)});
cursor = Math.max(cursor, item.endSec);
}
if (cursor < durationSec) keeps.push({ startSec: round3(cursor), endSec: round3(durationSec)});
return keeps;
}

export type RoughCutApplyResult = {
edits: SequenceEdits;
/** 真正落到时间线的删区间（合并后）。 */
applied: TimeInterval[];
/** 无法在时间线精确表达而跳过的区间 + 原因（显形，不扩大删除）。 */
skipped: { interval: TimeInterval; reason: string}[];
removedSec: number;
keptSec: number;
};

const SPLIT_EDGE_SEC = 0.2; // 与 sequence-model 组装过滤同口径：分割点须 >0.2 且 <时长-0.2
const round1 = (value: number) => Math.round(value * 10) / 10;

/**
* 把接受的删区间应用到某镜的时间线编辑：新增分割点 + 停用落在删区间内的段。
* 既有分割/停用段按源区间保留（停用范围并入删除范围一起重算段停用，
* 段序号变化不误停）。baseDurationSec 为该镜源时长（baseDurationSec 口径）。
*/
export function applyRoughCutToSequenceEdits(
edits: SequenceEdits | undefined,
shotKey: string,
baseDurationSec: number,
deleteIntervals: readonly TimeInterval[],
): RoughCutApplyResult {
const base: SequenceEdits = edits
? {...edits, splits: {...(edits.splits || {})}, disabledSegments: [...(edits.disabledSegments || [])]}
: { version: 1, order: [], durationOverridesSec: {}, disabledShotKeys: [], transitions: {}, splits: {}, disabledSegments: []};
const skipped: RoughCutApplyResult["skipped"] = [];
if (!shotKey ||!Number.isFinite(baseDurationSec) || baseDurationSec <= 0) {
return { edits: base, applied: [], skipped: deleteIntervals.map((interval) => ({ interval, reason: "目标镜头时长未知，未应用"})), removedSec: 0, keptSec: Math.max(0, baseDurationSec || 0)};
}
const merged = mergeIntervals(deleteIntervals.map((item) => ({ startSec: Math.max(0, item.startSec), endSec: Math.min(baseDurationSec, item.endSec)})));
const applied: TimeInterval[] = [];
for (const interval of merged) {
// 贴边检查：区间内部边界需要分割点；边界落在 (0,0.2] 或 [时长-0.2,时长)
// 时分割点会被组装过滤，删不准——整条跳过显形。边界恰在 0/时长不需要分割点。
const startBad = interval.startSec > 0 && interval.startSec <= SPLIT_EDGE_SEC;
const endBad = interval.endSec < baseDurationSec && interval.endSec >= baseDurationSec - SPLIT_EDGE_SEC;
if (startBad || endBad) {
skipped.push({ interval, reason: `删区间贴近镜头${startBad? "开头": "结尾"}（${SPLIT_EDGE_SEC} 秒内），时间线分割粒度切不准，已跳过未删`});
continue;
}
if (interval.startSec <= 0 && interval.endSec >= baseDurationSec) {
skipped.push({ interval, reason: "删区间覆盖整镜，未应用（整镜不要请直接停用该镜）"});
continue;
}
applied.push(interval);
}
if (!applied.length) {
return { edits: base, applied, skipped, removedSec: 0, keptSec: round3(baseDurationSec)};
}
// 既有停用段的源区间（按旧分割点展开），与新删区间合并为总停用范围。
const oldSplits = [...(base.splits?.[shotKey] || [])].filter((point) => point > SPLIT_EDGE_SEC && point < baseDurationSec - SPLIT_EDGE_SEC).sort((a, b) => a - b);
const oldBounds = [0,...oldSplits, baseDurationSec];
const oldDisabled = new Set((base.disabledSegments || []).filter((id) => id.startsWith(`${shotKey}#`)));
const oldDisabledRanges: TimeInterval[] = oldBounds.slice(0, -1).flatMap((start, index) => (oldDisabled.has(`${shotKey}#${index}`)? [{ startSec: start, endSec: oldBounds[index + 1]}]: []));
const disabledRanges = mergeIntervals([...applied,...oldDisabledRanges]);

const newPoints = new Set(oldSplits.map(round1));
for (const interval of applied) {
if (interval.startSec > 0) newPoints.add(round1(interval.startSec));
if (interval.endSec < baseDurationSec) newPoints.add(round1(interval.endSec));
}
const splits = [...newPoints].filter((point) => point > SPLIT_EDGE_SEC && point < baseDurationSec - SPLIT_EDGE_SEC).sort((a, b) => a - b).slice(0, 63);
const bounds = [0,...splits, baseDurationSec];
const disabledIds: string[] = [];
bounds.slice(0, -1).forEach((start, index) => {
const end = bounds[index + 1];
// 段完全落在停用范围内才停用（0.1 秒取整容差 0.051）；部分重叠不扩大删除。
if (disabledRanges.some((range) => start >= range.startSec - 0.051 && end <= range.endSec + 0.051)) disabledIds.push(`${shotKey}#${index}`);
});
base.splits = {...(base.splits || {}), [shotKey]: splits};
base.disabledSegments = [...(base.disabledSegments || []).filter((id) =>!id.startsWith(`${shotKey}#`)),...disabledIds];
const removedSec = round3(applied.reduce((sum, item) => sum + (item.endSec - item.startSec), 0));
return { edits: base, applied, skipped, removedSec, keptSec: round3(baseDurationSec - removedSec)};
}
