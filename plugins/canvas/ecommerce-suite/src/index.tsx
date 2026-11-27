import { __ic_h, __ic_frag } from "./runtime-react";
import type { CanvasNodeContext, CanvasPlugin } from "../../sdk/src/types";
import styles from "./styles.css";
import { BriefNodeContent } from "./components/BriefNode";
import { DetailPageNodeContent } from "./components/DetailPageNode";
import { PlanMasterNodeContent } from "./components/PlanMasterNode";
import { PoseReferenceNodeContent } from "./components/PoseReferenceNode";
import { ShotCardNodeContent } from "./components/ShotCardNode";
import { DEFAULT_BRIEF } from "./types";

// Ensure JSX factory symbols are retained in bundle
void __ic_h;
void __ic_frag;

export default function createEcommerceSuitePlugin(): CanvasPlugin {
    return {
        id: "ecommerce-suite",
        name: "电商套图 / 详情页设计",
        version: "0.2.0",
        description: "电商主图套图 + 详情页长图：可用画布渠道独立运行，也可切到 ComfyUI 技能包；含策划审阅、单图卡片、提案确认、质检与长图合成。",
        css: styles,
        nodes: [
            {
                type: "ecommerce:product-brief",
                title: "电商套图 · 商品资料",
                icon: "🛍️",
                description: "上传商品图、填写真实卖点、选择平台与套图张数 (6-8张)",
                defaultSize: { width: 420, height: 600 },
                defaultMetadata: { brief: DEFAULT_BRIEF } as unknown as Record<string, unknown>,
                minimapColor: "#2563eb",
                showInCreateMenu: true,
                hasSourceHandle: true,
                Content: ({ ctx }: { ctx: CanvasNodeContext }) => <BriefNodeContent ctx={ctx} />,
            },
            {
                type: "ecommerce:plan-master",
                title: "电商套图 · 策划审阅",
                icon: "📋",
                description: "审阅 Skill 策划 JSON、查看证据账本与风格锁定、派生套图卡片",
                defaultSize: { width: 480, height: 620 },
                defaultMetadata: {
                    brief: DEFAULT_BRIEF,
                    plan: null,
                    rawPlanJson: "",
                    problems: [],
                    ok: false,
                    reviewText: "",
                    status: "idle",
                } as unknown as Record<string, unknown>,
                minimapColor: "#10b981",
                showInCreateMenu: true,
                hasSourceHandle: true,
                Content: ({ ctx }: { ctx: CanvasNodeContext }) => <PlanMasterNodeContent ctx={ctx} />,
            },
            {
                type: "ecommerce:shot-card",
                title: "电商套图 · 单图卡片",
                icon: "🖼️",
                description: "单张主图/附图设计卡片，支持编辑文案与提示词、单独上传参考图及「只重做这张」",
                defaultSize: { width: 340, height: 480 },
                defaultMetadata: {
                    slotIndex: 1,
                    status: "idle",
                } as unknown as Record<string, unknown>,
                minimapColor: "#f59e0b",
                showInCreateMenu: true,
                hasSourceHandle: true,
                Content: ({ ctx }: { ctx: CanvasNodeContext }) => <ShotCardNodeContent ctx={ctx} />,
            },
            {
                type: "ecommerce:detail-page",
                title: "电商详情页 · 长图编排",
                icon: "📄",
                description: "淘宝/京东/抖音/A+ 详情页：结构策划 → 逐屏出图 → 前端合成文字 → 拼长图导出",
                defaultSize: { width: 460, height: 720 },
                defaultMetadata: {
                    platform: "taobao",
                    screenCount: 6,
                    screens: [],
                    status: "idle",
                } as unknown as Record<string, unknown>,
                minimapColor: "#8b5cf6",
                showInCreateMenu: true,
                hasSourceHandle: false,
                Content: ({ ctx }: { ctx: CanvasNodeContext }) => <DetailPageNodeContent ctx={ctx} />,
            },
            {
                type: "ecommerce:pose-reference",
                title: "参考图库 · 姿势/服装/人像",
                icon: "🧍",
                description: "本地图库（1439 姿势 + 1407 服装 + 1499 人像），选中即可设为卡片的参考图",
                defaultSize: { width: 460, height: 640 },
                defaultMetadata: { kind: "pose", keyword: "", category: "", sfw: true } as unknown as Record<string, unknown>,
                minimapColor: "#ec4899",
                showInCreateMenu: true,
                hasSourceHandle: true,
                Content: ({ ctx }: { ctx: CanvasNodeContext }) => <PoseReferenceNodeContent ctx={ctx} />,
            },
        ],
    };
}
