import { createBrowserRouter, Outlet } from "react-router-dom";

import { AnalyticsTracker } from "@/components/layout/analytics-tracker";
import { RouteErrorBoundary } from "@/components/layout/app-error-boundary";
import UserLayout from "@/layouts/user-layout";
import AssetsPage from "@/pages/assets";
import CanvasPage from "@/pages/canvas";
import CanvasProjectPage from "@/pages/canvas/project";
import ConfigPage from "@/pages/config";
import HomePage from "@/pages/home";
import ImagePage from "@/pages/image";
import NotFound from "@/pages/not-found";
import PromptsPage from "@/pages/prompts";
import VideoPage from "@/pages/video";

// 部署在子路径时（VITE_BASE=/canvas/）路由前缀要跟着走，否则站内跳转会跳出子路径。
const basename = import.meta.env.BASE_URL.replace(/\/+$/, "") || "/";

export const router = createBrowserRouter(
    [
        {
            // 路由内渲染错误先被 data router 交给最近的 errorElement，没有它就显示默认英文
            // 错误页，外层 AppErrorBoundary 接不到。根路由一处覆盖全部子路由（错误向上冒泡
            // 到这里）；子路由无需各自配。兜底屏与 AppErrorBoundary 共用同一组件。
            errorElement: <RouteErrorBoundary />,
            element: (
                <UserLayout>
                    <AnalyticsTracker />
                    <Outlet />
                </UserLayout>
            ),
            children: [
                { path: "/", element: <HomePage /> },
                { path: "/image", element: <ImagePage /> },
                { path: "/video", element: <VideoPage /> },
                { path: "/assets", element: <AssetsPage /> },
                { path: "/prompts", element: <PromptsPage /> },
                { path: "/canvas", element: <CanvasPage /> },
                { path: "/canvas/:id", element: <CanvasProjectPage /> },
                { path: "/config", element: <ConfigPage /> },
            ],
        },
        // 与根路由平级的兜底路由不在根路由子树内，单独配 errorElement 才覆盖全站。
        { path: "*", element: <NotFound />, errorElement: <RouteErrorBoundary /> },
    ],
    { basename },
);
