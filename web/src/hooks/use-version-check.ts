import { useCallback, useMemo, useState } from "react";
import { App } from "antd";
import { useTranslation } from "react-i18next";
import { APP_VERSION } from "@/constant/env";
import type { ReleaseInfo } from "@/lib/release";

// 白标改造：不再请求上游仓库，版本信息全部来自构建期打包的本地 CHANGELOG。
function readLocalReleases(): ReleaseInfo[] {
    return __APP_RELEASES__ || [];
}

export function useVersionCheck() {
    const { t } = useTranslation();
    const currentVersion = APP_VERSION;
    const { message } = App.useApp();
    const releases = useMemo(readLocalReleases, []);
    const [open, setOpen] = useState(false);

    const openReleaseModal = useCallback(() => {
        setOpen(true);
    }, []);

    const checkLatestRelease = useCallback(
        async (showMessage = false) => {
            if (showMessage) message.success(t("version.updated"));
            return true;
        },
        [message, t],
    );

    return {
        open,
        setOpen,
        openReleaseModal,
        latestVersion: currentVersion,
        releases,
        checking: false,
        hasNewVersion: false,
        checkLatestRelease,
    };
}
