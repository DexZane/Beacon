import { useCallback, useSyncExternalStore } from "react";
import type { NodeItem, NodeStatus, TrafficLimitType, WsStreamMessage } from "../types/contract.ts";
import {
  computeUniqueGroupsKey,
  computeUniqueTagsKey,
  parseUniqueListKey,
} from "../utils/selectors.ts";

export type SnapshotNode = Extract<
  WsStreamMessage,
  { type: "snapshot" }
>["nodes"][number];

export interface NodeGroupsAndTags {
  readonly groups: string[];
  readonly allTags: string[];
}

export interface NodeNavEntry {
  readonly id: string;
  readonly name: string;
}

export interface NodeMetaItem {
  readonly id: string;
  readonly name: string;
  readonly group: string;
  readonly tags: string[];
  readonly region: string;
  readonly geo_lat?: number;
  readonly geo_lon?: number;
  readonly geo_city?: string;
  readonly ipv4?: string;
  readonly provider?: string;
  readonly isp?: string;
  readonly status: NodeStatus;
  readonly muted_until: number;
  readonly expired_at?: number;
  readonly synced_version: number;
  readonly config_version: number;
}

export interface NodeDrawerMeta {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly status: NodeStatus;
  readonly muted_until: number;
  readonly synced_version: number;
  readonly config_version: number;
  readonly agent_version?: string;
  readonly os: string;
  readonly arch: string;
  readonly cpu_cores: number;
  readonly bandwidth_mbps?: number;
  readonly group: string;
  readonly isp?: string;
  readonly asn?: string;
  readonly tags: string[];
  readonly ipv4?: string;
  readonly ipv6?: string;
  readonly geo_city?: string;
  readonly geo_lat?: number;
  readonly geo_lon?: number;
  readonly sort_order?: number;
  readonly traffic_limit: number;
  readonly traffic_limit_type: TrafficLimitType;
  readonly traffic_reset_day: number;
  readonly mem_total: number;
  readonly disk_total: number;
  readonly provider?: string;
  readonly price?: number;
  readonly currency?: string;
  readonly billing_cycle?: number;
  readonly expired_at?: number;
  readonly auto_renew?: boolean;
  readonly remark?: string;
}

export type NodesUpdater = NodeItem[] | ((prev: NodeItem[]) => NodeItem[]);

type Listener = () => void;

const NOOP_UNSUBSCRIBE = () => {};

function haveExtKeysChanged(
  prevExt?: Record<string, unknown>,
  nextExt?: Record<string, unknown>,
): boolean {
  if (prevExt === nextExt) return false;
  if (!prevExt) {
    return nextExt !== undefined && Object.keys(nextExt).length > 0;
  }
  if (!nextExt) {
    return Object.keys(prevExt).length > 0;
  }
  const prevKeys = Object.keys(prevExt);
  const nextKeys = Object.keys(nextExt);
  if (prevKeys.length !== nextKeys.length) return true;
  for (const k of prevKeys) {
    if (!Object.prototype.hasOwnProperty.call(nextExt, k)) {
      return true;
    }
  }
  return false;
}

function computeDiscoveredExtKeys(nodes: readonly NodeItem[]): {
  key: string;
  keys: string[];
} {
  const seen = new Set<string>();
  for (const n of nodes) {
    if (n.live?.ext) {
      for (const k of Object.keys(n.live.ext)) {
        seen.add(k);
      }
    }
  }
  const keys = Array.from(seen).sort();
  return { key: keys.join("\x1f"), keys };
}

function computeNodeNavList(nodes: readonly NodeItem[]): {
  key: string;
  entries: NodeNavEntry[];
} {
  let key = "";
  const entries: NodeNavEntry[] = [];
  for (const n of nodes) {
    key += `${n.id}\x1f${n.name}\x1e`;
    entries.push({ id: n.id, name: n.name });
  }
  return { key, entries };
}

