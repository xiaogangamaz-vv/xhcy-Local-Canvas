import type { StageDefinition, TemplateDefinition } from "./types.js";

/**
 * 服装图案提取链阶段注册表（0–10）与首批任务模板。
 * 口径来源：《方案-服装图案提取-按需调度架构》第一、二章。
 * 扩展只动这张表，不动规划器与引擎。
 */
export const GARMENT_STAGES: StageDefinition[] = [
  {
    id: "preflight", numericId: 0, name: "预检分流",
    inputTypes: ["SourceImage"], outputType: "PreflightReport",
    hardDeps: [], softDeps: [], fee: "free", critical: true, optional: false,
    capabilitySlot: "vision.structured",
  },
  {
    id: "segment", numericId: 1, name: "衣物分割",
    inputTypes: ["SourceImage"], outputType: "GarmentMask",
    hardDeps: ["preflight"], softDeps: [], fee: "free", critical: false, optional: false,
    capabilitySlot: "image.segment", fallbackNote: "fallback: 备选分割管线",
  },
  {
    id: "locate", numericId: 2, name: "图案定位",
    inputTypes: ["SourceImage"], outputType: "PrintRegionSet",
    hardDeps: ["preflight"], softDeps: ["segment"], softAutoInclude: true,
    fee: "free", critical: true, optional: false,
    capabilitySlot: "vision.structured",
  },
  {
    id: "flatten", numericId: 3, name: "展平矫正",
    inputTypes: ["PrintRegionSet"], outputType: "FlatPrint",
    hardDeps: ["locate"], softDeps: [], fee: "free", critical: false, optional: false,
  },
  {
    id: "cutout", numericId: 4, name: "精确抠图",
    inputTypes: ["PrintRegionSet"], outputType: "AlphaCutout",
    // flatten 是替代输入路径（有 FlatPrint 时优先），不自动纳入闭包。
    hardDeps: ["locate"], softDeps: ["flatten"], softAutoInclude: false,
    fee: "free", critical: true, optional: false,
    capabilitySlot: "image.segment",
  },
  {
    id: "repair", numericId: 5, name: "遮挡修复",
    inputTypes: ["AlphaCutout"], outputType: "RepairedPrint",
    hardDeps: ["cutout"], softDeps: [], fee: "paid", critical: false, optional: false,
    capabilitySlot: "image.edit.inpaint",
  },
  {
    id: "clean", numericId: 6, name: "去皱去影",
    inputTypes: ["AlphaCutout"], outputType: "CleanPrint",
    hardDeps: ["cutout"], softDeps: [], fee: "free", critical: false, optional: false,
  },
  {
    id: "upscale", numericId: 7, name: "清晰化/超分",
    inputTypes: ["AlphaCutout"], outputType: "HiResPrint",
    hardDeps: ["cutout"], softDeps: [], fee: "paid", critical: false, optional: true,
    optInOnly: true, capabilitySlot: "image.upscale",
  },
  {
    id: "vectorize", numericId: 8, name: "矢量化",
    inputTypes: ["AlphaCutout"], outputType: "VectorPrint",
    hardDeps: ["cutout"], softDeps: ["clean"], softAutoInclude: true,
    fee: "free", critical: false, optional: false, optInOnly: true,
  },
  {
    id: "layer", numericId: 9, name: "分层",
    inputTypes: ["VectorPrint"], outputType: "LayeredPrint",
    hardDeps: ["vectorize"], softDeps: [], fee: "free", critical: false, optional: false,
  },
  {
    id: "deliver", numericId: 10, name: "质检交付",
    inputTypes: [], outputType: "DeliveryBundle",
    hardDeps: [], softDeps: [], fee: "free", critical: true, optional: false,
  },
];

export const GARMENT_TEMPLATES: TemplateDefinition[] = [
  {
    id: "extract-basic", name: "快速提取",
    seedStages: ["preflight", "locate", "cutout"],
    params: { cutout: { mode: "fast" } },
    deliverySpec: "图案裁切图（保留原始形态，含展平前形变，明示）",
  },
  {
    id: "extract-alpha", name: "透明底提取",
    seedStages: ["preflight", "locate", "cutout"],
    params: { cutout: { mode: "alpha" } },
    deliverySpec: "透明 PNG",
  },
  {
    id: "extract-clean", name: "干净提取",
    seedStages: ["preflight", "locate", "cutout", "clean"],
    autoIncludeSoftDeps: ["segment"],
    params: { cutout: { mode: "alpha" } },
    deliverySpec: "透明 PNG（设计色）",
  },
  {
    id: "extract-restore", name: "完整修复提取",
    seedStages: ["preflight", "locate", "flatten", "cutout", "repair"],
    params: { cutout: { mode: "alpha" } },
    deliverySpec: "透明 PNG + 补全披露图",
  },
  {
    id: "print-vector", name: "矢量交付",
    seedStages: ["preflight", "locate", "cutout", "vectorize"],
    autoIncludeSoftDeps: ["clean"],
    params: { vectorize: { tier: "general" } },
    deliverySpec: "SVG（分色路径）+ PNG 预览",
  },
  {
    id: "print-press", name: "印刷制版",
    seedStages: ["preflight", "locate", "flatten", "cutout", "clean", "vectorize", "layer"],
    conditionalStages: { repair: "damageDetected" },
    params: { cutout: { mode: "alpha" }, vectorize: { tier: "print" } },
    deliverySpec: "分层 SVG + 专色层 + 色值表",
  },
  {
    id: "upscale-only", name: "只要高清",
    seedStages: ["cutout", "upscale"],
    deliverySpec: "高清 PNG",
  },
  {
    id: "locate-only", name: "只定位",
    seedStages: ["preflight", "locate"],
    autoIncludeSoftDeps: ["segment"],
    deliverySpec: "标注图 + 清单（不产出图案本体）",
  },
];

export function stageById(stages: StageDefinition[], id: string): StageDefinition {
  const def = stages.find((s) => s.id === id);
  if (!def) throw new Error(`未注册的阶段：${id}`);
  return def;
}
