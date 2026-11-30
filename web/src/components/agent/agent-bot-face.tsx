import { useEffect, useState, type ReactNode } from "react";

import { canvasThemes } from "@/lib/canvas-theme";

type AgentTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

export type AgentBotExpression = "idle" | "typing" | "thinking" | "happy" | "error" | "sleep";

const FACE_CSS = `
.abf-blink{transform-box:fill-box;transform-origin:center;animation:abf-blink 4.6s ease-in-out infinite}
@keyframes abf-blink{0%,91%,100%{transform:scaleY(1)}94.5%{transform:scaleY(.08)}98%{transform:scaleY(1)}}
.abf-bob{animation:abf-bob 1.1s ease-in-out infinite alternate}
@keyframes abf-bob{from{transform:translateY(-1px)}to{transform:translateY(1.5px)}}
.abf-shake{animation:abf-shake .38s ease-in-out 2}
@keyframes abf-shake{0%,100%{transform:translateX(0)}25%{transform:translateX(-2px)}75%{transform:translateX(2px)}}
.abf-breathe{animation:abf-breathe 3.2s ease-in-out infinite alternate}
@keyframes abf-breathe{from{transform:translateY(0)}to{transform:translateY(1.5px)}}
.abf-z{animation:abf-bob 2.4s ease-in-out infinite alternate}
`;

/**
 * 初始页的机器人脸：纯 SVG，颜色全部走画布主题。
 * 表情只换眼睛/嘴的画法；idle 时眨眼并轻微跟随光标。
 */
export function AgentBotFace({ size = 56, expression = "idle", theme }: { size?: number; expression?: AgentBotExpression; theme: AgentTheme }) {
    const [look, setLook] = useState({ x: 0, y: 0 });
    const follow = expression === "idle" || expression === "typing";
    useEffect(() => {
        if (!follow) {
            setLook({ x: 0, y: 0 });
            return;
        }
        const onMove = (event: PointerEvent) => {
            setLook({
                x: (event.clientX / window.innerWidth - 0.5) * 5,
                y: (event.clientY / window.innerHeight - 0.5) * 4,
            });
        };
        window.addEventListener("pointermove", onMove);
        return () => window.removeEventListener("pointermove", onMove);
    }, [follow]);

    const ink = theme.node.text;
    const faceInk = theme.toolbar.panel;
    const strokeProps = { stroke: faceInk, strokeLinecap: "round" as const, fill: "none" };
    let eyes: ReactNode;
    let mouth: ReactNode;
    if (expression === "typing") {
        eyes = (
            <>
                <rect x="24" y="24" width="3" height="13" rx="1.5" fill={faceInk} />
                <rect x="37" y="24" width="3" height="13" rx="1.5" fill={faceInk} />
            </>
        );
        mouth = <path d="M26.5 41.5 Q32 46 37.5 41.5" strokeWidth="2.6" {...strokeProps} />;
    } else if (expression === "thinking") {
        eyes = (
            <>
                <rect x="22.5" y="24" width="6" height="5" rx="2.5" fill={faceInk} />
                <rect x="35.5" y="24" width="6" height="5" rx="2.5" fill={faceInk} />
            </>
        );
        mouth = <circle cx="32" cy="43.5" r="1.7" fill={faceInk} />;
    } else if (expression === "happy") {
        eyes = (
            <>
                <path d="M21 31 Q25.5 24.5 30 31" strokeWidth="3" {...strokeProps} />
                <path d="M34 31 Q38.5 24.5 43 31" strokeWidth="3" {...strokeProps} />
            </>
        );
        mouth = <path d="M25 40 Q32 48.5 39 40" strokeWidth="2.8" {...strokeProps} />;
    } else if (expression === "error") {
        eyes = (
            <>
                <path d="M22 26 L29 33 M29 26 L22 33" strokeWidth="2.6" {...strokeProps} />
                <path d="M35 26 L42 33 M42 26 L35 33" strokeWidth="2.6" {...strokeProps} />
            </>
        );
        mouth = <path d="M27.5 45 Q32 42.5 36.5 45" strokeWidth="2.4" {...strokeProps} />;
    } else if (expression === "sleep") {
        eyes = (
            <>
                <path d="M22 30.5 H29" strokeWidth="3" {...strokeProps} />
                <path d="M35 30.5 H42" strokeWidth="3" {...strokeProps} />
            </>
        );
        mouth = <path d="M28.5 42.5 Q32 44.5 35.5 42.5" strokeWidth="2.2" {...strokeProps} />;
    } else {
        eyes = (
            <>
                <rect x="22.5" y="26" width="6" height="10" rx="3" fill={faceInk} />
                <rect x="35.5" y="26" width="6" height="10" rx="3" fill={faceInk} />
            </>
        );
        mouth = <path d="M26.5 41.5 Q32 46 37.5 41.5" strokeWidth="2.6" {...strokeProps} />;
    }

    return (
        <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="shrink-0">
            <style>{FACE_CSS}</style>
            <g className={expression === "error" ? "abf-shake" : expression === "sleep" ? "abf-breathe" : undefined}>
                <rect x="7" y="7" width="50" height="50" rx="16" fill={ink} stroke={ink} strokeWidth="1.5" />
                <g style={{ transform: `translate(${look.x}px, ${look.y}px)` }}>
                    <g className={expression === "idle" ? "abf-blink" : expression === "typing" ? "abf-bob" : undefined}>{eyes}</g>
                    {mouth}
                </g>
                {expression === "sleep" ? (
                    <text x="46" y="18" fontSize="11" fontWeight="600" fill={faceInk} opacity="0.65" className="abf-z">
                        Z
                    </text>
                ) : null}
            </g>
        </svg>
    );
}
