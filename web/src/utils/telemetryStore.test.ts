import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  Profiler,
  act,
  createElement,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import {
  createTelemetryStore,
  useDiscoveredExtKeys,
  useMutedNodeCount,
  useNodeById,
  useNodeCount,
  useNodeExists,
  useNodeGroupsAndTags,
  useNodeMetaById,
  useNodeNavList,
  useNodes,
  useNodesMeta,
  useTelemetryMetaVersion,
  type SnapshotNode,
  type TelemetryStore,
} from "../stores/telemetryStore.ts";
import {
  computeStaticBillingKey,
  computeStaticBillingSummary,
  computeTrafficQuotaKey,
  computeTrafficWarnings,
} from "./forecast.ts";
import { computeNodeIdsKey } from "./historicalSummary.ts";
import type {
  AlertEvent,
  AlertRule,
  AuditLogItem,
  NodeItem,
  ProbeTask,
} from "../types/contract.ts";
import { matchesSelector } from "./format.ts";
import { filterNodesByQuery } from "./selectors.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(webSrcDir, relPath), "utf8");
}

function makeNode(id: string, overrides: Partial<NodeItem> = {}): NodeItem {
  return {
    id,
    name: `node-${id}`,
    group: "prod",
    tags: ["edge", "linux"],
    region: "JP",
    os: "linux",
    arch: "amd64",
    cpu_cores: 4,
    mem_total: 8 * 1024 ** 3,
    disk_total: 80 * 1024 ** 3,
    status: "online",
    last_seen_at: 1_700_000_000,
    traffic_limit: 1000 * 1024 ** 3,
    traffic_limit_type: "sum",
    traffic_reset_day: 1,
    quota_used: 100 * 1024 ** 3,
    quota_pct: 10,
    period_in: 50 * 1024 ** 3,
    period_out: 50 * 1024 ** 3,
    config_version: 1,
    synced_version: 1,
    muted_until: 0,
    live: {
      cpu: 15,
      ram_used: 2 * 1024 ** 3,
      disk_used: 20 * 1024 ** 3,
      net_in_bps: 100_000,
      net_out_bps: 50_000,
      uptime: 3600,
      load1: 0.4,
      tcp_conns: 42,
      udp_conns: 5,
      ext: { temp_c: 45, queue_depth: 2 },
    },
    ...overrides,
  };
}

function makeSnapshot(node: NodeItem, tick: number): SnapshotNode {
  return {
    id: node.id,
    status: node.status,
    quota_used: node.quota_used + tick * 1024,
    quota_pct: node.quota_pct,
    period_in: (node.period_in ?? 0) + tick * 512,
    period_out: (node.period_out ?? 0) + tick * 512,
    synced_version: node.synced_version,
    last_seen_at: node.last_seen_at + tick * 2,
    live: {
      ...node.live,
      cpu: 20 + tick * 3,
      ram_used: (2 + tick * 0.1) * 1024 ** 3,
      net_in_bps: 200_000 + tick * 10_000,
      net_out_bps: 100_000 + tick * 5_000,
      tcp_conns: 50 + tick,
    },
  };
}

/**
 * Minimal DOM host for running real React 19 createRoot + Profiler + useSyncExternalStore
 * inside node:test without adding external test dependencies.
 */
interface MiniNode {
  nodeType: number;
  tagName?: string;
  nodeValue?: string;
  parentNode: MiniNode | null;
  childNodes: MiniNode[];
  ownerDocument: MiniDocument;
  style: Record<string, string>;
  attributes: Map<string, string>;
  listeners: Map<string, Set<(...args: unknown[]) => void>>;
  appendChild: (child: MiniNode) => MiniNode;
  removeChild: (child: MiniNode) => MiniNode;
  insertBefore: (child: MiniNode, before: MiniNode | null) => MiniNode;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
  removeEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
  textContent: string;
}

interface MiniDocument {
  nodeType: number;
  defaultView: unknown;
  body: MiniNode;
  activeElement: MiniNode | null;
  createElement: (tag: string) => MiniNode;
  createElementNS: (_ns: string, tag: string) => MiniNode;
  createTextNode: (text: string) => MiniNode;
  createComment: (text: string) => MiniNode;
  addEventListener: () => void;
  removeEventListener: () => void;
}

