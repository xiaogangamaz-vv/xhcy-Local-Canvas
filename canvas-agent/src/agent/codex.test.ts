import assert from "node:assert/strict";
import test from "node:test";

import { classifyCodexErrorCode } from "./codex.js";

test("classifyCodexErrorCode marks explicit auth failures as AUTH_REQUIRED", () => {
    // 上游未授权时 Codex 回合原文就是这串 JSON（面板日志实测）
    assert.equal(classifyCodexErrorCode('{"detail":"Unauthorized"}'), "AUTH_REQUIRED");
    assert.equal(classifyCodexErrorCode("Request failed with status 401"), "AUTH_REQUIRED");
    assert.equal(classifyCodexErrorCode("You are not logged in. Please log in to continue."), "AUTH_REQUIRED");
    assert.equal(classifyCodexErrorCode("Login required"), "AUTH_REQUIRED");
    assert.equal(classifyCodexErrorCode("Your token has expired"), "AUTH_REQUIRED");
    assert.equal(classifyCodexErrorCode("session expired, please sign in again"), "AUTH_REQUIRED");
    assert.equal(classifyCodexErrorCode("未登录，请先登录"), "AUTH_REQUIRED");
    assert.equal(classifyCodexErrorCode("登录已过期，请重新登录"), "AUTH_REQUIRED");
    assert.equal(classifyCodexErrorCode("token 过期"), "AUTH_REQUIRED");
});

test("classifyCodexErrorCode stays codeless for non-auth failures (conservative)", () => {
    // 普通上游 4xx/5xx 不一律标 AUTH
    assert.equal(classifyCodexErrorCode("HTTP 403 Forbidden"), undefined);
    assert.equal(classifyCodexErrorCode("HTTP 500 Internal Server Error"), undefined);
    assert.equal(classifyCodexErrorCode("rate limit exceeded"), undefined);
    assert.equal(classifyCodexErrorCode("Codex app-server exited: 1"), undefined);
    // 401 必须是独立数字，编号里含 401 不算
    assert.equal(classifyCodexErrorCode("error 4010 while reading rollout"), undefined);
    assert.equal(classifyCodexErrorCode(""), undefined);
});
