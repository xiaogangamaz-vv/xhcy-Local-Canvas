import { GARMENT_STAGES } from "./registry.js";
import type { StageExecutor } from "./engine.js";
import type { Artifact } from "./types.js";

export interface DeliveryItem {
  artifactId: string;
  type: string;
  stageId: string;
}

export interface DeliveryBundlePayload {
  items: DeliveryItem[];
  qc: {
    passed: boolean;
    /** 是否经生成式槽位（修复/超分）之手——忠实度契约要求披露。 */
    containsGenerated: boolean;
    notes: string[];
  };
}

function inputPayload(ctx: { artifacts: Artifact[] }): Record<string, unknown> {
  const source = ctx.artifacts.find((a) => a.type === "SourceImage");
  return (source?.payload as Record<string, unknown>) ?? {};
}

function preflightPayload(ctx: { artifacts: Artifact[] }): Record<string, unknown> {
  const report = ctx.artifacts.find((a) => a.type === "PreflightReport");
  return (report?.payload as Record<string, unknown>) ?? {};
}

/**
 * 本地确定性执行器（试点演示与测试用）：不调任何付费模型，
 * 按输入 payload 确定性地产出各阶段产物。真实链路中各阶段执行器
 * 由能力槽位绑定到用户渠道模型/本地管线，接口不变。
 */
export function createLocalGarmentExecutors(): Map<string, StageExecutor> {
  const executors = new Map<string, StageExecutor>();
  const define = (stageId: string, run: StageExecutor) => executors.set(stageId, run);

  define("preflight", async (ctx) => {
    const input = inputPayload(ctx);
    return {
      payload: {
        form: input.form ?? "flat",
        printCount: input.printCount ?? 1,
        damageDetected: input.damageDetected === true,
        qualityWarnings: [],
      },
    };
  });
  define("segment", async () => ({ payload: { maskCoverage: 0.82 } }));
  define("locate", async (ctx) => {
    const count = Number(preflightPayload(ctx).printCount ?? 1);
    return {
      payload: {
        regions: Array.from({ length: count }, (_, i) => ({ id: `r${i + 1}`, kind: "independent" })),
      },
    };
  });
  define("flatten", async () => ({ payload: { corrected: true, method: "perspective+tps" } }));
  define("cutout", async (ctx) => ({ payload: { mode: ctx.params.mode ?? "fast", alpha: true } }));
  define("repair", async () => ({
    payload: { repaired: true, generated: true, fidelity: "contains_generated" },
  }));
  define("clean", async () => ({ payload: { designColorsRestored: true } }));
  define("upscale", async () => ({ payload: { scale: 2, generated: true } }));
  define("vectorize", async (ctx) => ({ payload: { paths: 12, tier: ctx.params.tier ?? "general" } }));
  define("layer", async () => ({ payload: { layers: ["base", "main", "detail", "text"] } }));
  define("deliver", async (ctx) => {
    const items: DeliveryItem[] = ctx.artifacts
      .filter((a) => a.type !== "SourceImage")
      .map((a) => ({ artifactId: a.artifactId, type: a.type, stageId: a.stageId }));
    const containsGenerated = ctx.artifacts.some((a) => {
      const payload = a.payload as Record<string, unknown> | null;
      return !!payload && typeof payload === "object" && payload.generated === true;
    });
    const payload: DeliveryBundlePayload = {
      items,
      qc: {
        passed: true,
        containsGenerated,
        notes: [
          `交付规格：${String(ctx.params.deliverySpec ?? "标准交付")}`,
          ...(containsGenerated ? ["本结果含生成成分（修复/超分），回贴比对阈值已放宽并在此披露"] : []),
        ],
      },
    };
    return { payload: payload as unknown as Record<string, unknown> };
  });

  for (const def of GARMENT_STAGES) {
    if (!executors.has(def.id)) throw new Error(`本地执行器缺失阶段：${def.id}`);
  }
  return executors;
}
