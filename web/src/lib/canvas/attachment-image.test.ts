// @ts-ignore bun:test 仅在 bun test 运行时可用，类型声明不在 web 的 tsconfig 范围内。
import { describe, expect, test } from "bun:test";

import { ATTACHMENT_IMAGE_EDGE_LADDER, ATTACHMENT_IMAGE_MAX_DATA_URL_LENGTH, ATTACHMENT_IMAGE_MAX_EDGE, attachmentImageEncodeDecision, attachmentImageNeedsCompression, planAttachmentImageSize } from "./attachment-image";

describe("attachmentImageNeedsCompression", () => {
    test("边界常量与披露口径一致", () => {
        expect(ATTACHMENT_IMAGE_MAX_DATA_URL_LENGTH).toBe(1_200_000);
        expect(ATTACHMENT_IMAGE_MAX_EDGE).toBe(2560);
        expect(ATTACHMENT_IMAGE_EDGE_LADDER).toEqual([2560, 2048, 1536, 1024, 768]);
    });

    test("达标小图直达，体积或尺寸任一超限才压缩", () => {
        expect(attachmentImageNeedsCompression("image/png", 800, 600, 500_000)).toBe(false);
        expect(attachmentImageNeedsCompression("image/jpeg", 2560, 1440, 1_200_000)).toBe(false);
        // 实测事故图：11812×8351、base64 后约 25M 字符，两项都超。
        expect(attachmentImageNeedsCompression("image/jpeg", 11812, 8351, 25_000_000)).toBe(true);
        // 只有体积超（小尺寸高熵照片）。
        expect(attachmentImageNeedsCompression("image/png", 2000, 1500, 1_300_000)).toBe(true);
        // 只有尺寸超（低熵大图，体积不大）。
        expect(attachmentImageNeedsCompression("image/png", 4000, 3000, 900_000)).toBe(true);
    });

    test("GIF / SVG / 非图片永不压缩", () => {
        expect(attachmentImageNeedsCompression("image/gif", 4000, 4000, 9_000_000)).toBe(false);
        expect(attachmentImageNeedsCompression("image/svg+xml", 4000, 4000, 9_000_000)).toBe(false);
        expect(attachmentImageNeedsCompression("application/pdf", 4000, 4000, 9_000_000)).toBe(false);
        expect(attachmentImageNeedsCompression("", 4000, 4000, 9_000_000)).toBe(false);
    });
});

describe("planAttachmentImageSize", () => {
    test("按最长边等比缩小，只缩不放大", () => {
        expect(planAttachmentImageSize(11812, 8351, 0)).toEqual({ width: 2560, height: 1810 });
        expect(planAttachmentImageSize(1000, 500, 0)).toEqual({ width: 1000, height: 500 });
        expect(planAttachmentImageSize(4000, 2000, 4)).toEqual({ width: 768, height: 384 });
        expect(planAttachmentImageSize(2000, 4000, 2)).toEqual({ width: 768, height: 1536 });
    });

    test("rung 越界时钳到最后一档", () => {
        expect(planAttachmentImageSize(4000, 2000, 99)).toEqual({ width: 768, height: 384 });
    });
});

describe("attachmentImageEncodeDecision", () => {
    test("达标接受、未达标且有更低档则降档、最后一档带 oversized 接受", () => {
        expect(attachmentImageEncodeDecision(1_200_000, 0)).toBe("accept");
        expect(attachmentImageEncodeDecision(1_200_001, 0)).toBe("step-down");
        expect(attachmentImageEncodeDecision(1_200_001, 3)).toBe("step-down");
        expect(attachmentImageEncodeDecision(1_200_001, 4)).toBe("accept-oversized");
    });
});