function createMiniDom() {
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const addListenerCounts = new Map<string, number>();
  const removeListenerCounts = new Map<string, number>();

  const makeEl = (doc: MiniDocument, nodeType: number, tag?: string, value?: string): MiniNode => {
    const node: MiniNode = {
      nodeType,
      tagName: tag?.toUpperCase(),
      nodeValue: value,
      parentNode: null,
      childNodes: [],
      ownerDocument: doc,
      style: {},
      attributes: new Map(),
      listeners: new Map(),
      appendChild(child: MiniNode) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        node.childNodes.push(child);
        return child;
      },
      removeChild(child: MiniNode) {
        const idx = node.childNodes.indexOf(child);
        if (idx >= 0) {
          node.childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      insertBefore(child: MiniNode, before: MiniNode | null) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        if (!before) {
          node.childNodes.push(child);
        } else {
          const idx = node.childNodes.indexOf(before);
          if (idx >= 0) node.childNodes.splice(idx, 0, child);
          else node.childNodes.push(child);
        }
        return child;
      },
      setAttribute(k: string, v: string) {
        node.attributes.set(k, String(v));
      },
      removeAttribute(k: string) {
        node.attributes.delete(k);
      },
      getAttribute(k: string) {
        return node.attributes.get(k) ?? null;
      },
      addEventListener(type: string, fn: (...args: unknown[]) => void) {
        let set = node.listeners.get(type);
        if (!set) {
          set = new Set();
          node.listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (...args: unknown[]) => void) {
        node.listeners.get(type)?.delete(fn);
      },
      get textContent(): string {
        if (node.nodeType === 3) return node.nodeValue ?? "";
        return node.childNodes.map((c) => c.textContent).join("");
      },
      set textContent(v: string) {
        if (node.nodeType === 3) {
          node.nodeValue = String(v);
        } else {
          node.childNodes = [];
          if (v) {
            node.appendChild(doc.createTextNode(String(v)));
          }
        }
      },
    };
    return node;
  };

  const win: Record<string, unknown> = {
    addEventListener(type: string, fn: (...args: unknown[]) => void) {
      addListenerCounts.set(type, (addListenerCounts.get(type) ?? 0) + 1);
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      removeListenerCounts.set(type, (removeListenerCounts.get(type) ?? 0) + 1);
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event: { type: string }) {
      const set = windowListeners.get(event.type);
      if (!set) return;
      for (const fn of set) fn(event);
    },
  };

  const doc: MiniDocument = {
    nodeType: 9,
    defaultView: win,
    body: null as unknown as MiniNode,
    activeElement: null,
    createElement: (tag: string) => makeEl(doc, 1, tag),
    createElementNS: (_ns: string, tag: string) => makeEl(doc, 1, tag),
    createTextNode: (text: string) => makeEl(doc, 3, undefined, text),
    createComment: (text: string) => makeEl(doc, 8, undefined, text),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  doc.body = makeEl(doc, 1, "body");
  win.document = doc;

  return {
    window: win,
    document: doc,
    container: makeEl(doc, 1, "div"),
    addListenerCounts,
    removeListenerCounts,
  };
}

async function withMiniDom(fn: (dom: ReturnType<typeof createMiniDom>) => Promise<void> | void) {
  const dom = createMiniDom();
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  const prevIframe = (globalThis as Record<string, unknown>).HTMLIFrameElement;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;

  class StubHTMLElement {}
  class StubHTMLIFrameElement extends StubHTMLElement {}
  dom.window.HTMLElement = StubHTMLElement;
  dom.window.HTMLIFrameElement = StubHTMLIFrameElement;

  (globalThis as Record<string, unknown>).window = dom.window;
  (globalThis as Record<string, unknown>).document = dom.document;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = StubHTMLIFrameElement;
  (globalThis as Record<string, unknown>).HTMLElement = StubHTMLElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  try {
    await fn(dom);
  } finally {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDocument;
    if (prevIframe === undefined) delete (globalThis as Record<string, unknown>).HTMLIFrameElement;
    else (globalThis as Record<string, unknown>).HTMLIFrameElement = prevIframe;
    if (prevHtmlEl === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
    else (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
    if (prevActEnv === undefined) {
      delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    } else {
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    }
  }
}

test("telemetryStore preserves referential stability for structural selectors across 10 live snapshot ticks", () => {
  const store = createTelemetryStore();
  const n1 = makeNode("n1", { group: "prod", tags: ["edge", "asia"] });
  const n2 = makeNode("n2", { group: "staging", tags: ["eu"] });
  store.setNodes([n1, n2]);

  const initialGroupsAndTags = store.getGroupsAndTags();
  const initialExtKeys = store.getDiscoveredExtKeys();
  const initialNavList = store.getNodeNavList();
  const initialCount = store.getNodeCount();
  const initialMuted = store.getMutedNodeCount();

  let metaNotifications = 0;
  let liveNotifications = 0;
  let n1Notifications = 0;
  let n2Notifications = 0;

  store.subscribeMeta(() => metaNotifications++);
  store.subscribeLive(() => liveNotifications++);
  store.subscribeNode("n1", () => n1Notifications++);
  store.subscribeNode("n2", () => n2Notifications++);

  for (let tick = 1; tick <= 10; tick++) {
    // Only n1 changes telemetry; n2 stays unchanged
    const res = store.applySnapshot([makeSnapshot(n1, tick)], 1_700_000_000 + tick * 2);
    assert.equal(res.hasUnknownNode, false);
    assert.equal(res.changed, true);
  }

  assert.equal(liveNotifications, 10, "live subscribers should receive all 10 telemetry ticks");
  assert.equal(n1Notifications, 10, "n1 subscriber should receive all 10 ticks for n1");
  assert.equal(n2Notifications, 0, "n2 subscriber should receive 0 ticks when only n1 changes");
  assert.equal(metaNotifications, 0, "meta subscribers must receive 0 ticks when metadata is unchanged");

  assert.equal(store.getNodeCount(), initialCount);
  assert.equal(store.getMutedNodeCount(), initialMuted);
  assert.equal(store.getGroupsAndTags(), initialGroupsAndTags);
  assert.equal(store.getDiscoveredExtKeys(), initialExtKeys);
  assert.equal(store.getNodeNavList(), initialNavList);
});

test("telemetryStore notifies meta subscribers when structural metadata, mute status, or live.ext keys change and flags unknown nodes", () => {
  const store = createTelemetryStore();
  const n1 = makeNode("n1", { group: "prod", tags: ["edge"], muted_until: 0 });
  store.setNodes([n1]);

  let metaNotifications = 0;
  store.subscribeMeta(() => metaNotifications++);

  // 1. Unknown node in snapshot triggers hasUnknownNode
  const unknownRes = store.applySnapshot([
    makeSnapshot(makeNode("n-new"), 1),
  ]);
  assert.equal(unknownRes.hasUnknownNode, true);
  assert.equal(metaNotifications, 0);

  // 2. Adding a new live.ext key invalidates discoveredExtKeys
  const extBefore = store.getDiscoveredExtKeys();
  const snapWithNewExt = makeSnapshot(n1, 2);
  snapWithNewExt.live = {
    ...snapWithNewExt.live,
    ext: { ...snapWithNewExt.live.ext, disk_iops: 512 },
  };
  store.applySnapshot([snapWithNewExt]);
  assert.equal(metaNotifications, 1);
  assert.notEqual(store.getDiscoveredExtKeys(), extBefore);
  assert.deepEqual(store.getDiscoveredExtKeys(), ["disk_iops", "queue_depth", "temp_c"]);

  // 3. Muting a node invalidates mutedNodeCount
  store.setNodes((prev) =>
    prev.map((n) => (n.id === "n1" ? { ...n, muted_until: Math.floor(Date.now() / 1000) + 7200 } : n)),
  );
  assert.equal(store.getMutedNodeCount(), 1);
  assert.equal(metaNotifications, 2);

  // 4. Changing group/tags invalidates groupsAndTags
  const gtBefore = store.getGroupsAndTags();
  store.setNodes((prev) =>
    prev.map((n) => (n.id === "n1" ? { ...n, group: "canary", tags: ["canary-tag"] } : n)),
  );
  assert.notEqual(store.getGroupsAndTags(), gtBefore);
  assert.deepEqual(store.getGroupsAndTags(), {
    groups: ["canary"],
    allTags: ["canary-tag"],
  });
  assert.equal(metaNotifications, 3);
});

test("React Profiler: 10 consecutive 2-second snapshot frames cause 0 re-renders in App, ConsoleLayout, AuditView, SecurityView, EnrollView, SystemView, and AlertEventsTable", async () => {
  await withMiniDom(async (dom) => {
    const store = createTelemetryStore();
    const n1 = makeNode("n1");
    const n2 = makeNode("n2", { group: "staging", tags: ["eu"] });
    store.setNodes([n1, n2]);

    const commits: Record<string, number> = {
      App: 0,
      ConsoleLayout: 0,
      AuditView: 0,
      SecurityView: 0,
      EnrollView: 0,
      SystemView: 0,
      AlertEventsTable: 0,
    };

    const onRender = (id: string) => {
      commits[id] = (commits[id] ?? 0) + 1;
    };

    const MockConsoleLayout = ({ nodeCount, children }: { nodeCount: number; children: ReactNode }) =>
      createElement(
        Profiler,
        { id: "ConsoleLayout", onRender },
        createElement("div", { "data-count": String(nodeCount) }, children),
      );

    const MockAuditView = () =>
      createElement(Profiler, { id: "AuditView", onRender }, createElement("div", null, "audit"));

    const MockSecurityView = () =>
      createElement(Profiler, { id: "SecurityView", onRender }, createElement("div", null, "security"));

    const MockEnrollView = ({ groups, allTags }: { groups: string[]; allTags: string[] }) =>
      createElement(
        Profiler,
        { id: "EnrollView", onRender },
        createElement("div", null, `${groups.length}:${allTags.length}`),
      );

    const MockSystemView = ({ storeRef }: { storeRef: TelemetryStore }) => {
      const count = useNodeCount(storeRef);
      return createElement(
        Profiler,
        { id: "SystemView", onRender },
        createElement("div", null, `system:${count}`),
      );
    };

    const MockAlertEventsTable = memo(function MockAlertEventsTable({
      events,
    }: {
      events: AlertEvent[];
    }) {
      return createElement(
        Profiler,
        { id: "AlertEventsTable", onRender },
        createElement("div", null, `events:${events.length}`),
      );
    });

    const MockAlertingView = ({
      storeRef,
      events,
    }: {
      storeRef: TelemetryStore;
      events: AlertEvent[];
    }) => {
      const mutedCount = useMutedNodeCount(storeRef);
      const extKeys = useDiscoveredExtKeys(storeRef);
      return createElement(
        "div",
        null,
        createElement("span", null, `${mutedCount}:${extKeys.length}`),
        createElement(MockAlertEventsTable, { events }),
      );
    };

    const staticEvents: AlertEvent[] = [];

    const MockApp = ({ storeRef }: { storeRef: TelemetryStore }) => {
      const nodeCount = useNodeCount(storeRef);
      const { groups, allTags } = useNodeGroupsAndTags(storeRef);
      const hasSelected = useNodeExists(null, storeRef);
      return createElement(
        Profiler,
        { id: "App", onRender },
        createElement(
          MockConsoleLayout,
          { nodeCount },
          createElement(MockAuditView),
          createElement(MockSecurityView),
          createElement(MockEnrollView, { groups, allTags }),
          createElement(MockSystemView, { storeRef }),
          createElement(MockAlertingView, { storeRef, events: staticEvents }),
          hasSelected ? createElement("div", null, "drawer") : null,
        ),
      );
    };

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(MockApp, { storeRef: store }));
    });

    // Record initial mount commits (each component mounted exactly once)
    for (const key of Object.keys(commits)) {
      assert.equal(commits[key], 1, `${key} should mount once`);
    }

    // Dispatch 10 consecutive 2-second snapshot frames
    for (let tick = 1; tick <= 10; tick++) {
      await act(async () => {
        store.applySnapshot([makeSnapshot(n1, tick), makeSnapshot(n2, tick)], 1_700_000_000 + tick * 2);
      });
    }

    // Confirm 0 re-renders across all 7 non-telemetry surfaces
    for (const key of Object.keys(commits)) {
      assert.equal(
        commits[key],
        1,
        `${key} must perform 0 re-renders across 10 live telemetry snapshots (got ${commits[key] - 1})`,
      );
    }

    await act(async () => {
      root.unmount();
    });
  });
});

test("NodeDetailDrawer pattern: 10 consecutive snapshots attach window keydown once and compute matchedProbes, matchedRules, and timeline once while updating live CPU/RAM/network immediately", async () => {
  await withMiniDom(async (dom) => {
    const store = createTelemetryStore();
    const n1 = makeNode("n1", { name: "tokyo-01", group: "prod", tags: ["edge", "jp"] });
    const n2 = makeNode("n2", { name: "singapore-01", group: "prod", tags: ["edge", "sg"] });
    store.setNodes([n1, n2]);

    const probes: ProbeTask[] = [
      {
        id: "p1",
        name: "ICMP JP",
        kind: "icmp",
        target: "1.1.1.1",
        interval_sec: 60,
        timeout_ms: 3000,
        selector: { groups: ["prod"], tags: ["jp"] },
        enabled: true,
      },
    ];
    const rules: AlertRule[] = [
      {
        id: "r1",
        name: "High CPU",
        metric: "cpu",
        operator: "gte",
        threshold: 85,
        duration_sec: 30,
        selector: { groups: ["prod"], tags: [] },
        channel_ids: [],
        notify_recovery: true,
        enabled: true,
      },
    ];
    const events: AlertEvent[] = [
      {
        id: "e1",
        rule_id: "r1",
        rule_name: "High CPU",
        node_id: "n1",
        node_name: "tokyo-01",
        status: "firing",
        message: "CPU > 85%",
        started_at: 1_700_000_000,
      },
    ];
    const audits: AuditLogItem[] = [
      {
        id: 1,
        actor: "admin",
        action: "node.patch",
        target_id: "n1",
        summary: "updated tokyo-01",
        ip: "127.0.0.1",
        created_at: 1_700_000_010,
      },
    ];

    let matchedProbesComputes = 0;
    let matchedRulesComputes = 0;
    let timelineComputes = 0;
    const EMPTY_TAGS: string[] = [];

    const DrawerHarness = ({ nodeId }: { nodeId: string }) => {
      const node = useNodeById(nodeId, store);
      const navList = useNodeNavList(store);
      const currentNodeId = node?.id ?? null;
      const currentNodeName = node?.name ?? "";
      const currentNodeGroup = node?.group ?? "";
      const currentNodeTagsKey = node ? node.tags.join("\x1d") : "";
      const currentNodeTags = useMemo(
        () => (currentNodeTagsKey ? currentNodeTagsKey.split("\x1d") : EMPTY_TAGS),
        [currentNodeTagsKey],
      );

      const navRef = useRef({ navList, currentNodeId });
      navRef.current = { navList, currentNodeId };

      useEffect(() => {
        if (!currentNodeId) return;
        const onKeyDown = () => {
          void navRef.current;
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
      }, [currentNodeId]);

      const matchedProbes = useMemo(() => {
        matchedProbesComputes++;
        return currentNodeId
          ? probes.filter((p) =>
              matchesSelector({ group: currentNodeGroup, tags: currentNodeTags }, p.selector),
            )
          : [];
      }, [currentNodeId, currentNodeGroup, currentNodeTags]);

      const matchedRules = useMemo(() => {
        matchedRulesComputes++;
        return currentNodeId
          ? rules.filter((r) =>
              matchesSelector({ group: currentNodeGroup, tags: currentNodeTags }, r.selector),
            )
          : [];
      }, [currentNodeId, currentNodeGroup, currentNodeTags]);

      const timeline = useMemo(() => {
        timelineComputes++;
        if (!currentNodeId) return [];
        return [
          ...events.filter((e) => e.node_id === currentNodeId),
          ...audits.filter(
            (a) => a.target_id === currentNodeId || a.summary.includes(currentNodeName),
          ),
        ];
      }, [currentNodeId, currentNodeName]);

      return createElement(
        "div",
        null,
        `cpu=${node?.live.cpu ?? 0}|ram=${node?.live.ram_used ?? 0}|net=${node?.live.net_in_bps ?? 0}|p=${matchedProbes.length}|r=${matchedRules.length}|t=${timeline.length}`,
      );
    };

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(DrawerHarness, { nodeId: "n1" }));
    });

    assert.equal(dom.addListenerCounts.get("keydown"), 1);
    assert.equal(dom.removeListenerCounts.get("keydown") ?? 0, 0);
    assert.equal(matchedProbesComputes, 1);
    assert.equal(matchedRulesComputes, 1);
    assert.equal(timelineComputes, 1);

    for (let tick = 1; tick <= 10; tick++) {
      await act(async () => {
        store.applySnapshot([makeSnapshot(n1, tick)], 1_700_000_000 + tick * 2);
      });
      const expectedCpu = 20 + tick * 3;
      const expectedRam = (2 + tick * 0.1) * 1024 ** 3;
      const expectedNet = 200_000 + tick * 10_000;
      assert.equal(
        dom.container.textContent,
        `cpu=${expectedCpu}|ram=${expectedRam}|net=${expectedNet}|p=1|r=1|t=2`,
      );
    }

    assert.equal(
      dom.addListenerCounts.get("keydown"),
      1,
      "window keydown listener must be attached exactly once across 10 snapshots",
    );
    assert.equal(
      dom.removeListenerCounts.get("keydown") ?? 0,
      0,
      "window keydown listener must not be torn down across 10 snapshots",
    );
    assert.equal(matchedProbesComputes, 1, "matchedProbes must compute once across 10 snapshots");
    assert.equal(matchedRulesComputes, 1, "matchedRules must compute once across 10 snapshots");
    assert.equal(timelineComputes, 1, "timeline must compute once across 10 snapshots");

    await act(async () => {
      root.unmount();
    });
  });
});