function computeNodeMetaList(nodes: readonly NodeItem[]): {
  key: string;
  items: readonly NodeMetaItem[];
} {
  let key = `${nodes.length}\x1e`;
  const items: NodeMetaItem[] = [];
  for (const n of nodes) {
    key += `${n.id}\x1f${n.name}\x1f${n.group}\x1f${n.tags.join("\x1d")}\x1f${n.region}\x1f${n.geo_lat ?? ""}\x1f${n.geo_lon ?? ""}\x1f${n.geo_city ?? ""}\x1f${n.ipv4 ?? ""}\x1f${n.provider ?? ""}\x1f${n.isp ?? ""}\x1f${n.status}\x1f${n.muted_until}\x1f${n.expired_at ?? ""}\x1f${n.synced_version}\x1f${n.config_version}\x1e`;
    items.push({
      id: n.id,
      name: n.name,
      group: n.group,
      tags: n.tags,
      region: n.region,
      geo_lat: n.geo_lat,
      geo_lon: n.geo_lon,
      geo_city: n.geo_city,
      ipv4: n.ipv4,
      provider: n.provider,
      isp: n.isp,
      status: n.status,
      muted_until: n.muted_until,
      expired_at: n.expired_at,
      synced_version: n.synced_version,
      config_version: n.config_version,
    });
  }
  return { key, items };
}

function computeNodeDrawerMetaKey(n: NodeItem): string {
  return [
    n.id,
    n.name,
    n.region,
    n.status,
    n.muted_until,
    n.synced_version,
    n.config_version,
    n.agent_version ?? "",
    n.os,
    n.arch,
    n.cpu_cores,
    n.bandwidth_mbps ?? "",
    n.group,
    n.isp ?? "",
    n.asn ?? "",
    n.tags.join("\x1d"),
    n.ipv4 ?? "",
    n.ipv6 ?? "",
    n.geo_city ?? "",
    n.geo_lat ?? "",
    n.geo_lon ?? "",
    n.sort_order ?? "",
    n.traffic_limit,
    n.traffic_limit_type,
    n.traffic_reset_day,
    n.mem_total,
    n.disk_total,
    n.provider ?? "",
    n.price ?? "",
    n.currency ?? "",
    n.billing_cycle ?? "",
    n.expired_at ?? "",
    n.auto_renew ? "1" : "0",
    n.remark ?? "",
  ].join("\x1f");
}

function toNodeDrawerMeta(n: NodeItem): NodeDrawerMeta {
  return {
    id: n.id,
    name: n.name,
    region: n.region,
    status: n.status,
    muted_until: n.muted_until,
    synced_version: n.synced_version,
    config_version: n.config_version,
    agent_version: n.agent_version,
    os: n.os,
    arch: n.arch,
    cpu_cores: n.cpu_cores,
    bandwidth_mbps: n.bandwidth_mbps,
    group: n.group,
    isp: n.isp,
    asn: n.asn,
    tags: n.tags,
    ipv4: n.ipv4,
    ipv6: n.ipv6,
    geo_city: n.geo_city,
    geo_lat: n.geo_lat,
    geo_lon: n.geo_lon,
    sort_order: n.sort_order,
    traffic_limit: n.traffic_limit,
    traffic_limit_type: n.traffic_limit_type,
    traffic_reset_day: n.traffic_reset_day,
    mem_total: n.mem_total,
    disk_total: n.disk_total,
    provider: n.provider,
    price: n.price,
    currency: n.currency,
    billing_cycle: n.billing_cycle,
    expired_at: n.expired_at,
    auto_renew: n.auto_renew,
    remark: n.remark,
  };
}

function computeMutedCount(nodes: readonly NodeItem[], nowUnix: number): number {
  let count = 0;
  for (const n of nodes) {
    if (n.muted_until > nowUnix) count++;
  }
  return count;
}

