import assert from "node:assert/strict";
import test from "node:test";

import {
  REJECT_REASON_MAX_LENGTH,
  REJECT_REASON_REQUIRED_MESSAGE,
  clampRejectReason,
  isRejectReasonFilled,
} from "./approval-reason";

test("空字符串视为未填写", () => {
  assert.equal(isRejectReasonFilled(""), false);
});

test("纯空格、换行与制表符视为未填写", () => {
  assert.equal(isRejectReasonFilled("   "), false);
  assert.equal(isRejectReasonFilled("\n\t \r\n"), false);
  assert.equal(isRejectReasonFilled("\u3000\u3000"), false);
});

test("含有效字符视为已填写", () => {
  assert.equal(isRejectReasonFilled("重复建档"), true);
  assert.equal(isRejectReasonFilled("  重复建档  "), true);
});

test("提示文案保持统一", () => {
  assert.equal(REJECT_REASON_REQUIRED_MESSAGE, "驳回原因必填：填写后才能确认驳回。");
});

test("长度上限固定为 200 字", () => {
  assert.equal(REJECT_REASON_MAX_LENGTH, 200);
});

test("clampRejectReason 去空格并截断到上限", () => {
  assert.equal(clampRejectReason("  重复建档  "), "重复建档");
  assert.equal(clampRejectReason("a".repeat(260)).length, REJECT_REASON_MAX_LENGTH);
  assert.equal(clampRejectReason("   "), "");
});