test("OverviewView and FleetView live subscribers reflect updated CPU, RAM, and network values immediately on snapshot arrival", async () => {
  await withMiniDom(async (dom) => {
    const store = createTelemetryStore();
    const n1 = makeNode("n1", { name: "tokyo-01" });
    store.setNodes([n1]);

    const LiveTelemetryViews = () => {
      const nodes = useNodes(store);
      const filtered = filterNodesByQuery(nodes, "tokyo");
      const first = filtered[0];
      return createElement(
        "div",
        null,
        createElement(
          "section",
          null,
          `overview:${first.live.cpu}:${first.live.ram_used}:${first.live.net_in_bps}:${first.live.net_out_bps}`,
        ),
        createElement(
          "section",
          null,
          `fleet:${first.live.cpu}:${first.live.ram_used}:${first.live.net_in_bps}:${first.live.net_out_bps}`,
        ),
      );
    };

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(LiveTelemetryViews));
    });

    const snap = makeSnapshot(n1, 5);
    await act(async () => {
      store.applySnapshot([snap]);
    });

    const expectedMetrics = `${snap.live.cpu}:${snap.live.ram_used}:${snap.live.net_in_bps}:${snap.live.net_out_bps}`;
    assert.ok(dom.container.textContent.includes(`overview:${expectedMetrics}`));
    assert.ok(dom.container.textContent.includes(`fleet:${expectedMetrics}`));

    await act(async () => {
      root.unmount();
    });
  });
});

test("regression: App.tsx must not subscribe directly to live nodes array, and views/drawer preserve telemetry decoupling invariants", () => {
  const appSrc = readSrc("App.tsx");
  const controlPlaneSrc = readSrc("hooks/useControlPlane.ts");
  const alertingSrc = readSrc("views/AlertingView.tsx");
  const alertTableSrc = readSrc("components/AlertEventsTable.tsx");
  const drawerSrc = readSrc("components/NodeDetailDrawer.tsx");
  const systemSrc = readSrc("views/SystemView.tsx");
  const backupSrc = readSrc("components/BackupExportCard.tsx");

  // App.tsx must NOT subscribe to live nodes or reference cp.nodes
  assert.doesNotMatch(
    appSrc,
    /\buseNodes\s*\(/,
    "App.tsx must not subscribe directly to useNodes()",
  );
  assert.doesNotMatch(
    appSrc,
    /\bcp\.nodes\b/,
    "App.tsx must not read live cp.nodes array",
  );
  assert.match(appSrc, /\buseNodeCount\s*\(/, "App.tsx must subscribe to useNodeCount()");
  assert.match(
    appSrc,
    /\buseNodeGroupsAndTags\s*\(/,
    "App.tsx must subscribe to useNodeGroupsAndTags()",
  );
  assert.match(
    appSrc,
    /selectedNodeId !== null/,
    "App.tsx must mount NodeDetailDrawer only when selectedNodeId is non-null",
  );
  assert.match(
    appSrc,
    /renderActiveDomainView\s*\(/,
    "App.tsx must render only the active view inside TransitionPanel",
  );

  // useControlPlane must route live nodes to telemetryStore, not root useState
  assert.doesNotMatch(
    controlPlaneSrc,
    /useState<NodeItem\[\]>/,
    "useControlPlane.ts must not keep live nodes in root React state",
  );
  assert.match(
    controlPlaneSrc,
    /applyTelemetrySnapshot\(/,
    "useControlPlane.ts must dispatch snapshot frames to telemetryStore",
  );
  assert.match(
    controlPlaneSrc,
    /pauseSnapshotRef\.current/,
    "useControlPlane.ts must preserve pauseSnapshot gating",
  );
  assert.match(
    controlPlaneSrc,
    /visibilityState === "hidden"/,
    "useControlPlane.ts must preserve hidden-tab snapshot buffering",
  );
  assert.match(
    controlPlaneSrc,
    /hasUnknownNode/,
    "useControlPlane.ts must preserve unknown-node refresh fetch",
  );

  // AlertingView must subscribe only to structural metadata selectors and AlertEventsTable must be memoized
  assert.match(alertingSrc, /\buseMutedNodeCount\s*\(/);
  assert.match(alertingSrc, /\buseDiscoveredExtKeys\s*\(/);
  assert.doesNotMatch(alertingSrc, /\buseNodes\s*\(/);
  assert.match(alertTableSrc, /\bmemo\s*\(\s*function\s+AlertEventsTable\b/);

  // NodeDetailDrawer must subscribe via useNodeById and key keydown/memos on stable metadata
  assert.match(drawerSrc, /\buseNodeById\s*\(/);
  assert.match(drawerSrc, /\buseNodeNavList\s*\(/);
  assert.match(drawerSrc, /window\.addEventListener\("keydown",\s*onKeyDown\)[\s\S]*?\},\s*\[currentNodeId\]\)/);
  assert.match(drawerSrc, /\[currentNodeId,\s*currentNodeGroup,\s*currentNodeTags,\s*probes\]/);
  assert.match(drawerSrc, /\[currentNodeId,\s*currentNodeGroup,\s*currentNodeTags,\s*rules\]/);
  assert.match(drawerSrc, /\[currentNodeId,\s*currentNodeName,\s*remoteTimeline,\s*events,\s*audits\]/);

  // SystemView and BackupExportCard must not subscribe to live nodes
  assert.doesNotMatch(systemSrc, /\buseNodes\s*\(/);
  assert.doesNotMatch(backupSrc, /\buseNodes\s*\(/);
  assert.match(backupSrc, /\buseNodeCount\s*\(/);
});

test("telemetryStore getNodeMetaList & useNodesMeta ignore live-metric-only snapshots and notify on every structural field change", async () => {
  const store = createTelemetryStore();
  const n1 = makeNode("n1", {
    name: "tokyo-01",
    group: "prod",
    tags: ["edge", "jp"],
    region: "JP",
    ipv4: "10.0.0.1",
    status: "online",
    synced_version: 1,
    config_version: 1,
  });
  store.setNodes([n1]);

  let metaNotifications = 0;
  store.subscribeMeta(() => metaNotifications++);
  const initialMeta = store.getNodeMetaList();
  assert.equal(initialMeta.length, 1);
  assert.equal(initialMeta[0].name, "tokyo-01");

  // 10 live-metric-only snapshots (cpu, ram, net, conns, last_seen_at, quota_used) -> 0 notifications
  for (let tick = 1; tick <= 10; tick++) {
    store.applySnapshot([makeSnapshot(n1, tick)], 1_700_000_000 + tick * 2);
  }
  assert.equal(metaNotifications, 0, "live-metric-only snapshots must not notify meta subscribers");
  assert.equal(store.getNodeMetaList(), initialMeta, "nodeMetaList must keep referential equality");

  // Structural changes: each must trigger a notification and produce a fresh list
  const expectStructuralUpdate = (label: string, mutate: () => void) => {
    const beforeCount = metaNotifications;
    const beforeRef = store.getNodeMetaList();
    mutate();
    assert.equal(
      metaNotifications,
      beforeCount + 1,
      `changing ${label} must notify meta subscribers`,
    );
    assert.notEqual(
      store.getNodeMetaList(),
      beforeRef,
      `changing ${label} must update nodeMetaList reference`,
    );
  };

  expectStructuralUpdate("name", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, name: "tokyo-02" } : n)));
  });
  expectStructuralUpdate("group", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, group: "staging" } : n)));
  });
  expectStructuralUpdate("tags", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, tags: ["edge", "ap"] } : n)));
  });
  expectStructuralUpdate("region", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, region: "SG" } : n)));
  });
  expectStructuralUpdate("ipv4", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, ipv4: "10.0.0.2" } : n)));
  });
  expectStructuralUpdate("geo_lat", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, geo_lat: 35.6762 } : n)));
  });
  expectStructuralUpdate("geo_lon", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, geo_lon: 139.6503 } : n)));
  });
  expectStructuralUpdate("provider", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, provider: "Vultr" } : n)));
  });
  expectStructuralUpdate("isp", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, isp: "NTT" } : n)));
  });
  assert.equal(store.getNodeMetaList()[0].geo_lat, 35.6762);
  assert.equal(store.getNodeMetaList()[0].geo_lon, 139.6503);
  assert.equal(store.getNodeMetaList()[0].provider, "Vultr");
  assert.equal(store.getNodeMetaList()[0].isp, "NTT");
  expectStructuralUpdate("status via snapshot", () => {
    const cur = store.getNodeById("n1")!;
    const snap = makeSnapshot(cur, 20);
    snap.status = "offline";
    store.applySnapshot([snap], 1_700_000_100);
  });
  expectStructuralUpdate("synced_version via snapshot", () => {
    const cur = store.getNodeById("n1")!;
    const snap = makeSnapshot(cur, 21);
    snap.synced_version = 2;
    store.applySnapshot([snap], 1_700_000_102);
  });
  expectStructuralUpdate("config_version", () => {
    store.setNodes((prev) => prev.map((n) => (n.id === "n1" ? { ...n, config_version: 3 } : n)));
  });
  expectStructuralUpdate("node add", () => {
    store.setNodes((prev) => [...prev, makeNode("n2", { name: "frankfurt-01" })]);
  });
  assert.equal(store.getNodeMetaList().length, 2);
  expectStructuralUpdate("node remove", () => {
    store.setNodes((prev) => prev.filter((n) => n.id !== "n2"));
  });
  assert.equal(store.getNodeMetaList().length, 1);

  // React Profiler verification: useNodesMeta consumer performs 0 re-renders across 10 live ticks
  await withMiniDom(async (dom) => {
    let commits = 0;
    const MetaConsumer = () => {
      const meta = useNodesMeta(store);
      return createElement(
        Profiler,
        {
          id: "MetaConsumer",
          onRender: () => {
            commits++;
          },
        },
        createElement("div", null, meta.map((m) => `${m.id}:${m.name}:${m.status}`).join(",")),
      );
    };

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(MetaConsumer));
    });
    assert.equal(commits, 1);

    const cur = store.getNodeById("n1")!;
    for (let tick = 30; tick < 40; tick++) {
      await act(async () => {
        store.applySnapshot([makeSnapshot(cur, tick)], 1_700_000_200 + tick * 2);
      });
    }
    assert.equal(commits, 1, "useNodesMeta consumer must not re-render on live-metric-only snapshots");

    await act(async () => {
      const latest = store.getNodeById("n1")!;
      const snap = makeSnapshot(latest, 41);
      snap.status = "online";
      store.applySnapshot([snap], 1_700_000_300);
    });
    assert.equal(commits, 2, "useNodesMeta consumer must re-render when node status changes");

    await act(async () => {
      root.unmount();
    });
  });
});

