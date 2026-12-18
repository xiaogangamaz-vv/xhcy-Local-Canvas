// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 连线交互元素标记对账（PT-025：端点重连手柄缺 data-connection-id，
 * pointerdown 被判背景点击，平移/框选先行抢走手势，重连不可达）。
 *
 * xhcy-canvas 的 handlePointerDown 在 pointerdown 阶段用
 * closest("[data-node-id],[data-connection-id]") 判背景：判为背景就启动
 * 平移/框选并 setPointerCapture，元素自己的 onMouseDown stopPropagation
 * 挡不住（pointerdown 先于 mousedown）。所以画布内每个可交互的连线元素
 * 都必须带 data-connection-id。本文件把「连线侧标记」与「画布侧判定」
 * 逐项对账，任一侧单独改动都会变红；真实拖拽行为由浏览器回归覆盖。
 */

const DIR = (import.meta as unknown as { dir: string }).dir;
const read = (relative: string) => readFileSync(join(DIR, relative), "utf8");

const CONNECTIONS = read("./canvas-connections.tsx");
const CANVAS = read("./xhcy-canvas.tsx");

// ConnectionPath 函数体（到 ActiveConnectionPath 之前）。
const PATH_BODY = CONNECTIONS.slice(CONNECTIONS.indexOf("export const ConnectionPath = memo(function ConnectionPath"), CONNECTIONS.indexOf("export function ActiveConnectionPath"));
// renderHandle 块：从定义到 return ( 之前，含两端共用的手柄命中圈。
const HANDLE_BLOCK = PATH_BODY.slice(PATH_BODY.indexOf("const renderHandle"), PATH_BODY.indexOf("return ("));

describe("连线交互元素 data-connection-id 标记", () => {
    test("画布背景判定认 data-connection-id（对账的另一侧）", () => {
        expect(CANVAS).toContain('closest("[data-node-id],[data-connection-id]")');
    });

    test("连线命中路径带标记（选中/右键删除入口）", () => {
        const hitPath = PATH_BODY.slice(PATH_BODY.indexOf("<path"), PATH_BODY.indexOf("/>", PATH_BODY.indexOf("<path")));
        expect(hitPath).toContain("data-connection-id={connection.id}");
        expect(hitPath).toContain("onSelect(connection.id)");
    });

    test("重连手柄命中圈带标记且两端共用同一渲染（源/目标都覆盖）", () => {
        expect(HANDLE_BLOCK).toContain("data-connection-id={connection.id}");
        expect(HANDLE_BLOCK).toContain("onReconnectStart?.(event, connection.id, end)");
        expect(PATH_BODY).toContain('renderHandle("from", startX, startY)');
        expect(PATH_BODY).toContain('renderHandle("to", endX, endY)');
    });

    test("不可交互的连线绘制元素 pointerEvents none，不会被判为背景点击目标", () => {
        // 可见路径与手柄可见圈显式 none；准入环显式 none；
        // ActiveConnectionPath 无显式值，继承 svg 父层的 pointerEvents none。
        expect(PATH_BODY.match(/pointerEvents: "none"/g)?.length).toBe(2);
        const ring = CONNECTIONS.slice(CONNECTIONS.indexOf("export function ConnectionPortRing"));
        expect(ring).toContain('pointerEvents: "none"');
    });
});
