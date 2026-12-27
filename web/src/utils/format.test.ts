import assert from "node:assert/strict";
import test from "node:test";
import {
  billingCycleLabel,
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

test("formatUptime formats seconds into compact Chinese and English text", () => {
  assert.equal(formatUptime(45), "0分");
  assert.equal(formatUptime(125), "2分");
  assert.equal(formatUptime(3700), "1时1分");
  assert.equal(formatUptime(90000), "1天1时");

  assert.equal(formatUptime(45, "en-US"), "0m");
  assert.equal(formatUptime(125, "en-US"), "2m");
  assert.equal(formatUptime(3700, "en-US"), "1h 1m");
  assert.equal(formatUptime(90000, "en-US"), "1d 1h");
});

test("trafficTypeLabel maps all 5 traffic accounting modes in zh-CN and en-US", () => {
  assert.equal(trafficTypeLabel("sum"), "双向");
  assert.equal(trafficTypeLabel("up"), "上行");
  assert.equal(trafficTypeLabel("down"), "下行");
  assert.equal(trafficTypeLabel("max"), "取大");
  assert.equal(trafficTypeLabel("min"), "取小");

  assert.equal(trafficTypeLabel("sum", "en-US"), "Total");
  assert.equal(trafficTypeLabel("up", "en-US"), "Upload");
  assert.equal(trafficTypeLabel("down", "en-US"), "Download");
  assert.equal(trafficTypeLabel("max", "en-US"), "Max");
  assert.equal(trafficTypeLabel("min", "en-US"), "Min");
});

test("billingCycleLabel and formatPrice format currency and billing cycle in zh-CN and en-US", () => {
  assert.equal(billingCycleLabel(30), "月");
  assert.equal(billingCycleLabel(365), "年");
  assert.equal(billingCycleLabel(0), "一次性");
  assert.equal(billingCycleLabel(14), "14天");

  assert.equal(billingCycleLabel(30, "en-US"), "mo");
  assert.equal(billingCycleLabel(90, "en-US"), "qtr");
  assert.equal(billingCycleLabel(180, "en-US"), "6mo");
  assert.equal(billingCycleLabel(365, "en-US"), "yr");
  assert.equal(billingCycleLabel(0, "en-US"), "One-time");
  assert.equal(billingCycleLabel(14, "en-US"), "14d");

  assert.equal(formatPrice(0, "CNY", 30), "");
  assert.equal(formatPrice(12.5, "USD", 30), "$12.5/月");
  assert.equal(formatPrice(99, "CNY", 365), "¥99/年");
  assert.equal(formatPrice(199, "CNY", 0), "¥199 一次性");

  assert.equal(formatPrice(12.5, "USD", 30, "en-US"), "$12.5/mo");
  assert.equal(formatPrice(99, "CNY", 365, "en-US"), "¥99/yr");
  assert.equal(formatPrice(199, "CNY", 0, "en-US"), "¥199 One-time");
});

test("formatExpiry detects expired and urgent dates in zh-CN and en-US", () => {
  assert.equal(formatExpiry(0).label, "未设置");
  assert.equal(formatExpiry(0).urgent, false);
  assert.equal(formatExpiry(0, "en-US").label, "Not set");

  const past = Math.floor(Date.now() / 1000) - 86400;
  assert.match(formatExpiry(past).label, /^已过期/);
  assert.equal(formatExpiry(past).expired, true);
  assert.equal(formatExpiry(past).urgent, true);
  assert.match(formatExpiry(past, "en-US").label, /^Expired \d+d ago$/);

  const soon = Math.floor(Date.now() / 1000) + 3 * 86400;
  assert.match(formatExpiry(soon).label, /^剩 \d+ 天$/);
  assert.equal(formatExpiry(soon).urgent, true);
  assert.match(formatExpiry(soon, "en-US").label, /^\d+d left$/);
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