test("regression: ProbesView, SelectorEditor, NodeEditModal, NodeCompareModal, and CommandPalette use useNodesMeta instead of useNodes", () => {
  const files = [
    "views/ProbesView.tsx",
    "components/SelectorEditor.tsx",
    "components/NodeEditModal.tsx",
    "components/NodeCompareModal.tsx",
    "components/CommandPalette.tsx",
  ];
  for (const relPath of files) {
    const src = readSrc(relPath);
    assert.match(src, /\buseNodesMeta\s*\(/, `${relPath} must subscribe via useNodesMeta()`);
    assert.doesNotMatch(src, /\buseNodes\s*\(/, `${relPath} must not subscribe via useNodes()`);
  }
});

test("telemetryStore applySnapshot splits snapshot metadata recomputation, tracks ext key removals, and expires active mutes", () => {
  const store = createTelemetryStore();
  const baseUnix = Math.floor(Date.now() / 1000) + 1000;
  const n1 = makeNode("n1", {
    group: "prod",
    tags: ["edge"],
    muted_until: baseUnix + 10,
    live: {
      ...makeNode("n1").live,
      ext: {
        temp_c: { value: 42 },
        shared_k: { value: 1 },
      },
    },
  });
  const n2 = makeNode("n2", {
    group: "staging",
    tags: ["eu"],
    muted_until: 0,
    live: {
      ...makeNode("n2").live,
      ext: {
        temp_c: { value: 45 },
        shared_k: { value: 2 },
      },
    },
  });

  store.setNodes([n1, n2]);
  assert.equal(store.getMutedNodeCount(), 1);
  assert.deepEqual(store.getDiscoveredExtKeys(), ["shared_k", "temp_c"]);

  const initialGroupsAndTags = store.getGroupsAndTags();
  const initialNavList = store.getNodeNavList();
  const initialMetaList = store.getNodeMetaList();
  const initialExtKeys = store.getDiscoveredExtKeys();

  let metaNotifications = 0;
  store.subscribeMeta(() => metaNotifications++);

  // Steady-state ticks before mute expiry: 0 meta notifications and stable refs
  for (let tick = 1; tick <= 4; tick++) {
    const snap1 = makeSnapshot(store.getNodeById("n1")!, tick);
    snap1.live.ext = { temp_c: { value: 42 + tick }, shared_k: { value: 1 } };
    store.applySnapshot([snap1], baseUnix + tick * 2);
  }
  assert.equal(metaNotifications, 0);
  assert.equal(store.getGroupsAndTags(), initialGroupsAndTags);
  assert.equal(store.getNodeNavList(), initialNavList);
  assert.equal(store.getNodeMetaList(), initialMetaList);
  assert.equal(store.getDiscoveredExtKeys(), initialExtKeys);

  // Mute expiry: nowUnix passes muted_until -> mutedNodeCount drops to 0 and notifies once
  const snapExpire = makeSnapshot(store.getNodeById("n1")!, 10);
  snapExpire.live.ext = { temp_c: { value: 50 }, shared_k: { value: 1 } };
  store.applySnapshot([snapExpire], baseUnix + 12);
  assert.equal(store.getMutedNodeCount(), 0);
  assert.equal(metaNotifications, 1);

  // Removing shared_k from n1 only (n2 still has it) must NOT cause spurious meta notification
  const snapRemoveOne = makeSnapshot(store.getNodeById("n1")!, 11);
  snapRemoveOne.live.ext = { temp_c: { value: 51 } };
  store.applySnapshot([snapRemoveOne], baseUnix + 14);
  assert.equal(metaNotifications, 1);
  assert.equal(store.getDiscoveredExtKeys(), initialExtKeys);

  // Removing shared_k from n2 as well must update discoveredExtKeys and notify once
  const snapRemoveBoth = makeSnapshot(store.getNodeById("n2")!, 12);
  snapRemoveBoth.live.ext = { temp_c: { value: 46 } };
  store.applySnapshot([snapRemoveBoth], baseUnix + 16);
  assert.equal(metaNotifications, 2);
  assert.deepEqual(store.getDiscoveredExtKeys(), ["temp_c"]);

  // Adding a new ext key via snapshot updates discoveredExtKeys and notifies
  const snapAddExt = makeSnapshot(store.getNodeById("n1")!, 13);
  snapAddExt.live.ext = { temp_c: { value: 52 }, gpu_watt: { value: 120 } };
  store.applySnapshot([snapAddExt], baseUnix + 18);
  assert.equal(metaNotifications, 3);
  assert.deepEqual(store.getDiscoveredExtKeys(), ["gpu_watt", "temp_c"]);

  // Updating status via snapshot updates nodeMetaList and notifies
  const metaBeforeStatus = store.getNodeMetaList();
  const snapOffline = makeSnapshot(store.getNodeById("n1")!, 14);
  snapOffline.status = "offline";
  snapOffline.live.ext = { temp_c: { value: 52 }, gpu_watt: { value: 120 } };
  store.applySnapshot([snapOffline], baseUnix + 20);
  assert.equal(metaNotifications, 4);
  assert.notEqual(store.getNodeMetaList(), metaBeforeStatus);
  assert.equal(store.getNodeMetaList()[0].status, "offline");

  // Updating synced_version via snapshot updates nodeMetaList and notifies
  const metaBeforeSync = store.getNodeMetaList();
  const snapSync = makeSnapshot(store.getNodeById("n1")!, 15);
  snapSync.synced_version = 9;
  snapSync.live.ext = { temp_c: { value: 52 }, gpu_watt: { value: 120 } };
  store.applySnapshot([snapSync], baseUnix + 22);
  assert.equal(metaNotifications, 5);
  assert.notEqual(store.getNodeMetaList(), metaBeforeSync);
  assert.equal(store.getNodeMetaList()[0].synced_version, 9);

  // Structural invariant check: applySnapshot calls recomputeSnapshotMetadata, not recomputeMetadata
  const storeSrc = readSrc("stores/telemetryStore.ts");
  assert.match(storeSrc, /const recomputeSnapshotMetadata\s*=/);
  const applySnapshotStart = storeSrc.indexOf("const applySnapshot =");
  const resetStart = storeSrc.indexOf("const reset =");
  assert.ok(applySnapshotStart > 0 && resetStart > applySnapshotStart);
  const applySnapshotBody = storeSrc.slice(applySnapshotStart, resetStart);
  assert.match(applySnapshotBody, /recomputeSnapshotMetadata\(/);
  assert.doesNotMatch(applySnapshotBody, /recomputeMetadata\(/);
});

test("React Profiler: MinimalPublicView live isolation pattern renders shell/filter/mascot/events 0 times across 20 live ticks", async () => {
  await withMiniDom(async (dom) => {
    const store = createTelemetryStore();
    const n1 = makeNode("n1", { name: "tokyo-01", group: "prod", status: "online" });
    const n2 = makeNode("n2", { name: "frankfurt-01", group: "eu", status: "online" });
    store.setNodes([n1, n2]);

    const commits = {
      shell: 0,
      filterBar: 0,
      mascot: 0,
      events: 0,
      summaryBar: 0,
      nodeList: 0,
    };

    const FilterBar = memo(function FilterBar({
      groups,
      totalCount,
    }: {
      groups: readonly string[];
      totalCount: number;
    }) {
      return createElement(
        Profiler,
        { id: "PublicFilterBar", onRender: () => { commits.filterBar++; } },
        createElement("div", null, `${groups.join(",")}:${totalCount}`),
      );
    });

    const Mascot = memo(function Mascot({
      nodes,
    }: {
      nodes: readonly { id: string; name: string; status: string }[];
    }) {
      return createElement(
        Profiler,
        { id: "BecaMascot", onRender: () => { commits.mascot++; } },
        createElement("div", null, String(nodes.length)),
      );
    });

    const EventsSection = memo(function EventsSection() {
      return createElement(
        Profiler,
        { id: "RecentEvents", onRender: () => { commits.events++; } },
        createElement("div", null, "no-events"),
      );
    });

    const LiveSummaryBar = memo(function LiveSummaryBar() {
      const nodes = useNodes(store);
      const totalIn = nodes.reduce((acc, n) => acc + n.live.net_in_bps, 0);
      return createElement(
        Profiler,
        { id: "LiveSummaryBar", onRender: () => { commits.summaryBar++; } },
        createElement("div", { id: "live-bw" }, String(totalIn)),
      );
    });

    const LiveNodeList = memo(function LiveNodeList() {
      const nodes = useNodes(store);
      return createElement(
        Profiler,
        { id: "LiveNodeList", onRender: () => { commits.nodeList++; } },
        createElement("div", { id: "live-cpu" }, nodes.map((n) => n.live.cpu).join(",")),
      );
    });

    function PublicShell() {
      commits.shell++;
      const { groups } = useNodeGroupsAndTags(store);
      const nodesMeta = useNodesMeta(store);
      return createElement(
        "div",
        null,
        createElement(LiveSummaryBar),
        createElement(FilterBar, { groups, totalCount: nodesMeta.length }),
        createElement(LiveNodeList),
        createElement(EventsSection),
        createElement(Mascot, { nodes: nodesMeta }),
      );
    }

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(PublicShell));
    });

    assert.equal(commits.shell, 1);
    assert.equal(commits.filterBar, 1);
    assert.equal(commits.mascot, 1);
    assert.equal(commits.events, 1);
    assert.equal(commits.summaryBar, 1);
    assert.equal(commits.nodeList, 1);

    for (let tick = 1; tick <= 20; tick++) {
      await act(async () => {
        store.applySnapshot([makeSnapshot(n1, tick)], 1_700_000_000 + tick * 2);
      });
    }

    assert.equal(commits.shell, 1, "MinimalPublicView shell must not re-render on live metric ticks");
    assert.equal(commits.filterBar, 1, "PublicFilterBar must not re-render on live metric ticks");
    assert.equal(commits.mascot, 1, "BecaMascot must not re-render on live metric ticks");
    assert.equal(commits.events, 1, "RecentEvents must not re-render on live metric ticks");
    assert.equal(commits.summaryBar, 21, "LiveSummaryBar must update on every live tick");
    assert.equal(commits.nodeList, 21, "LiveNodeList must update on every live tick");

    await act(async () => {
      root.unmount();
    });
  });
});

test("React Profiler: OverviewView hover isolation and Billing dialog gating render 0 KPI/alert/closed-dialog updates on hover", async () => {
  await withMiniDom(async (dom) => {
    const commits = {
      kpi: 0,
      alerts: 0,
      dialogBody: 0,
      bento: 0,
    };

    const KpiCard = memo(function KpiCard({ online }: { online: number }) {
      return createElement(
        Profiler,
        { id: "KpiCard", onRender: () => { commits.kpi++; } },
        createElement("div", null, String(online)),
      );
    });

    const AlertsCard = memo(function AlertsCard({ count }: { count: number }) {
      return createElement(
        Profiler,
        { id: "AlertsCard", onRender: () => { commits.alerts++; } },
        createElement("div", null, String(count)),
      );
    });

    const BillingDialogBody = memo(function BillingDialogBody() {
      return createElement(
        Profiler,
        { id: "BillingDialogBody", onRender: () => { commits.dialogBody++; } },
        createElement("div", null, "billing-details"),
      );
    });

    let triggerHover: ((id: string | null) => void) | null = null;
    const TopologyBento = memo(function TopologyBento({
      recentAlertsSlot,
    }: {
      recentAlertsSlot: ReturnType<typeof createElement>;
    }) {
      const [hoveredId, setHoveredId] = useState<string | null>(null);
      triggerHover = setHoveredId;
      return createElement(
        Profiler,
        { id: "TopologyBento", onRender: () => { commits.bento++; } },
        createElement("div", null, hoveredId ?? "none", recentAlertsSlot),
      );
    });

    let triggerOpenDialog: ((open: boolean) => void) | null = null;
    function OverviewShell() {
      const [billingOpen, setBillingOpen] = useState(false);
      triggerOpenDialog = setBillingOpen;
      const alertsSlot = useMemo(() => createElement(AlertsCard, { count: 3 }), []);
      return createElement(
        "div",
        null,
        createElement(KpiCard, { online: 5 }),
        createElement(TopologyBento, { recentAlertsSlot: alertsSlot }),
        billingOpen ? createElement(BillingDialogBody) : null,
      );
    }

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(OverviewShell));
    });

    assert.equal(commits.kpi, 1);
    assert.equal(commits.alerts, 1);
    assert.equal(commits.dialogBody, 0, "Closed Billing dialog body must not render while closed");
    assert.equal(commits.bento, 1);

    // 10 hover transitions inside TopologyBento must not re-render KPI, alerts, or closed dialog
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        triggerHover?.(i % 2 === 0 ? `node-${i}` : null);
      });
    }
    assert.equal(commits.bento, 11);
    assert.equal(commits.kpi, 1, "Hover must not re-render KPI cards");
    assert.equal(commits.alerts, 1, "Hover must not re-render recent alerts slot");
    assert.equal(commits.dialogBody, 0, "Hover must not render closed Billing dialog");

    // Opening Billing dialog mounts its body once
    await act(async () => {
      triggerOpenDialog?.(true);
    });
    assert.equal(commits.dialogBody, 1);

    await act(async () => {
      root.unmount();
    });
  });
});

