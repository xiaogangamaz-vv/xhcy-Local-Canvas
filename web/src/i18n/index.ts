import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import { APP_NAME } from "@/constant/env";
import enUS from "@/i18n/locales/en-US";
import zhCN from "@/i18n/locales/zh-CN";

export type AppLocale = "zh-CN" | "en-US";

const LOCALE_STORAGE_KEY = "xhcy-canvas:locale";

// 白标：语言包里残留的上游品牌词统一换成 APP_NAME（VITE_APP_NAME 可覆盖）。
// 集中处理，避免逐条改 22 处文案时漏掉或改错插值。
const BRAND_WORDS = ["XHCY Canvas", "星火画布"];

function rebrand(value: unknown): unknown {
    if (typeof value === "string") return BRAND_WORDS.reduce((text, word) => text.split(word).join(APP_NAME), value);
    if (Array.isArray(value)) return value.map(rebrand);
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, rebrand(item)]));
    }
    return value;
}

i18n.use(initReactI18next).init({
    resources: {
        "zh-CN": { translation: rebrand(zhCN) as typeof zhCN },
        "en-US": { translation: rebrand(enUS) as typeof enUS },
    },
    lng: (localStorage.getItem(LOCALE_STORAGE_KEY) as AppLocale) || "zh-CN",
    fallbackLng: "zh-CN",
    supportedLngs: ["zh-CN", "en-US"],
    initAsync: false,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
});

export function changeAppLocale(locale: AppLocale) {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    return i18n.changeLanguage(locale);
}

export default i18n;
