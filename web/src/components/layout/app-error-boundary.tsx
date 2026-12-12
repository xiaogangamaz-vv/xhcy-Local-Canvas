import { Component, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { isRouteErrorResponse, useLocation, useNavigate, useRouteError } from "react-router-dom";

// 全局错误兜底：任一页面渲染抛错时显示兜底页（错误原文 + 重新显示/刷新），而不是整页白屏或
// React Router 默认英文错误页。本地数据保存在 localforage 里，渲染错误本身不会删除它；
// 兜底页只用原生元素，避免依赖可能已损坏的上下文。
// 两条入口共用同一兜底屏：
// - AppErrorBoundary（class 边界，包在 RouterProvider 外）：兜路由外错误（providers 等），
//   retry = 清除边界状态重新渲染 children。
// - RouteErrorBoundary（根路由 errorElement）：data router 会先把路由内渲染错误交给
//   errorElement，没有它就显示默认英文页，外层 class 边界根本接不到；retry = 对当前
//   URL 发起一次 replace 导航（带新 state），路由器清除错误状态并重新渲染路由元素，
//   若错误原因还在会再次落回本兜底屏，而不是点了没反应。
type Labels = { title: string; description: string; retry: string; reload: string };

function useErrorLabels(): Labels {
    const { t } = useTranslation();
    return {
        title: t("errorBoundary.title"),
        description: t("errorBoundary.description"),
        retry: t("errorBoundary.retry"),
        reload: t("errorBoundary.reload"),
    };
}

function ErrorFallback({ labels, message, onRetry }: { labels: Labels; message: string; onRetry: () => void }) {
    return (
        <div className="flex h-dvh items-center justify-center bg-background px-6 py-10 text-foreground">
            <section className="w-full max-w-lg text-center">
                <h1 className="text-2xl font-semibold">{labels.title}</h1>
                <p className="mt-3 text-sm leading-6 text-stone-500 dark:text-stone-400">{labels.description}</p>
                <pre className="mt-6 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-stone-200 bg-white p-4 text-left text-xs leading-5 text-red-700 dark:border-stone-800 dark:bg-stone-900 dark:text-red-300">
                    {message}
                </pre>
                <div className="mt-8 flex flex-wrap justify-center gap-3">
                    {/* 颜色走内联 style：antd reset 的 button{color:inherit} 是无层样式，会压过
                        Tailwind 分层工具类，深色下曾出现白底白字（PT-213 harness 实锤）。 */}
                    <button
                        type="button"
                        onClick={onRetry}
                        style={{ backgroundColor: "var(--foreground)", color: "var(--background)" }}
                        className="inline-flex h-10 items-center rounded-lg px-4 text-sm font-medium transition hover:opacity-85"
                    >
                        {labels.retry}
                    </button>
                    <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="inline-flex h-10 items-center rounded-lg border border-stone-300 px-4 text-sm font-medium transition hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
                    >
                        {labels.reload}
                    </button>
                </div>
            </section>
        </div>
    );
}

class ErrorBoundaryCore extends Component<{ labels: Labels; children: ReactNode }, { error: Error | null }> {
    state: { error: Error | null } = { error: null };

    static getDerivedStateFromError(error: Error) {
        return { error };
    }

    componentDidCatch(error: Error) {
        console.error("[app-error-boundary]", error);
    }

    render() {
        const { error } = this.state;
        if (!error) return this.props.children;
        return <ErrorFallback labels={this.props.labels} message={error.message || String(error)} onRetry={() => this.setState({ error: null })} />;
    }
}

export default function AppErrorBoundary({ children }: { children: ReactNode }) {
    const labels = useErrorLabels();
    return <ErrorBoundaryCore labels={labels}>{children}</ErrorBoundaryCore>;
}

/** 把 useRouteError 的未知错误压成兜底屏可显示的原文（渲染错误 / 路由响应 / 其它抛值）。 */
export function routeErrorMessage(error: unknown): string {
    if (isRouteErrorResponse(error)) {
        const data = typeof error.data === "string" ? error.data : "";
        return [`${error.status} ${error.statusText}`.trim(), data].filter(Boolean).join("\n");
    }
    if (error instanceof Error) return error.message || String(error);
    return String(error);
}

export function RouteErrorBoundary() {
    const error = useRouteError();
    const navigate = useNavigate();
    const location = useLocation();
    const labels = useErrorLabels();

    useEffect(() => {
        console.error("[route-error-boundary]", error);
    }, [error]);

    return (
        <ErrorFallback
            labels={labels}
            message={routeErrorMessage(error)}
            onRetry={() => navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: { errorRetryAt: Date.now() } })}
        />
    );
}
