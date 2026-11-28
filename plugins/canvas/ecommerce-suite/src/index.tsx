import { __ic_h, __ic_frag } from "./runtime-react";
import type { CanvasNodeContext, CanvasPlugin } from "../../sdk/src/types";
import styles from "./styles.css";
import { BriefNodeContent } from "./components/BriefNode";
import { DetailPageNodeContent } from "./components/DetailPageNode";
import { PlanMasterNodeContent } from "./components/PlanMasterNode";
import { ImageListNodeContent } from "./components/ImageListNode";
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
        version: "0.4.0",
        description: "电商主图套图 + 详情页长图：一条链逐步推进 — 商品信息 → 方案确认 → 每张图安排 → 单张图。每步可编辑确认，一次只出 1 张图，不批量出图。",
        css: styles,
        nodes: [
            {
                type: "ecommerce:product-brief",
                title: "电商套图 · 商品信息",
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
                title: "电商套图 · 方案确认",
                icon: "📋",
                description: "看方案、卖点依据和全套统一要求，确认没问题后生成「每张图安排」节点",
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
                type: "ecommerce:image-list",
                title: "电商套图 · 每张图安排",
                icon: "🗂️",
                description: "列出每张图讲什么、图片上写什么字，逐张建单张图节点（这里不出图）",
                defaultSize: { width: 400, height: 540 },
                defaultMetadata: {
                    brief: DEFAULT_BRIEF,
                    plan: null,
                    rawPlanJson: "",
                    problems: [],
                    ok: false,
                    reviewText: "",
                    status: "idle",
                } as unknown as Record<string, unknown>,
                minimapColor: "#0ea5e9",
                showInCreateMenu: true,
                hasSourceHandle: true,
                Content: ({ ctx }: { ctx: CanvasNodeContext }) => <ImageListNodeContent ctx={ctx} />,
            },
            {
                type: "ecommerce:shot-card",
                title: "电商套图 · 单张图",
                icon: "🖼️",
                description: "一张主图/附图的设计与出图：改图片上的文字和画面描述、单独上传参考图、只生成这一张",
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
                title: "电商详情页 · 逐屏设计",
                icon: "📄",
                description: "淘宝/京东/抖音/A+ 详情页：先定每屏安排 → 逐屏出图（一次一屏）→ 合成文字 → 拼长图导出",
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
                description: "本地图库（1439 姿势 + 1407 服装 + 1499 人像），选中即可设为单张图的参考图",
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
