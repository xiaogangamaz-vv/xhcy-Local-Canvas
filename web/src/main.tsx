import React from "react";
import { createRoot } from "react-dom/client";
import "antd/dist/reset.css";
import "streamdown/styles.css";
import "@fontsource/noto-sans-sc/400.css";
import "@fontsource/noto-sans-sc/500.css";
import "@fontsource/noto-sans-sc/700.css";
import "./styles/globals.css";
import { RouterProvider } from "react-router-dom";

import AppErrorBoundary from "@/components/layout/app-error-boundary";
import { AppProviders } from "@/components/layout/app-providers";
import { APP_DESCRIPTION, APP_NAME } from "@/constant/env";
import "@/i18n";
import { initAnalytics } from "@/lib/analytics";
import { initChannelModelSync } from "@/lib/channel-model-sync";
import { router } from "@/router";

initAnalytics();
// 渠道模型自动同步：平台新模型打开画布即自动进选择器，不再靠手动拉取勾选。
initChannelModelSync();

// 白标：标题与描述由构建变量决定（VITE_APP_NAME / VITE_APP_DESCRIPTION）。
document.title = APP_NAME;
const descriptionMeta = document.querySelector('meta[name="description"]');
if (descriptionMeta) descriptionMeta.setAttribute("content", APP_DESCRIPTION);

createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <AppProviders>
            <AppErrorBoundary>
                <RouterProvider router={router} />
            </AppErrorBoundary>
        </AppProviders>
    </React.StrictMode>,
);
