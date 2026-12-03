// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { imageRetryPlan } from "./image-thumbnail";

describe("imageRetryPlan", () => {
    test("有 storageKey 走 blob：从本地存储重新取原图换新对象 URL", () => {
        expect(imageRetryPlan("image:abc")).toBe("blob");
    });

    test("无 storageKey 走 reload：远程/直链只能原地址重挂", () => {
        expect(imageRetryPlan(undefined)).toBe("reload");
        expect(imageRetryPlan("")).toBe("reload");
    });
});