test("telemetryStore getNodeMetaById & useNodeMetaById isolate drawer shell from live ticks and invalidate on structural changes", async () => {
  const store = createTelemetryStore();
  const n1 = makeNode("n1", {
    name: "tokyo-01",
    region: "JP",
    status: "online",
    muted_until: 0,
    synced_version: 1,
    config_version: 2,
    agent_version: "1.2.3",
    os: "linux",
    arch: "amd64",
    cpu_cores: 4,
    bandwidth_mbps: 1000,
    group: "prod",
    isp: "NTT",
    asn: "AS2914",
    tags: ["edge", "jp"],
    ipv4: "10.0.0.1",
    mem_total: 8_000_000_000,
    disk_total: 100_000_000_000,
    provider: "Vultr",
    price: 20,
    currency: "USD",
    billing_cycle: 1,
    expired_at: 1_800_000_000,
    auto_renew: true,
    remark: "primary edge",
  });
  const n2 = makeNode("n2", { name: "sg-01", region: "SG", status: "online" });
  store.setNodes([n1, n2]);

  const initialMeta = store.getNodeMetaById("n1");
  assert.ok(initialMeta);
  assert.equal(initialMeta.name, "tokyo-01");
  assert.equal(initialMeta.provider, "Vultr");
  assert.equal(initialMeta.remark, "primary edge");
  assert.equal(store.getNodeMetaById("missing"), null);

  let metaNotifications = 0;
  store.subscribeMeta(() => metaNotifications++);

  // 30 live-only snapshots produce 0 meta notifications and preserve exact reference
  for (let tick = 1; tick <= 30; tick++) {
    store.applySnapshot(
      [
        {
          ...makeSnapshot(n1, tick),
          live: {
            ...n1.live,
            ts: 1_700_000_000 + tick * 2,
            cpu: 20 + tick,
            ram_used: 2_000_000_000 + tick * 10_000_000,
            disk_used: n1.live.disk_used,
          },
        },
      ],
      1_700_000_000 + tick * 2,
    );
  }
  assert.equal(metaNotifications, 0, "Live-only snapshots must not notify subscribeMeta");
  assert.strictEqual(
    store.getNodeMetaById("n1"),
    initialMeta,
    "getNodeMetaById must remain referentially stable across live-only snapshots",
  );

  // Structural change on n2 preserves n1's reference
  store.setNodes([n1, { ...n2, name: "sg-02" }]);
  assert.strictEqual(
    store.getNodeMetaById("n1"),
    initialMeta,
    "Structural change on another node must preserve n1 meta reference",
  );

  // Status change via applySnapshot immediately invalidates n1 meta
  store.applySnapshot([{ ...makeSnapshot(n1, 31), status: "offline" }], 1_700_000_100);
  const offlineMeta = store.getNodeMetaById("n1");
  assert.ok(offlineMeta);
  assert.notStrictEqual(offlineMeta, initialMeta);
  assert.equal(offlineMeta.status, "offline");

  // synced_version change via applySnapshot immediately invalidates n1 meta
  store.applySnapshot(
    [{ ...makeSnapshot(n1, 32), status: "offline", synced_version: 2 }],
    1_700_000_102,
  );
  const syncedMeta = store.getNodeMetaById("n1");
  assert.ok(syncedMeta);
  assert.notStrictEqual(syncedMeta, offlineMeta);
  assert.equal(syncedMeta.synced_version, 2);

  // muted_until and remark changes via setNodes immediately invalidate n1 meta
  const currentN1 = store.getNodeById("n1")!;
  store.setNodes([{ ...currentN1, muted_until: 1_900_000_000, remark: "maintenance" }, n2]);
  const mutedMeta = store.getNodeMetaById("n1");
  assert.ok(mutedMeta);
  assert.notStrictEqual(mutedMeta, syncedMeta);
  assert.equal(mutedMeta.muted_until, 1_900_000_000);
  assert.equal(mutedMeta.remark, "maintenance");

  // React render isolation test: drawer shell (useNodeMetaById) + static chart + closed dialog stay at 1/0 commits across 30 live ticks,
  // while only the Memory meter re-renders when only CPU & RAM change.
  await withMiniDom(async (dom) => {
    const commits = {
      shell: 0,
      areaChart: 0,
      confirmDialog: 0,
      realtimePanel: 0,
      ramMeter: 0,
      diskMeter: 0,
      trafficMeter: 0,
    };

    const MockAreaChart = memo(function MockAreaChart({ label }: { label: string }) {
      commits.areaChart++;
      return createElement("div", null, label);
    });
    const MockConfirmDialog = memo(function MockConfirmDialog() {
      commits.confirmDialog++;
      return createElement("div", null, "confirm");
    });
    const MockMeter = memo(function MockMeter({
      kind,
      items,
      limit,
    }: {
      kind: "ram" | "disk" | "traffic";
      items: readonly { tokens: number }[];
      limit: number;
    }) {
      if (kind === "ram") commits.ramMeter++;
      else if (kind === "disk") commits.diskMeter++;
      else commits.trafficMeter++;
      return createElement("div", null, `${kind}:${items[0]?.tokens ?? 0}/${limit}`);
    });

    const RealtimePanel = memo(function RealtimePanel({ nodeId }: { nodeId: string }) {
      const liveNode = useNodeById(nodeId, store);
      commits.realtimePanel++;
      const ramUsed = liveNode?.live.ram_used ?? 0;
      const diskUsed = liveNode?.live.disk_used ?? 0;
      const periodIn = liveNode?.period_in ?? 0;
      const ramItems = useMemo(() => [{ tokens: ramUsed }], [ramUsed]);
      const diskItems = useMemo(() => [{ tokens: diskUsed }], [diskUsed]);
      const trafficItems = useMemo(() => [{ tokens: periodIn }], [periodIn]);
      if (!liveNode) return null;
      return createElement(
        "div",
        null,
        createElement(MockMeter, { kind: "ram", items: ramItems, limit: liveNode.mem_total }),
        createElement(MockMeter, { kind: "disk", items: diskItems, limit: liveNode.disk_total }),
        createElement(MockMeter, { kind: "traffic", items: trafficItems, limit: 1000 }),
      );
    });

    function DrawerShell({ nodeId, tab }: { nodeId: string; tab: "realtime" | "history" }) {
      const meta = useNodeMetaById(nodeId, store);
      const [confirmDeleteOpen] = useState(false);
      commits.shell++;
      if (!meta) return null;
      return createElement(
        "div",
        null,
        createElement("header", null, `${meta.name}:${meta.status}`),
        tab === "realtime" ? createElement(RealtimePanel, { nodeId }) : null,
        createElement(MockAreaChart, { label: meta.name }),
        confirmDeleteOpen ? createElement(MockConfirmDialog) : null,
      );
    }

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(DrawerShell, { nodeId: "n1", tab: "realtime" }));
    });
    assert.equal(commits.shell, 1);
    assert.equal(commits.areaChart, 1);
    assert.equal(commits.confirmDialog, 0);
    assert.equal(commits.realtimePanel, 1);
    assert.equal(commits.ramMeter, 1);
    assert.equal(commits.diskMeter, 1);
    assert.equal(commits.trafficMeter, 1);

    const latestN1 = store.getNodeById("n1")!;
    for (let tick = 1; tick <= 30; tick++) {
      await act(async () => {
        store.applySnapshot(
          [
            {
              id: "n1",
              status: latestN1.status,
              quota_used: latestN1.quota_used,
              quota_pct: latestN1.quota_pct,
              period_in: latestN1.period_in,
              period_out: latestN1.period_out,
              synced_version: latestN1.synced_version,
              last_seen_at: 1_700_000_200 + tick * 2,
              live: {
                ...latestN1.live,
                ts: 1_700_000_200 + tick * 2,
                cpu: 10 + tick,
                ram_used: latestN1.live.ram_used + tick * 1024,
              },
            },
          ],
          1_700_000_200 + tick * 2,
        );
      });
    }

    assert.equal(commits.shell, 1, "Drawer shell must execute 0 commits on live-only ticks");
    assert.equal(commits.areaChart, 1, "AreaChart must execute 0 commits on live-only ticks");
    assert.equal(commits.confirmDialog, 0, "Closed ConfirmDialog must execute 0 commits");
    assert.equal(commits.realtimePanel, 31, "RealtimePanel must update on each live tick");
    assert.equal(commits.ramMeter, 31, "Changed Memory meter must update on each live tick");
    assert.equal(commits.diskMeter, 1, "Unchanged Disk meter must execute 0 re-renders");
    assert.equal(commits.trafficMeter, 1, "Unchanged Traffic meter must execute 0 re-renders");

    await act(async () => {
      root.unmount();
    });
  });
});

