import assert from "node:assert/strict";
import test from "node:test";
import {
  ROUTE_SUPPORTED_LOCALES,
  resolveDocumentLang,
  resolveDocumentTitle,
  resolveRouteLangKey,
  resolveRouteTitleKey,
  type DocumentTitleDomain,
} from "./documentTitle.ts";

const ZH_TITLES: Record<string, string> = {
  "title.public": "服务状态",
  "title.login": "管理员登录",
  "title.setup": "首次初始化",
  "title.domain.overview": "全局大盘",
  "title.domain.fleet": "基础设施",
  "title.domain.probes": "网络探测",
  "title.domain.alerting": "告警中心",
  "title.domain.enroll": "接入节点",
  "title.domain.security": "凭证与安全",
  "title.domain.audit": "操作审计",
  "title.domain.system": "系统设置",
};

const EN_TITLES: Record<string, string> = {
  "title.public": "Service Status",
  "title.login": "Admin Sign In",
  "title.setup": "Setup Wizard",
  "title.domain.overview": "Overview",
  "title.domain.fleet": "Fleet",
  "title.domain.probes": "Probes",
  "title.domain.alerting": "Alerting",
  "title.domain.enroll": "Enroll Node",
  "title.domain.security": "Security",
  "title.domain.audit": "Audit Logs",
  "title.domain.system": "Settings",
};

const makeT = (dict: Record<string, string>) => (key: string, fallback?: string) =>
  dict[key] ?? fallback ?? key;

test("resolveRouteTitleKey prioritizes setup, public, login, then admin domain", () => {
  assert.equal(
    resolveRouteTitleKey({
      surface: "public",
      domain: "overview",
      initialized: false,
      authenticated: false,
    }),
    "title.setup",
  );
  assert.equal(
    resolveRouteTitleKey({
      surface: "public",
      domain: "fleet",
      initialized: true,
      authenticated: true,
    }),
    "title.public",
  );
  assert.equal(
    resolveRouteTitleKey({
      surface: "console",
      domain: "fleet",
      initialized: true,
      authenticated: false,
    }),
    "title.login",
  );

  const domains: DocumentTitleDomain[] = [
    "overview",
    "fleet",
    "probes",
    "alerting",
    "enroll",
    "security",
    "audit",
    "system",
  ];
  for (const domain of domains) {
    assert.equal(
      resolveRouteTitleKey({
        surface: "console",
        domain,
        initialized: true,
        authenticated: true,
      }),
      `title.domain.${domain}`,
    );
  }
});

test("resolveDocumentTitle formats localized route title with site name and fallback", () => {
  assert.equal(
    resolveDocumentTitle({
      surface: "public",
      domain: "overview",
      initialized: true,
      authenticated: false,
      siteName: "Beacon 观测台",
      t: makeT(ZH_TITLES),
    }),
    "服务状态 · Beacon 观测台",
  );
  assert.equal(
    resolveDocumentTitle({
      surface: "console",
      domain: "alerting",
      initialized: true,
      authenticated: true,
      siteName: "Beacon",
      t: makeT(EN_TITLES),
    }),
    "Alerting · Beacon",
  );
  assert.equal(
    resolveDocumentTitle({
      surface: "console",
      domain: "overview",
      initialized: true,
      authenticated: false,
      siteName: "   ",
      t: makeT(EN_TITLES),
    }),
    "Admin Sign In · Beacon",
  );
});

test("resolveRouteLangKey maps route states to language capability keys", () => {
  assert.equal(
    resolveRouteLangKey({ surface: "public", domain: "overview", initialized: false, authenticated: false }),
    "setup",
  );
  assert.equal(
    resolveRouteLangKey({ surface: "public", domain: "fleet", initialized: true, authenticated: false }),
    "public",
  );
  assert.equal(
    resolveRouteLangKey({ surface: "console", domain: "overview", initialized: true, authenticated: false }),
    "login",
  );
  assert.equal(
    resolveRouteLangKey({ surface: "console", domain: "overview", initialized: true, authenticated: true }),
    "overview",
  );
  assert.equal(
    resolveRouteLangKey({ surface: "console", domain: "fleet", initialized: true, authenticated: true }),
    "fleet",
  );
});

test("resolveDocumentLang honors en-US only on translated routes and scopes zh-CN elsewhere", () => {
  assert.deepEqual(ROUTE_SUPPORTED_LOCALES.public, ["zh-CN", "en-US"]);
  assert.deepEqual(ROUTE_SUPPORTED_LOCALES.overview, ["zh-CN", "en-US"]);

  // Translated routes honor en-US
  assert.equal(resolveDocumentLang("en-US", "public"), "en-US");
  assert.equal(resolveDocumentLang("en-US", "overview"), "en-US");
  assert.equal(resolveDocumentLang("zh-CN", "public"), "zh-CN");
  assert.equal(resolveDocumentLang("zh-CN", "overview"), "zh-CN");

  // Untranslated secondary admin routes, login, and setup stay zh-CN even when en-US is preferred
  const zhOnlyDomains: DocumentTitleDomain[] = [
    "fleet",
    "probes",
    "alerting",
    "enroll",
    "security",
    "audit",
    "system",
  ];
  for (const domain of zhOnlyDomains) {
    assert.deepEqual(ROUTE_SUPPORTED_LOCALES[domain], ["zh-CN"]);
    assert.equal(resolveDocumentLang("en-US", domain), "zh-CN");
  }
  assert.equal(resolveDocumentLang("en-US", "login"), "zh-CN");
  assert.equal(resolveDocumentLang("en-US", "setup"), "zh-CN");
});
