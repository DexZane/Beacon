import assert from "node:assert/strict";
import test from "node:test";
import {
  formatBytes,
  formatExpiry,
  formatPrice,
  formatUptime,
  isAgentOutdated,
  matchesSelector,
  posixShellQuote,
  trafficTypeLabel,
} from "./format.ts";

test("formatBytes formats bytes and bps accurately", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1024), "1.0 KB");
  assert.equal(formatBytes(1024 * 1024 * 512), "512 MB");
  assert.equal(formatBytes(1024, true), "1.0 KB/s");
});

test("formatUptime formats seconds into compact Chinese text", () => {
  assert.equal(formatUptime(45), "0分");
  assert.equal(formatUptime(125), "2分");
  assert.equal(formatUptime(3700), "1时1分");
  assert.equal(formatUptime(90000), "1天1时");
});

test("trafficTypeLabel maps all 5 traffic accounting modes", () => {
  assert.equal(trafficTypeLabel("sum"), "双向");
  assert.equal(trafficTypeLabel("up"), "上行");
  assert.equal(trafficTypeLabel("down"), "下行");
  assert.equal(trafficTypeLabel("max"), "取大");
  assert.equal(trafficTypeLabel("min"), "取小");
});

test("formatPrice formats currency and billing cycle", () => {
  assert.equal(formatPrice(0, "CNY", 30), "");
  assert.equal(formatPrice(12.5, "USD", 30), "$12.5/月");
  assert.equal(formatPrice(99, "CNY", 365), "¥99/年");
  assert.equal(formatPrice(199, "CNY", 0), "¥199 一次性");
});

test("formatExpiry detects expired and urgent dates", () => {
  assert.equal(formatExpiry(0).label, "未设置");
  assert.equal(formatExpiry(0).urgent, false);

  const past = Math.floor(Date.now() / 1000) - 86400;
  assert.match(formatExpiry(past).label, /^已过期/);
  assert.equal(formatExpiry(past).expired, true);
  assert.equal(formatExpiry(past).urgent, true);

  const soon = Math.floor(Date.now() / 1000) + 3 * 86400;
  assert.match(formatExpiry(soon).label, /^剩 \d+ 天$/);
  assert.equal(formatExpiry(soon).urgent, true);
});

test("matchesSelector matches group and tag selectors", () => {
  const node = { group: "香港", tags: ["CN2 GIA", "落地"] };
  assert.equal(matchesSelector(node, { groups: [], tags: [] }), true);
  assert.equal(matchesSelector(node, { groups: ["香港"], tags: [] }), true);
  assert.equal(matchesSelector(node, { groups: ["日本"], tags: [] }), false);
  assert.equal(matchesSelector(node, { groups: ["香港"], tags: ["CN2 GIA"] }), true);
  assert.equal(matchesSelector(node, { groups: ["香港"], tags: ["存储"] }), false);
});

test("isAgentOutdated compares semver strings accurately", () => {
  assert.equal(isAgentOutdated("v2.3.0", "v2.4.0"), true);
  assert.equal(isAgentOutdated("2.4.0", "v2.4.0"), false);
  assert.equal(isAgentOutdated("v2.5.0", "v2.4.0"), false);
});

test("posixShellQuote safely single-quotes shell metacharacters and single quotes", () => {
  assert.equal(posixShellQuote("http://[::1]:8080"), "'http://[::1]:8080'");
  assert.equal(posixShellQuote("prod;echo pwn"), "'prod;echo pwn'");
  assert.equal(posixShellQuote("a$(id)`uname`"), "'a$(id)`uname`'");
  assert.equal(posixShellQuote("it's"), "'it'\\''s'");
});
