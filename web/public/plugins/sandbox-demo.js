/**
 * B2 沙箱节点格式样例插件（插件安全线第 4 批）。
 *
 * 与传统插件的区别：节点不提供 React Content 组件，而是声明 renderMode: "sandbox" +
 * sandboxHtml（一段可含 <style>/<script> 的 HTML 片段）。宿主把片段装进隔离 iframe
 * （sandbox="allow-scripts"、无 allow-same-origin、CSP 禁一切外连），插件代码碰不到
 * 页面、localStorage 与任何渠道密钥；与宿主的唯一通道是桥协议（window.XhcySandbox）：
 * 宿主下发 props（节点数据/主题/选中态），插件只能回三种意图——updateMetadata /
 * applyOps / requestSize，由宿主校验后执行。
 *
 * 本文件不登记在 public/plugins/index.json 里，不会被自动暂存。验收方式：
 * 插件管理面 → 按 URL 安装 http://localhost:3000/plugins/sandbox-demo.js（或 dev 服务器
 * 实际地址）→ 点「信任并启用」（B2 插件同样先过信任门）→ 新建节点菜单里选「沙箱计数卡」。
 *
 * 已知体感差异：iframe 内部的鼠标事件不冒泡到宿主，拖动节点请抓节点标题条或边框；
 * 点卡片内的按钮则直接在 iframe 内响应。
 */

const sandboxHtml = `
<style>
    .card { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; font-family: system-ui, sans-serif; background: var(--xhcy-node-panel, transparent); color: var(--xhcy-node-text, #222); }
    .label { font-size: 12px; letter-spacing: .18em; opacity: .65; }
    .count { font-size: 52px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; }
    .row { display: flex; gap: 8px; }
    button { border: 1px solid var(--xhcy-node-stroke, #ccc); background: var(--xhcy-toolbar-active-bg, #eee); color: var(--xhcy-toolbar-active-text, #222); border-radius: 999px; padding: 6px 16px; font-size: 13px; cursor: pointer; }
    button:active { transform: scale(.96); }
    .note { font-size: 11px; opacity: .55; padding: 0 12px; text-align: center; }
</style>
<div class="card">
    <div class="label">SANDBOX COUNTER</div>
    <div class="count" id="count">0</div>
    <div class="row">
        <button id="inc" type="button">+1</button>
        <button id="reset" type="button">归零</button>
    </div>
    <div class="note">计数保存在节点 metadata 里：点按钮经桥发 updateMetadata 意图，宿主回写后以 props 回推刷新。</div>
</div>
<script>
    var count = 0;
    var el = document.getElementById("count");
    function render() { el.textContent = String(count); }
    window.XhcySandbox.onProps(function (props) {
        var value = props && props.metadata ? props.metadata.sandboxCount : undefined;
        count = typeof value === "number" && isFinite(value) ? value : 0;
        render();
    });
    document.getElementById("inc").addEventListener("click", function () {
        count += 1;
        render();
        window.XhcySandbox.updateMetadata({ sandboxCount: count });
    });
    document.getElementById("reset").addEventListener("click", function () {
        count = 0;
        render();
        window.XhcySandbox.updateMetadata({ sandboxCount: 0 });
    });
    render();
</script>
`;

export default {
    id: "sandbox-demo",
    name: "沙箱演示（B2）",
    version: "1.0.0",
    description: "B2 沙箱节点格式样例：计数卡渲染器跑在隔离 iframe 里，只能经桥协议与宿主通信。",
    permissions: ["canvas-write"],
    nodes: [
        {
            type: "sandbox-demo:counter",
            title: "沙箱计数卡",
            icon: "🔢",
            description: "B2 沙箱节点样例：iframe 隔离渲染 + 桥协议回写计数。",
            defaultSize: { width: 300, height: 240 },
            defaultMetadata: { sandboxCount: 0 },
            renderMode: "sandbox",
            sandboxHtml,
        },
    ],
};
