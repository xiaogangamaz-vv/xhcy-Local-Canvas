import { stageById } from "./registry.js";
import type { PlannedStage, StageDefinition, TemplateDefinition, WorkflowPlan } from "./types.js";

/**
 * 依赖闭包规划器：意图模板 → 种子阶段集 → 反向补齐硬依赖 → 拓扑排序。
 * 确定性推导，不靠模型临场编排。口径：《按需调度架构》第二章。
 *
 * 规则：
 * - 硬依赖必补（origin=closure）。
 * - 软依赖：免费且 softAutoInclude 才自动纳入（origin=soft）；付费或替代
 *   输入路径型不自动纳入。
 * - optInOnly 阶段（超分/矢量等精修类）：只在种子或 enableStages 显式
 *   点名时纳入，闭包永不自动带入——用户未明确要求不做。
 * - 模板带交付规格时，末尾追加 deliver（质检交付）阶段。
 */
export function planWorkflow(
  stages: StageDefinition[],
  templates: TemplateDefinition[],
  templateId: string,
  opts: { enableStages?: string[] } = {},
): WorkflowPlan {
  const template = templates.find((t) => t.id === templateId);
  if (!template) throw new Error(`未知任务模板：${templateId}（不许猜，可选：${templates.map((t) => t.id).join(", ")}）`);

  const planned = new Map<string, PlannedStage>();
  const addStage = (stageId: string, origin: PlannedStage["origin"]) => {
    const def = stageById(stages, stageId);
    if (!planned.has(stageId)) {
      planned.set(stageId, {
        stageId,
        origin,
        conditional: template.conditionalStages?.[stageId],
        params: { ...(def.defaultParams ?? {}), ...(template.params?.[stageId] ?? {}) },
      });
    }
  };

  // 条件种子（如制版的 repair）随模板声明进入计划，执行期按条件求值。
  const seeds = [...template.seedStages, ...Object.keys(template.conditionalStages ?? {}), ...(opts.enableStages ?? [])];
  for (const seed of seeds) addStage(seed, "seed");

  // 闭包：迭代补齐硬依赖与可自动纳入的软依赖，直到不动点。
  let changed = true;
  while (changed) {
    changed = false;
    for (const stageId of [...planned.keys()]) {
      const def = stageById(stages, stageId);
      for (const dep of def.hardDeps) {
        if (!planned.has(dep)) {
          addStage(dep, "closure");
          changed = true;
        }
      }
      for (const dep of def.softDeps) {
        const depDef = stageById(stages, dep);
        const declared = template.autoIncludeSoftDeps?.includes(dep) ?? false;
        if (!planned.has(dep) && depDef.fee === "free" && def.softAutoInclude && declared && !depDef.optInOnly) {
          addStage(dep, "soft");
          changed = true;
        }
      }
    }
  }

  // 拓扑排序（按硬+已纳入软依赖定序），deliver 恒置最后。
  const ordered: PlannedStage[] = [];
  const visited = new Set<string>();
  const visit = (stageId: string) => {
    if (visited.has(stageId) || stageId === "deliver") return;
    visited.add(stageId);
    const def = stageById(stages, stageId);
    for (const dep of [...def.hardDeps, ...def.softDeps]) {
      if (planned.has(dep)) visit(dep);
    }
    const stage = planned.get(stageId);
    if (stage) ordered.push(stage);
  };
  for (const stageId of planned.keys()) visit(stageId);

  if (template.deliverySpec && planned.has("deliver") === false) {
    ordered.push({
      stageId: "deliver",
      origin: "closure",
      params: { deliverySpec: template.deliverySpec },
    });
  }

  return { templateId, stages: ordered };
}