export interface TelemetryStore {
  getNodes: () => NodeItem[];
  getNodeById: (nodeId: string) => NodeItem | null;
  getNodeMetaById: (nodeId: string) => NodeDrawerMeta | null;
  hasNode: (nodeId: string) => boolean;
  getNodeCount: () => number;
  getGroupsAndTags: () => NodeGroupsAndTags;
  getMutedNodeCount: () => number;
  getDiscoveredExtKeys: () => string[];
  getNodeNavList: () => readonly NodeNavEntry[];
  getNodeMetaList: () => readonly NodeMetaItem[];
  getMetaVersion: () => number;
  subscribeLive: (listener: Listener) => () => void;
  subscribeNode: (nodeId: string, listener: Listener) => () => void;
  subscribeMeta: (listener: Listener) => () => void;
  setNodes: (nextOrUpdater: NodesUpdater) => void;
  applySnapshot: (
    incomingNodes: readonly SnapshotNode[],
    nowUnix?: number,
  ) => { hasUnknownNode: boolean; changed: boolean };
  reset: () => void;
}

export function createTelemetryStore(): TelemetryStore {
  let nodes: NodeItem[] = [];
  let nodesById = new Map<string, NodeItem>();

  let nodeCount = 0;
  let groupsKey = "[]";
  let allTagsKey = "[]";
  let groupsAndTags: NodeGroupsAndTags = { groups: [], allTags: [] };
  let mutedNodeCount = 0;
  let discoveredExtKeysKey = "";
  let discoveredExtKeys: string[] = [];
  let nodeNavListKey = "";
  let nodeNavList: readonly NodeNavEntry[] = [];
  let nodeMetaListKey = "0\x1e";
  let nodeMetaList: readonly NodeMetaItem[] = [];
  let metaVersion = 0;
  let nodeDrawerMetaById = new Map<string, NodeDrawerMeta>();
  let nodeDrawerMetaKeys = new Map<string, string>();

  const liveListeners = new Set<Listener>();
  const metaListeners = new Set<Listener>();
  const nodeListeners = new Map<string, Set<Listener>>();

  const notifyListeners = (listeners: Set<Listener>) => {
    for (const listener of listeners) {
      listener();
    }
  };

  const notifyNodeIds = (changedIds: Iterable<string>) => {
    for (const id of changedIds) {
      const set = nodeListeners.get(id);
      if (set) {
        notifyListeners(set);
      }
    }
  };

  const syncNodeDrawerMetaMap = (nextNodes: readonly NodeItem[]): boolean => {
    let changed = nextNodes.length !== nodeDrawerMetaById.size;
    const nextMap = new Map<string, NodeDrawerMeta>();
    const nextKeys = new Map<string, string>();
    for (const n of nextNodes) {
      const nextKey = computeNodeDrawerMetaKey(n);
      nextKeys.set(n.id, nextKey);
      const prevMeta = nodeDrawerMetaById.get(n.id);
      if (prevMeta && nodeDrawerMetaKeys.get(n.id) === nextKey) {
        nextMap.set(n.id, prevMeta);
      } else {
        nextMap.set(n.id, toNodeDrawerMeta(n));
        changed = true;
      }
    }
    if (changed) {
      nodeDrawerMetaById = nextMap;
      nodeDrawerMetaKeys = nextKeys;
    }
    return changed;
  };

  const recomputeMetadata = (
    nextNodes: readonly NodeItem[],
    nowUnix: number,
  ): boolean => {
    let metaChanged = false;

    if (nextNodes.length !== nodeCount) {
      nodeCount = nextNodes.length;
      metaChanged = true;
    }

    const nextGroupsKey = computeUniqueGroupsKey(nextNodes);
    const nextTagsKey = computeUniqueTagsKey(nextNodes);
    if (nextGroupsKey !== groupsKey || nextTagsKey !== allTagsKey) {
      groupsKey = nextGroupsKey;
      allTagsKey = nextTagsKey;
      groupsAndTags = {
        groups: parseUniqueListKey(nextGroupsKey),
        allTags: parseUniqueListKey(nextTagsKey),
      };
      metaChanged = true;
    }

    const nextMutedCount = computeMutedCount(nextNodes, nowUnix);
    if (nextMutedCount !== mutedNodeCount) {
      mutedNodeCount = nextMutedCount;
      metaChanged = true;
    }

    const nextExt = computeDiscoveredExtKeys(nextNodes);
    if (nextExt.key !== discoveredExtKeysKey) {
      discoveredExtKeysKey = nextExt.key;
      discoveredExtKeys = nextExt.keys;
      metaChanged = true;
    }

    const nextNav = computeNodeNavList(nextNodes);
    if (nextNav.key !== nodeNavListKey) {
      nodeNavListKey = nextNav.key;
      nodeNavList = nextNav.entries;
      metaChanged = true;
    }

    const nextMeta = computeNodeMetaList(nextNodes);
    if (nextMeta.key !== nodeMetaListKey) {
      nodeMetaListKey = nextMeta.key;
      nodeMetaList = nextMeta.items;
      metaChanged = true;
    }

    if (syncNodeDrawerMetaMap(nextNodes)) {
      metaChanged = true;
    }

    return metaChanged;
  };

  const recomputeSnapshotMetadata = (
    nextNodes: readonly NodeItem[],
    nowUnix: number,
    nodeMetaChanged: boolean,
    extKeysChanged: boolean,
  ): boolean => {
    let metaChanged = false;

    if (mutedNodeCount > 0) {
      const nextMutedCount = computeMutedCount(nextNodes, nowUnix);
      if (nextMutedCount !== mutedNodeCount) {
        mutedNodeCount = nextMutedCount;
        metaChanged = true;
      }
    }

    if (extKeysChanged) {
      const nextExt = computeDiscoveredExtKeys(nextNodes);
      if (nextExt.key !== discoveredExtKeysKey) {
        discoveredExtKeysKey = nextExt.key;
        discoveredExtKeys = nextExt.keys;
        metaChanged = true;
      }
    }

    if (nodeMetaChanged) {
      const nextMeta = computeNodeMetaList(nextNodes);
      if (nextMeta.key !== nodeMetaListKey) {
        nodeMetaListKey = nextMeta.key;
        nodeMetaList = nextMeta.items;
        metaChanged = true;
      }
      if (syncNodeDrawerMetaMap(nextNodes)) {
        metaChanged = true;
      }
    }

    return metaChanged;
  };

  const setNodes = (nextOrUpdater: NodesUpdater) => {
    const nextNodes =
      typeof nextOrUpdater === "function" ? nextOrUpdater(nodes) : nextOrUpdater;
    if (nextNodes === nodes) return;

    const prevById = nodesById;
    const nextById = new Map<string, NodeItem>();
    const changedIds = new Set<string>();

    for (const n of nextNodes) {
      nextById.set(n.id, n);
      if (prevById.get(n.id) !== n) {
        changedIds.add(n.id);
      }
    }
    for (const prevId of prevById.keys()) {
      if (!nextById.has(prevId)) {
        changedIds.add(prevId);
      }
    }

    nodes = nextNodes;
    nodesById = nextById;

    const metaChanged = recomputeMetadata(
      nextNodes,
      Math.floor(Date.now() / 1000),
    );

    notifyListeners(liveListeners);
    if (changedIds.size > 0) {
      notifyNodeIds(changedIds);
    }
    if (metaChanged) {
      metaVersion++;
      notifyListeners(metaListeners);
    }
  };

  const applySnapshot = (
    incomingNodes: readonly SnapshotNode[],
    nowUnix = Math.floor(Date.now() / 1000),
  ): { hasUnknownNode: boolean; changed: boolean } => {
    let hasUnknownNode = false;
    const byId = new Map<string, SnapshotNode>();
    for (const incoming of incomingNodes) {
      byId.set(incoming.id, incoming);
      if (!nodesById.has(incoming.id)) {
        hasUnknownNode = true;
      }
    }

    if (nodes.length === 0 && incomingNodes.length > 0) {
      return { hasUnknownNode: true, changed: false };
    }

    let anyChanged = false;
    let nodeMetaChanged = false;
    let extKeysChanged = false;
    const changedIds: string[] = [];
    const nextById = new Map<string, NodeItem>();

    const nextNodes = nodes.map((n) => {
      const snap = byId.get(n.id);
      if (!snap) {
        nextById.set(n.id, n);
        return n;
      }
      if (
        n.status === snap.status &&
        n.last_seen_at === snap.last_seen_at &&
        n.quota_used === snap.quota_used &&
        n.synced_version === snap.synced_version &&
        n.live.cpu === snap.live.cpu &&
        n.live.ram_used === snap.live.ram_used &&
        n.live.net_in_bps === snap.live.net_in_bps &&
        n.live.net_out_bps === snap.live.net_out_bps &&
        n.live.tcp_conns === snap.live.tcp_conns &&
        !haveExtKeysChanged(n.live?.ext, snap.live?.ext)
      ) {
        nextById.set(n.id, n);
        return n;
      }
      anyChanged = true;
      if (n.status !== snap.status || n.synced_version !== snap.synced_version) {
        nodeMetaChanged = true;
      }
      if (!extKeysChanged && haveExtKeysChanged(n.live?.ext, snap.live?.ext)) {
        extKeysChanged = true;
      }
      const updated: NodeItem = {
        ...n,
        status: snap.status,
        quota_used: snap.quota_used,
        quota_pct: snap.quota_pct,
        period_in: snap.period_in,
        period_out: snap.period_out,
        synced_version: snap.synced_version,
        last_seen_at: snap.last_seen_at,
        live: snap.live,
      };
      nextById.set(n.id, updated);
      changedIds.push(n.id);
      return updated;
    });

    if (!anyChanged) {
      return { hasUnknownNode, changed: false };
    }

    nodes = nextNodes;
    nodesById = nextById;

    const metaChanged = recomputeSnapshotMetadata(
      nextNodes,
      nowUnix,
      nodeMetaChanged,
      extKeysChanged,
    );

    notifyListeners(liveListeners);
    if (changedIds.length > 0) {
      notifyNodeIds(changedIds);
    }
    if (metaChanged) {
      metaVersion++;
      notifyListeners(metaListeners);
    }

    return { hasUnknownNode, changed: true };
  };

  const reset = () => {
    const prevIds = Array.from(nodesById.keys());
    nodes = [];
    nodesById = new Map<string, NodeItem>();
    const metaChanged = recomputeMetadata(nodes, Math.floor(Date.now() / 1000));
    notifyListeners(liveListeners);
    if (prevIds.length > 0) {
      notifyNodeIds(prevIds);
    }
    if (metaChanged) {
      metaVersion++;
      notifyListeners(metaListeners);
    }
  };

  return {
    getNodes: () => nodes,
    getNodeById: (nodeId: string) => nodesById.get(nodeId) ?? null,
    getNodeMetaById: (nodeId: string) => nodeDrawerMetaById.get(nodeId) ?? null,
    hasNode: (nodeId: string) => nodesById.has(nodeId),
    getNodeCount: () => nodeCount,
    getGroupsAndTags: () => groupsAndTags,
    getMutedNodeCount: () => mutedNodeCount,
    getDiscoveredExtKeys: () => discoveredExtKeys,
    getNodeNavList: () => nodeNavList,
    getNodeMetaList: () => nodeMetaList,
    getMetaVersion: () => metaVersion,
    subscribeLive: (listener: Listener) => {
      liveListeners.add(listener);
      return () => {
        liveListeners.delete(listener);
      };
    },
    subscribeNode: (nodeId: string, listener: Listener) => {
      let set = nodeListeners.get(nodeId);
      if (!set) {
        set = new Set<Listener>();
        nodeListeners.set(nodeId, set);
      }
      set.add(listener);
      return () => {
        const current = nodeListeners.get(nodeId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
          nodeListeners.delete(nodeId);
        }
      };
    },
    subscribeMeta: (listener: Listener) => {
      metaListeners.add(listener);
      return () => {
        metaListeners.delete(listener);
      };
    },
    setNodes,
    applySnapshot,
    reset,
  };
}