test("regression: Batch 5 drawer perf, docked focus-visible, live pause, and static progress bar invariants", () => {
  const drawerSrc = readSrc("components/NodeDetailDrawer.tsx");
  const contextMeterSrc = readSrc("components/ui/react-bits/ContextMeter.tsx");
  const areaChartSrc = readSrc("components/AreaChart.tsx");
  const controlPlaneSrc = readSrc("hooks/useControlPlane.ts");
  const indexCssSrc = readSrc("index.css");

  assert.match(drawerSrc, /\buseNodeMetaById\s*\(/, "NodeDetailDrawer shell must use useNodeMetaById");
  assert.match(drawerSrc, /const\s+NodeRealtimeTelemetryPanel\s*=\s*memo\s*\(/);
  assert.match(drawerSrc, /const\s+DRAWER_MOTION_TRANSITION\s*=/);
  assert.match(drawerSrc, /const\s+DISCLOSURE_TRANSITION\s*=/);
  assert.match(drawerSrc, /confirmDeleteOpen\s*&&\s*\(\s*<ConfirmDialog/);
  assert.match(
    drawerSrc,
    /focus-visible:outline-solid[\s\S]*focus-visible:outline-2[\s\S]*focus-visible:-outline-offset-2[\s\S]*focus-visible:ring-inset/,
    "Docked NodeDetailDrawer <aside> must apply inset focus-visible outline and ring",
  );

  assert.match(contextMeterSrc, /const\s+ContextMeter\s*=\s*memo\s*\(/);
  assert.doesNotMatch(contextMeterSrc, /<motion\.line\b/, "ContextMeter must not render <motion.line>");

  assert.match(areaChartSrc, /export\s+const\s+AreaChart\s*=\s*memo\s*\(/);

  assert.match(controlPlaneSrc, /pendingSnapshotRef\.current\s*=\s*incomingNodes/);
  assert.match(controlPlaneSrc, /setLiveAnnouncement/);

  assert.match(indexCssSrc, /html\[data-live-paused="true"\]\s+\.beacon-live-dot::after/);
  const progressRule =
    indexCssSrc.match(
      /html\[data-palette="rainbow"\]:root\s+\[data-slot="progress-indicator"\]\[data-variant="traffic"\][^}]*\}/,
    )?.[0] ?? "";
  assert.ok(progressRule.length > 0, "Expected rainbow traffic/default progress-indicator rule");
  assert.doesNotMatch(
    progressRule,
    /rainbow-aurora-flow/,
    "Rainbow progress-indicator must not run infinite rainbow-aurora-flow animation",
  );
});

test("React Profiler: WorldMapCard + WorldMapClusterMarker perform 0 re-renders across 10 live ticks while open overlay leaf CPU updates via useNodeById", async () => {
  await withMiniDom(async (dom) => {
    const store = createTelemetryStore();
    const n1 = makeNode("n1", {
      name: "fra-01",
      region: "DE",
      geo_lat: 50.1109,
      geo_lon: 8.6821,
      geo_city: "Frankfurt",
      provider: "Hetzner",
    });
    const n2 = makeNode("n2", {
      name: "tyo-01",
      region: "JP",
      geo_lat: 35.6762,
      geo_lon: 139.6503,
      geo_city: "Tokyo",
      provider: "Vultr",
    });
    store.setNodes([n1, n2]);

    const commits = {
      mapCard: 0,
      markers: 0,
      cpuLeaf: 0,
    };

    const MockClusterMarker = memo(function MockClusterMarker({
      id,
      status,
    }: {
      id: string;
      status: string;
    }) {
      return createElement(
        Profiler,
        { id: `marker-${id}`, onRender: () => { commits.markers++; } },
        createElement("g", null, `${id}:${status}`),
      );
    });

    const MockCpuLeaf = memo(function MockCpuLeaf({ nodeId }: { nodeId: string }) {
      const liveNode = useNodeById(nodeId, store);
      return createElement(
        Profiler,
        { id: "WorldMapNodeCpuReadout", onRender: () => { commits.cpuLeaf++; } },
        createElement("span", { id: "leaf-cpu" }, `CPU ${Math.round(liveNode?.live.cpu ?? 0)}%`),
      );
    });

    let toggleOverlay: ((nodeId: string | null) => void) | null = null;
    const MockWorldMapCard = memo(function MockWorldMapCard() {
      commits.mapCard++;
      const nodesMeta = useNodesMeta(store);
      const [openNodeId, setOpenNodeId] = useState<string | null>(null);
      toggleOverlay = setOpenNodeId;
      return createElement(
        "div",
        null,
        ...nodesMeta.map((n) =>
          createElement(MockClusterMarker, { key: n.id, id: n.id, status: n.status }),
        ),
        openNodeId ? createElement(MockCpuLeaf, { nodeId: openNodeId }) : null,
      );
    });

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(MockWorldMapCard));
    });

    assert.equal(commits.mapCard, 1);
    assert.equal(commits.markers, 2);
    assert.equal(commits.cpuLeaf, 0);

    // 10 live-metric-only ticks with no overlay open -> 0 re-renders of mapCard or markers
    for (let tick = 1; tick <= 10; tick++) {
      await act(async () => {
        store.applySnapshot(
          [makeSnapshot(n1, tick), makeSnapshot(n2, tick)],
          1_700_000_000 + tick * 2,
        );
      });
    }
    assert.equal(commits.mapCard, 1, "WorldMapCard must perform 0 re-renders on live-only ticks");
    assert.equal(commits.markers, 2, "WorldMapClusterMarker must perform 0 re-renders on live-only ticks");

    // Open overlay for n1: leaf CPU mounts and updates on next live tick without re-rendering markers
    await act(async () => {
      toggleOverlay?.("n1");
    });
    assert.equal(commits.mapCard, 2);
    assert.equal(commits.markers, 2, "Opening overlay must not re-render memoized markers");
    assert.equal(commits.cpuLeaf, 1);
    assert.ok(dom.container.textContent.includes("CPU 50%"));

    await act(async () => {
      store.applySnapshot([makeSnapshot(n1, 15)], 1_700_000_100);
    });
    assert.equal(commits.mapCard, 2, "Live CPU tick must not re-render WorldMapCard");
    assert.equal(commits.markers, 2, "Live CPU tick must not re-render WorldMapClusterMarker");
    assert.equal(commits.cpuLeaf, 2, "Open overlay leaf CPU must update via useNodeById");
    assert.ok(dom.container.textContent.includes("CPU 65%"));

    await act(async () => {
      root.unmount();
    });
  });
});

