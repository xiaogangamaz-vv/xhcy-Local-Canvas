import { Component, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

// 全局错误边界：任一页面渲染抛错时显示兜底页（错误原文 + 重新显示/刷新），而不是整页白屏。
// 本地数据保存在 localforage 里，渲染错误本身不会删除它；兜底页只用原生元素，避免依赖可能已损坏的上下文。
type Labels = { title: string; description: string; retry: string; reload: string };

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
        const { labels } = this.props;
        if (!error) return this.props.children;
        return (
            <div className="flex h-dvh items-center justify-center bg-background px-6 py-10 text-foreground">
                <section className="w-full max-w-lg text-center">
                    <h1 className="text-2xl font-semibold">{labels.title}</h1>
                    <p className="mt-3 text-sm leading-6 text-stone-500 dark:text-stone-400">{labels.description}</p>
                    <pre className="mt-6 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-stone-200 bg-white p-4 text-left text-xs leading-5 text-red-700 dark:border-stone-800 dark:bg-stone-900 dark:text-red-300">
                        {error.message || String(error)}
                    </pre>
                    <div className="mt-8 flex flex-wrap justify-center gap-3">
                        <button
                            type="button"
                            onClick={() => this.setState({ error: null })}
                            className="inline-flex h-10 items-center rounded-lg bg-stone-950 px-4 text-sm font-medium text-white transition hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-950 dark:hover:bg-stone-200"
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
}

export default function AppErrorBoundary({ children }: { children: ReactNode }) {
    const { t } = useTranslation();
    return (
        <ErrorBoundaryCore
            labels={{
                title: t("errorBoundary.title"),
                description: t("errorBoundary.description"),
                retry: t("errorBoundary.retry"),
                reload: t("errorBoundary.reload"),
            }}
        >
            {children}
        </ErrorBoundaryCore>
    );
}