export const defaultTelemetryStore = createTelemetryStore();

export function getTelemetryNodes(): NodeItem[] {
  return defaultTelemetryStore.getNodes();
}

export function getTelemetryNodeById(nodeId: string): NodeItem | null {
  return defaultTelemetryStore.getNodeById(nodeId);
}

export function setTelemetryNodes(nextOrUpdater: NodesUpdater): void {
  defaultTelemetryStore.setNodes(nextOrUpdater);
}

export function applyTelemetrySnapshot(
  incomingNodes: readonly SnapshotNode[],
  nowUnix?: number,
): { hasUnknownNode: boolean; changed: boolean } {
  return defaultTelemetryStore.applySnapshot(incomingNodes, nowUnix);
}

export function resetTelemetryStore(): void {
  defaultTelemetryStore.reset();
}

export function useNodes(store: TelemetryStore = defaultTelemetryStore): NodeItem[] {
  return useSyncExternalStore(store.subscribeLive, store.getNodes, store.getNodes);
}

export function useNodeById(
  nodeId: string | null,
  store: TelemetryStore = defaultTelemetryStore,
): NodeItem | null {
  const subscribe = useCallback(
    (listener: Listener) =>
      nodeId ? store.subscribeNode(nodeId, listener) : NOOP_UNSUBSCRIBE,
    [nodeId, store],
  );
  const getSnapshot = useCallback(
    () => (nodeId ? store.getNodeById(nodeId) : null),
    [nodeId, store],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useNodeMetaById(
  nodeId: string | null,
  store: TelemetryStore = defaultTelemetryStore,
): NodeDrawerMeta | null {
  const subscribe = useCallback(
    (listener: Listener) =>
      nodeId ? store.subscribeMeta(listener) : NOOP_UNSUBSCRIBE,
    [nodeId, store],
  );
  const getSnapshot = useCallback(
    () => (nodeId ? store.getNodeMetaById(nodeId) : null),
    [nodeId, store],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useNodeExists(
  nodeId: string | null,
  store: TelemetryStore = defaultTelemetryStore,
): boolean {
  const getSnapshot = useCallback(
    () => (nodeId ? store.hasNode(nodeId) : false),
    [nodeId, store],
  );
  return useSyncExternalStore(store.subscribeMeta, getSnapshot, getSnapshot);
}

export function useNodeCount(store: TelemetryStore = defaultTelemetryStore): number {
  return useSyncExternalStore(
    store.subscribeMeta,
    store.getNodeCount,
    store.getNodeCount,
  );
}

export function useNodeGroupsAndTags(
  store: TelemetryStore = defaultTelemetryStore,
): NodeGroupsAndTags {
  return useSyncExternalStore(
    store.subscribeMeta,
    store.getGroupsAndTags,
    store.getGroupsAndTags,
  );
}

export function useMutedNodeCount(
  store: TelemetryStore = defaultTelemetryStore,
): number {
  return useSyncExternalStore(
    store.subscribeMeta,
    store.getMutedNodeCount,
    store.getMutedNodeCount,
  );
}

export function useDiscoveredExtKeys(
  store: TelemetryStore = defaultTelemetryStore,
): string[] {
  return useSyncExternalStore(
    store.subscribeMeta,
    store.getDiscoveredExtKeys,
    store.getDiscoveredExtKeys,
  );
}

export function useNodeNavList(
  store: TelemetryStore = defaultTelemetryStore,
): readonly NodeNavEntry[] {
  return useSyncExternalStore(
    store.subscribeMeta,
    store.getNodeNavList,
    store.getNodeNavList,
  );
}

export function useNodesMeta(
  store: TelemetryStore = defaultTelemetryStore,
): readonly NodeMetaItem[] {
  return useSyncExternalStore(
    store.subscribeMeta,
    store.getNodeMetaList,
    store.getNodeMetaList,
  );
}

export function useTelemetryMetaVersion(
  store: TelemetryStore = defaultTelemetryStore,
): number {
  return useSyncExternalStore(
    store.subscribeMeta,
    store.getMetaVersion,
    store.getMetaVersion,
  );
}