test("React Profiler: OverviewView metadata shell, header, and closed OverviewBillingDialog perform 0 re-renders and 0 metadata scans across 10 live snapshots with active quota updates", async () => {
  await withMiniDom(async (dom) => {
    const store = createTelemetryStore();
    const nowSec = Math.floor(Date.now() / 1000);
    const n1 = makeNode("n1", {
      name: "tokyo-01",
      price: 100,
      currency: "CNY",
      billing_cycle: 30,
      expired_at: nowSec + 5 * 86400,
      traffic_limit: 100 * 1024 ** 3,
      quota_used: 85 * 1024 ** 3,
      quota_pct: 85,
    });
    const n2 = makeNode("n2", {
      name: "fra-01",
      price: 20,
      currency: "USD",
      billing_cycle: 30,
    });
    store.setNodes([n1, n2]);

    const commits = {
      shell: 0,
      header: 0,
      onlineKpi: 0,
      liveMetrics: 0,
      trafficWarnings: 0,
      billingDialog: 0,
    };
    let nodeIdsKeyScans = 0;
    let staticBillingKeyScans = 0;

    const MockHeader = () =>
      createElement(
        Profiler,
        { id: "OverviewHeader", onRender: () => { commits.header++; } },
        createElement("header", null, "Overview"),
      );

    const MockOnlineKpi = memo(function MockOnlineKpi({ online }: { online: number }) {
      return createElement(
        Profiler,
        { id: "OverviewOnlineKpiCard", onRender: () => { commits.onlineKpi++; } },
        createElement("div", null, `online:${online}`),
      );
    });

    const MockLiveMetrics = memo(function MockLiveMetrics() {
      const nodes = useNodes(store);
      const avgCpu = nodes.reduce((sum, n) => sum + n.live.cpu, 0) / Math.max(1, nodes.length);
      return createElement(
        Profiler,
        { id: "OverviewLiveMetricsSection", onRender: () => { commits.liveMetrics++; } },
        createElement("div", null, `cpu:${avgCpu.toFixed(1)}`),
      );
    });

    const MockTrafficWarnings = memo(function MockTrafficWarnings() {
      const nodes = useNodes(store);
      const qKey = useMemo(() => computeTrafficQuotaKey(nodes), [nodes]);
      const warnings = useMemo(
        () => computeTrafficWarnings(nodes, nowSec),
        [qKey],
      );
      return createElement(
        Profiler,
        { id: "OverviewTrafficWarnings", onRender: () => { commits.trafficWarnings++; } },
        createElement("div", null, `warnings:${warnings.length}`),
      );
    });

    const MockBillingDialog = memo(function MockBillingDialog({
      monthlyCnyTotal,
    }: {
      monthlyCnyTotal: number;
    }) {
      return createElement(
        Profiler,
        { id: "OverviewBillingDialog", onRender: () => { commits.billingDialog++; } },
        createElement("div", null, `billing:${monthlyCnyTotal.toFixed(2)}`),
      );
    });

    let setDialogOpen: ((open: boolean) => void) | null = null;
    function MockOverviewShell() {
      commits.shell++;
      const nodesMeta = useNodesMeta(store);
      const metaVersion = useTelemetryMetaVersion(store);
      const [billingOpen, setBillingOpen] = useState(false);
      setDialogOpen = setBillingOpen;

      const nodeIdsKey = useMemo(() => {
        nodeIdsKeyScans++;
        return computeNodeIdsKey(nodesMeta);
      }, [nodesMeta]);

      const billingNodes = useMemo(() => store.getNodes(), [metaVersion]);
      const staticBillingKey = useMemo(() => {
        staticBillingKeyScans++;
        return computeStaticBillingKey(billingNodes);
      }, [billingNodes]);
      const staticBilling = useMemo(
        () => computeStaticBillingSummary(billingNodes, nowSec),
        [staticBillingKey],
      );

      const onlineCount = useMemo(
        () => nodesMeta.filter((n) => n.status !== "offline").length,
        [nodesMeta],
      );

      return createElement(
        "div",
        { "data-ids": nodeIdsKey },
        createElement(MockHeader),
        createElement(MockOnlineKpi, { online: onlineCount }),
        createElement(MockLiveMetrics),
        createElement(MockTrafficWarnings),
        billingOpen
          ? createElement(MockBillingDialog, { monthlyCnyTotal: staticBilling.monthlyCnyTotal })
          : null,
      );
    }

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(MockOverviewShell));
    });

    assert.equal(commits.shell, 1);
    assert.equal(commits.header, 1);
    assert.equal(commits.onlineKpi, 1);
    assert.equal(commits.liveMetrics, 1);
    assert.equal(commits.trafficWarnings, 1);
    assert.equal(commits.billingDialog, 0, "Closed OverviewBillingDialog must not mount");
    assert.equal(nodeIdsKeyScans, 1);
    assert.equal(staticBillingKeyScans, 1);

    // 10 live snapshots with active quota_used & CPU/RAM/network updates
    for (let tick = 1; tick <= 10; tick++) {
      await act(async () => {
        store.applySnapshot(
          [makeSnapshot(n1, tick), makeSnapshot(n2, tick)],
          nowSec + tick * 2,
        );
      });
    }

    assert.equal(commits.shell, 1, "OverviewView shell must perform 0 re-renders on live ticks");
    assert.equal(commits.header, 1, "OverviewView header must perform 0 re-renders on live ticks");
    assert.equal(commits.onlineKpi, 1, "OverviewOnlineKpiCard must perform 0 re-renders on live ticks");
    assert.equal(commits.billingDialog, 0, "Closed OverviewBillingDialog must perform 0 re-renders");
    assert.equal(nodeIdsKeyScans, 1, "computeNodeIdsKey must execute 0 times on live-only ticks");
    assert.equal(staticBillingKeyScans, 1, "computeStaticBillingKey must execute 0 times on live-only ticks");
    assert.equal(commits.liveMetrics, 11, "OverviewLiveMetricsSection must update on every live tick");
    assert.equal(commits.trafficWarnings, 11, "Traffic warning consumer must update on active quota ticks");

    // Opening billing dialog mounts it once with accurate monthly total (100 CNY + 20 USD * 7.25 = 245)
    await act(async () => {
      setDialogOpen?.(true);
    });
    assert.equal(commits.billingDialog, 1);
    assert.ok(dom.container.textContent.includes("billing:245.00"));

    // Closing unmounts it
    await act(async () => {
      setDialogOpen?.(false);
    });
    assert.ok(!dom.container.textContent.includes("billing:245.00"));

    await act(async () => {
      root.unmount();
    });
  });
});

