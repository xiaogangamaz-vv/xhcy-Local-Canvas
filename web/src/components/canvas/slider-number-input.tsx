import { useRef, useState } from "react";
import { InputNumber } from "antd";

/**
 * 滑杆旁的数字框（#23）：可直接输入多位数（角度 -45、笔刷 160、缩放 150%），
 * 输入期用本地草稿、不逐字回写父级——否则首位数字会被 min 钳制/缩放回写打断后续输入。
 * Enter/失焦提交并钳到 [min,max]、按 step 小数位取整；Esc 或空/非法输入恢复原值（不静默改数）。
 */
export function SliderNumberInput({
    value,
    min,
    max,
    step = 1,
    suffix,
    ariaLabel,
    className = "w-[76px]",
    onCommit,
}: {
    value: number;
    min: number;
    max: number;
    step?: number;
    suffix?: string;
    ariaLabel: string;
    className?: string;
    onCommit: (value: number) => void;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const skipCommitRef = useRef(false);
    const decimals = step < 1 ? String(step).split(".")[1]?.length || 0 : 0;
    const display = draft ?? (decimals ? value.toFixed(decimals) : String(Math.round(value)));

    const commit = () => {
        if (skipCommitRef.current) {
            skipCommitRef.current = false;
            return;
        }
        if (draft === null) return;
        const parsed = Number(draft);
        setDraft(null);
        if (!draft.trim() || !Number.isFinite(parsed)) return;
        const clamped = Math.min(max, Math.max(min, parsed));
        onCommit(decimals ? Number(clamped.toFixed(decimals)) : Math.round(clamped));
    };

    return (
        <InputNumber
            className={className}
            size="small"
            controls={false}
            value={display}
            suffix={suffix}
            aria-label={ariaLabel}
            onFocus={(event) => {
                setDraft(decimals ? value.toFixed(decimals) : String(Math.round(value)));
                event.target.select();
            }}
            onChange={(next) => setDraft(next === null ? "" : String(next))}
            onBlur={commit}
            onKeyDown={(event) => {
                if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                if (event.key === "Escape") {
                    skipCommitRef.current = true;
                    setDraft(null);
                    (event.target as HTMLInputElement).blur();
                }
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        />
    );
}
