/**
 * 内置提示词模板（随画布发布，默认自带）：与用户自存的风格模板分开展示，
 * 不进 localforage 存储、不可删除。点选语义是「完整提示词填入提示词框」
 * （整段替换），不同于自存模板的片段拼接。
 * 提示词正文为用户 2026-12-23 提供的原文，一字不改；单测以 sha256 锁定，
 * 改文案必须同步更新 builtin-prompt-templates.test.ts 的期望哈希。
 */

export type BuiltinPromptTemplate = {
    id: string;
    name: string;
    /** 完整提示词正文，点选后整段填入提示词框。 */
    prompt: string;
    /** 建议宽高比（仅作提示展示，不静默改用户已选参数）。 */
    aspectRatio?: string;
    /** 使用前提提示（如需先接参考图），展示在模板 title 里。 */
    note?: string;
};

export const BUILTIN_PROMPT_TEMPLATES: readonly BuiltinPromptTemplate[] = [
    {
        id: "builtin-persona-character-board",
        name: "人物多视角设计资产",
        aspectRatio: "16:9",
        note: "需上传人物参考图",
        prompt: "THE PERSONA V4.1 — ADAPTIVE CHARACTER DESIGN STUDY\n\n\nCreate ONE photorealistic luxury fashion character board from the uploaded adult reference(s). Landscape 16:9, full bleed, 4K if available. Output only the finished image. All visible text in English.\n\n\nIDENTITY & WARDROBE\nCreate a distinct fictional adult inspired by the reference. Subtly vary facial geometry while retaining apparent age, complexion, characteristic features, hair, grooming, proportions and overall presence. Lock this new face and body across every view and detail. Vary expression naturally.\n\n\nUse the clearest face and most complete outfit references for the same subject. Ignore original poses and setting. Infer missing details conservatively. Preserve garment design, coverage, layers, patterns, seams, footwear and accessories. Keep fabric weight, folds, tension and drape physically credible in each pose.\n\n\nCOMPOSITION\nExactly FIVE appearances of the same character in one seamless studio scene. Use asymmetry, soft overlap and negative space. No boxed photos or heavy borders. Reserve the far-right 8–10% for a slim sidebar.\n\n\n1. Left third — oversized front-facing bust portrait, direct gaze, visible hairline, shoulders and neckline. Bleed left and bottom. Keep the face clear.\n2. Center-left — prominent head-to-toe rear or rear three-quarter view revealing outfit construction. Vary the action, weight shift and gaze. Overlap the portrait's shoulder slightly.\n3–5. Lower right — three distinct supporting poses below the detail row. Keep footwear in frame, consistent scale, believable height differences, a shared floor and contact shadows.\n\n\nDYNAMIC POSE DIRECTION\nDirect a fresh shoot for each reference. Let garment mobility, footwear, accessories and character mood guide movement. Silently explore several combinations and select the most distinctive, readable trio. Give each pose a different purpose: reveal the side silhouette, express personality, or show movement and fabric behavior.\n\n\nVary at least four traits between each pair: body angle, elevation, weight distribution, arm gesture, leg position, gaze, expression or motion. Avoid mirrored poses, repeated hair touching and identical hand placement. No fixed standing–kneeling–seated sequence. All three may be upright. Use a minimal neutral prop only if needed for support.\n\n\nChoose poses first, then arrange silhouettes and write captions. Adapt spacing to wide garments and gestures. If previous boards are supplied, use them only for layout and branding. Avoid their pose combinations and gestures. Never import their faces or outfits.\n\n\nDETAIL STUDIES\nAbove the supporting figures, set “DETAIL STUDIES” in spaced serif capitals with a fine rule. Align exactly FOUR equal circular macro photos in one evenly spaced horizontal row with delicate outlines. Select 1–2 distinctive facial details and 2–3 actual styling, garment or footwear details, totaling four. Choose what makes this reference unique.\n\n\nTYPE & ANNOTATIONS\nUpper left: “The Persona” in elegant copperplate signature script with “Character Design Study” beneath in small, widely spaced serif type. Use fine, legible handwriting in a contrasting wardrobe-derived ink for annotations.\n\n\nLabel the portrait “Front Portrait”. Name the other four poses after their visible actions in 2–4 words each. Beneath the circles, number four accurate short captions 01–04. Draw exactly NINE fine curved hand-drawn arrows, one from each caption to its subject. Point detail arrows upward. Keep text and arrows clear of faces, other labels and each other.\n\n\nRIGHT SIDEBAR\nUse a faint vertical divider and small handwritten headings. Under “Color Palette”, stack FIVE slim horizontal swatches sampled from clothing and accessories, excluding skin, shadows and background. Use tonal variations for monochrome outfits. Beneath each, print its matching uppercase six-digit HEX code in small, readable monospace. No color names.\n\n\nUnder “Fabric & Texture”, stack TWO compact square macro samples of actual garment materials or two distinct surfaces of one fabric. Show true weave, pattern and finish.\n\n\nFINISH\nAdapt the neutral backdrop, lighting and ink to each outfit. Use soft directional light, subtle rim light, natural skin texture, fine hair and accurate garment colors. Aim for an 85mm portrait, realistic full-body perspective and crisp macro detail.\n\n\nCheck identity, anatomy, hands, feet, garment continuity, counts, spelling, HEX formatting and arrow targets. No extra people, invented biography, watermarks or explanatory text.",
    },
];

/** 点选内置模板：完整提示词整段替换当前提示词。 */
export function applyBuiltinPromptTemplate(template: BuiltinPromptTemplate): string {
    return template.prompt;
}