test("regression: WorldMapCard and OverviewView root decouple from useNodes() via useNodesMeta()", () => {
  const worldMapSrc = readSrc("components/WorldMapCard.tsx");
  const overviewSrc = readSrc("views/OverviewView.tsx");

  // WorldMapCard must subscribe to useNodesMeta + leaf useNodeById, never useNodes()
  assert.match(worldMapSrc, /\buseNodesMeta\s*\(/, "WorldMapCard must subscribe to useNodesMeta()");
  assert.match(worldMapSrc, /\buseNodeById\s*\(/, "WorldMapCard leaf readout must subscribe to useNodeById()");
  assert.doesNotMatch(worldMapSrc, /\buseNodes\s*\(/, "WorldMapCard must not subscribe to live useNodes()");

  // OverviewView root must subscribe to useNodesMeta(), never useNodes()
  const shellStart = overviewSrc.indexOf("export function OverviewView(");
  assert.ok(shellStart > 0, "Expected export function OverviewView in OverviewView.tsx");
  const shellBody = overviewSrc.slice(shellStart);
  assert.doesNotMatch(shellBody, /\buseNodes\s*\(/, "OverviewView root must not call useNodes()");
  assert.match(shellBody, /\buseNodesMeta\s*\(/, "OverviewView root must call useNodesMeta()");
  assert.match(shellBody, /computeNodeIdsKey\(nodesMeta\)/, "OverviewView must compute nodeIdsKey from nodesMeta");
  assert.match(
    shellBody,
    /\{billingDialogOpen\s*\?\s*\(\s*<OverviewBillingDialog/,
    "OverviewView must mount OverviewBillingDialog only when billingDialogOpen is true",
  );
  assert.match(
    overviewSrc,
    /const\s+OverviewLiveMetricsSection\s*=\s*memo\s*\(\s*function\s+OverviewLiveMetricsSection\b/,
    "OverviewLiveMetricsSection must be extracted and wrapped in React.memo",
  );
});

test("regression: NodeEditModal subscribes via useNodeMetaById, seeds usage via getTelemetryNodeById, and memoizes derived lists", () => {
  const editModalSrc = readSrc("components/NodeEditModal.tsx");
  assert.match(editModalSrc, /\buseNodeMetaById\s*\(/, "NodeEditModal must subscribe via useNodeMetaById()");
  assert.doesNotMatch(editModalSrc, /\buseNodeById\s*\(/, "NodeEditModal must not subscribe via useNodeById()");
  assert.match(
    editModalSrc,
    /\bgetTelemetryNodeById\s*\(/,
    "NodeEditModal must read initial period_in/period_out on demand via getTelemetryNodeById()",
  );
  assert.match(
    editModalSrc,
    /const\s+otherNodes\s*=\s*useMemo\s*\(/,
    "NodeEditModal must memoize otherNodes",
  );
  assert.match(
    editModalSrc,
    /const\s+migrateSourceNode\s*=\s*useMemo\s*\(/,
    "NodeEditModal must memoize migrateSourceNode",
  );
});

test("telemetryStore NodeMetaItem (muted_until/expired_at) and NodeDrawerMeta edit fields isolate live ticks and invalidate on metadata edits", async () => {
  const store = createTelemetryStore();
  const n1 = makeNode("n1", {
    name: "tokyo-edit",
    muted_until: 0,
    expired_at: 1_800_000_000,
    geo_city: "Tokyo",
    geo_lat: 35.6762,
    geo_lon: 139.6503,
    sort_order: 1,
    traffic_limit: 500 * 1024 ** 3,
    traffic_limit_type: "sum",
    traffic_reset_day: 1,
    ipv6: "2001:db8::1",
    period_in: 120 * 1024 * 1024,
    period_out: 80 * 1024 * 1024,
  });
  store.setNodes([n1]);

  // Verify NodeMetaItem exposes muted_until and expired_at
  const initialList = store.getNodeMetaList();
  assert.equal(initialList[0].muted_until, 0);
  assert.equal(initialList[0].expired_at, 1_800_000_000);

  // Verify NodeDrawerMeta exposes all 8 static edit fields and excludes period_in/period_out
  const initialDrawerMeta = store.getNodeMetaById("n1");
  assert.ok(initialDrawerMeta);
  assert.equal(initialDrawerMeta.geo_city, "Tokyo");
  assert.equal(initialDrawerMeta.geo_lat, 35.6762);
  assert.equal(initialDrawerMeta.geo_lon, 139.6503);
  assert.equal(initialDrawerMeta.sort_order, 1);
  assert.equal(initialDrawerMeta.traffic_limit, 500 * 1024 ** 3);
  assert.equal(initialDrawerMeta.traffic_limit_type, "sum");
  assert.equal(initialDrawerMeta.traffic_reset_day, 1);
  assert.equal(initialDrawerMeta.ipv6, "2001:db8::1");
  assert.equal("period_in" in initialDrawerMeta, false);
  assert.equal("period_out" in initialDrawerMeta, false);

  // React Profiler verification: 0 re-renders on live-only snapshots (including period_in/period_out changes)
  await withMiniDom(async (dom) => {
    let commits = 0;
    let seededUsage = "";

    const EditModalConsumer = ({ nodeId }: { nodeId: string }) => {
      const meta = useNodeMetaById(nodeId, store);
      const [usageText, setUsageText] = useState("");
      useEffect(() => {
        if (!meta) return;
        const live = store.getNodeById(meta.id);
        const text = `${live?.period_in ?? 0}/${live?.period_out ?? 0}`;
        seededUsage = text;
        setUsageText(text);
      }, [meta?.id]);
      return createElement(
        Profiler,
        {
          id: "EditModalConsumer",
          onRender: () => {
            commits++;
          },
        },
        createElement("div", null, `${meta?.name ?? ""}:${meta?.geo_city ?? ""}:${usageText}`),
      );
    };

    const root = createRoot(dom.container as unknown as Element);
    await act(async () => {
      root.render(createElement(EditModalConsumer, { nodeId: "n1" }));
    });
    const baselineCommits = commits;
    assert.equal(seededUsage, `${120 * 1024 * 1024}/${80 * 1024 * 1024}`);

    // 10 live ticks mutating cpu, ram_used, period_in, period_out, quota_used
    for (let tick = 1; tick <= 10; tick++) {
      const cur = store.getNodeById("n1")!;
      const snap = makeSnapshot(cur, tick);
      snap.period_in = (120 + tick) * 1024 * 1024;
      snap.period_out = (80 + tick) * 1024 * 1024;
      await act(async () => {
        store.applySnapshot([snap], 1_700_000_200 + tick * 2);
      });
    }
    assert.equal(
      commits,
      baselineCommits,
      "NodeEditModal consumer must perform 0 re-renders on live-only snapshots including period_in/period_out",
    );
    assert.strictEqual(store.getNodeMetaList(), initialList);
    assert.strictEqual(store.getNodeMetaById("n1"), initialDrawerMeta);

    // Every one of the 8 static edit fields invalidates NodeDrawerMeta on setNodes
    const editMutations: Array<[string, Partial<NodeItem>]> = [
      ["geo_city", { geo_city: "Osaka" }],
      ["geo_lat", { geo_lat: 34.6937 }],
      ["geo_lon", { geo_lon: 135.5023 }],
      ["sort_order", { sort_order: 5 }],
      ["traffic_limit", { traffic_limit: 1000 * 1024 ** 3 }],
      ["traffic_limit_type", { traffic_limit_type: "max" }],
      ["traffic_reset_day", { traffic_reset_day: 15 }],
      ["ipv6", { ipv6: "2001:db8::2" }],
    ];

    let expectedCommits = baselineCommits;
    for (const [label, patch] of editMutations) {
      const prevMeta = store.getNodeMetaById("n1");
      await act(async () => {
        store.setNodes((prev) =>
          prev.map((n) => (n.id === "n1" ? { ...n, ...patch } : n)),
        );
      });
      expectedCommits++;
      assert.notStrictEqual(
        store.getNodeMetaById("n1"),
        prevMeta,
        `NodeDrawerMeta must invalidate when ${label} changes`,
      );
      assert.equal(
        commits,
        expectedCommits,
        `useNodeMetaById consumer must re-render when ${label} changes`,
      );
    }

    // muted_until and expired_at edits invalidate NodeMetaItem
    const prevList = store.getNodeMetaList();
    await act(async () => {
      store.setNodes((prev) =>
        prev.map((n) =>
          n.id === "n1" ? { ...n, muted_until: 1_900_000_000, expired_at: 1_850_000_000 } : n,
        ),
      );
    });
    assert.notStrictEqual(store.getNodeMetaList(), prevList);
    assert.equal(store.getNodeMetaList()[0].muted_until, 1_900_000_000);
    assert.equal(store.getNodeMetaList()[0].expired_at, 1_850_000_000);

    await act(async () => {
      root.unmount();
    });
  });
});

