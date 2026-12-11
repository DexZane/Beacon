import { useEffect, useState } from "react";
import { ArrowLeftRight, CalendarClock, Coins, Globe2, Network, Plus, RefreshCw, Tag } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { migrateNodeData, refreshNodeGeo } from "../api/client";
import type { NodeItem, NodePatch, TrafficLimitType } from "../types/contract";
import { formatBandwidth, PRESET_GROUPS, PRESET_TAGS } from "../utils/format";
import { OsIcon } from "./OsIcon";
import { PRESET_REGIONS, RegionFlag } from "./RegionFlag";

const PRESET_REGION_CODES = new Set<string>(PRESET_REGIONS.map((r) => r.code));

interface NodeEditModalProps {
  node: NodeItem | null;
  allNodes?: NodeItem[];
  onClose: () => void;
  onSave: (nodeId: string, patch: NodePatch) => Promise<void>;
  onMigrated?: () => Promise<void>;
}

const MB_BYTES = 1024 * 1024;
const GB_BYTES = 1024 * 1024 * 1024;

function unixToDateInput(ts?: number): string {
  if (!ts || ts <= 0) return "";
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dateInputToUnix(val: string): number {
  if (!val.trim()) return 0;
  const parts = val.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return 0;
  const [y, m, d] = parts;
  return Math.floor(new Date(y, m - 1, d, 23, 59, 59).getTime() / 1000);
}

export function NodeEditModal({ node, allNodes = [], onClose, onSave, onMigrated }: NodeEditModalProps) {
  const [saving, setSaving] = useState(false);
  const [migrateSourceId, setMigrateSourceId] = useState("");
  const [deleteSourceAfterMigrate, setDeleteSourceAfterMigrate] = useState(false);
  const [migrating, setMigrating] = useState(false);

  const [name, setName] = useState("");
  const [region, setRegion] = useState("");
  const [customRegionMode, setCustomRegionMode] = useState(false);
  const [geoCity, setGeoCity] = useState("");
  const [geoLat, setGeoLat] = useState("");
  const [geoLon, setGeoLon] = useState("");
  const [geoCityDirty, setGeoCityDirty] = useState(false);
  const [geoLatDirty, setGeoLatDirty] = useState(false);
  const [geoLonDirty, setGeoLonDirty] = useState(false);
  const [refreshingGeo, setRefreshingGeo] = useState(false);
  const [provider, setProvider] = useState("");
  const [sortOrder, setSortOrder] = useState("0");
  const [remark, setRemark] = useState("");

  const [group, setGroup] = useState("default");
  const [tags, setTags] = useState<string[]>([]);
  const [customTagInput, setCustomTagInput] = useState("");

  const [quotaGb, setQuotaGb] = useState("0");
  const [inUsedMb, setInUsedMb] = useState("0");
  const [outUsedMb, setOutUsedMb] = useState("0");
  const [inUsedDirty, setInUsedDirty] = useState(false);
  const [outUsedDirty, setOutUsedDirty] = useState(false);
  const [limitType, setLimitType] = useState<TrafficLimitType>("sum");
  const [resetDay, setResetDay] = useState("1");
  const [bandwidthMbps, setBandwidthMbps] = useState("0");

  const [price, setPrice] = useState("0");
  const [currency, setCurrency] = useState("CNY");
  const [billingCycle, setBillingCycle] = useState("30");
  const [expiredDate, setExpiredDate] = useState("");
  const [autoRenew, setAutoRenew] = useState(false);

  useEffect(() => {
    if (!node) return;
    setName(node.name);
    const rawRegion = (node.region || "").trim();
    const upperRegion = rawRegion.toUpperCase() === "UK" ? "GB" : rawRegion.toUpperCase();
    setRegion(rawRegion);
    setCustomRegionMode(
      Boolean(rawRegion) && upperRegion !== "LOCAL" && !PRESET_REGION_CODES.has(upperRegion),
    );
    setGeoCity(node.geo_city || "");
    setGeoLat(node.geo_lat ? String(node.geo_lat) : "");
    setGeoLon(node.geo_lon ? String(node.geo_lon) : "");
    setGeoCityDirty(false);
    setGeoLatDirty(false);
    setGeoLonDirty(false);
    setProvider(node.provider || "");
    setSortOrder(String(node.sort_order ?? 0));
    setRemark(node.remark || "");

    setGroup(node.group || "default");
    setTags(node.tags ?? []);
    setCustomTagInput("");

    setQuotaGb(
      node.traffic_limit > 0
        ? String(Math.round((node.traffic_limit / GB_BYTES) * 100) / 100)
        : "0",
    );
    const pin = node.period_in ?? 0;
    const pout = node.period_out ?? 0;
    setInUsedMb(pin > 0 ? String(Math.round((pin / MB_BYTES) * 100) / 100) : "0");
    setOutUsedMb(pout > 0 ? String(Math.round((pout / MB_BYTES) * 100) / 100) : "0");
    setInUsedDirty(false);
    setOutUsedDirty(false);
    setLimitType(node.traffic_limit_type || "sum");
    setResetDay(String(node.traffic_reset_day || 1));
    setBandwidthMbps(node.bandwidth_mbps && node.bandwidth_mbps > 0 ? String(node.bandwidth_mbps) : "0");

    setPrice(node.price && node.price > 0 ? String(node.price) : "0");
    setCurrency(node.currency || "CNY");
    setBillingCycle(String(node.billing_cycle ?? 30));
    setExpiredDate(unixToDateInput(node.expired_at));
    setAutoRenew(Boolean(node.auto_renew));
    setMigrateSourceId("");
    setDeleteSourceAfterMigrate(false);
  }, [node?.id]);

  const handleRefreshGeo = async () => {
    if (!node || refreshingGeo) return;
    setRefreshingGeo(true);
    try {
      const updated = await refreshNodeGeo(node.id);
      const nextRegion = (updated.region || "").trim();
      const upper = nextRegion.toUpperCase() === "UK" ? "GB" : nextRegion.toUpperCase();
      setRegion(nextRegion);
      setCustomRegionMode(
        Boolean(nextRegion) && upper !== "LOCAL" && !PRESET_REGION_CODES.has(upper),
      );
      setGeoCity(updated.geo_city || "");
      setGeoLat(updated.geo_lat ? String(updated.geo_lat) : "");
      setGeoLon(updated.geo_lon ? String(updated.geo_lon) : "");
      setGeoCityDirty(false);
      setGeoLatDirty(false);
      setGeoLonDirty(false);
      if (onMigrated) await onMigrated();
      toast.success(
        `已更新定位：${updated.region || "--"}${updated.geo_city ? ` · ${updated.geo_city}` : ""}`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "GeoIP 重新定位失败");
    } finally {
      setRefreshingGeo(false);
    }
  };

  const otherNodes = node ? allNodes.filter((n) => n.id !== node.id) : [];

  const handleMigrate = async () => {
    if (!node || !migrateSourceId || migrating) return;
    const src = otherNodes.find((n) => n.id === migrateSourceId);
    if (
      !window.confirm(
        `确认将旧节点「${src?.name ?? migrateSourceId}」的资产配置、月度流量账本与全部历史采样迁移合并到当前节点「${node.name}」？${deleteSourceAfterMigrate ? "迁移完成后将删除旧节点。" : ""}`,
      )
    ) {
      return;
    }
    setMigrating(true);
    try {
      const res = await migrateNodeData(node.id, {
        source_id: migrateSourceId,
        delete_source: deleteSourceAfterMigrate,
      });
      toast.success(
        `已将「${res.source_name}」的数据合并至「${res.target_name}」${res.deleted_source ? "（旧节点已移除）" : ""}`,
      );
      if (onMigrated) await onMigrated();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "节点换机迁移失败");
    } finally {
      setMigrating(false);
    }
  };

  const toggleTag = (t: string) => {
    setTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  };

  const addCustomTags = () => {
    const parts = customTagInput
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    setTags((prev) => Array.from(new Set([...prev, ...parts])));
    setCustomTagInput("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!node || !name.trim()) return;
    setSaving(true);
    try {
      const gbVal = Math.max(0, Number(quotaGb) || 0);
      const priceVal = Math.max(0, Number(price) || 0);
      const resetVal = Math.min(31, Math.max(1, Math.round(Number(resetDay) || 1)));
      const sortVal = Math.round(Number(sortOrder) || 0);
      const cycleVal = Math.max(0, Math.round(Number(billingCycle) || 0));
      const bwVal = Math.max(0, Math.round(Number(bandwidthMbps) || 0));

      const latVal = geoLat.trim() === "" ? 0 : Number(geoLat);
      const lonVal = geoLon.trim() === "" ? 0 : Number(geoLon);
      if (geoLatDirty && (Number.isNaN(latVal) || latVal < -90 || latVal > 90)) {
        toast.error("纬度必须在 -90 到 90 之间");
        return;
      }
      if (geoLonDirty && (Number.isNaN(lonVal) || lonVal < -180 || lonVal > 180)) {
        toast.error("经度必须在 -180 到 180 之间");
        return;
      }

      const patch: NodePatch = {
        name: name.trim(),
        region: region.trim(),
        ...(geoCityDirty ? { geo_city: geoCity.trim() } : {}),
        ...(geoLatDirty ? { geo_lat: latVal } : {}),
        ...(geoLonDirty ? { geo_lon: lonVal } : {}),
        provider: provider.trim(),
        remark: remark.trim(),
        sort_order: sortVal,
        group: group.trim() || "default",
        tags,
        traffic_limit: Math.round(gbVal * GB_BYTES),
        traffic_limit_type: limitType,
        traffic_reset_day: resetVal,
        bandwidth_mbps: bwVal,
        ...(inUsedDirty
          ? { traffic_in_used: Math.round(Math.max(0, Number(inUsedMb) || 0) * MB_BYTES) }
          : {}),
        ...(outUsedDirty
          ? { traffic_out_used: Math.round(Math.max(0, Number(outUsedMb) || 0) * MB_BYTES) }
          : {}),
        price: priceVal,
        currency,
        billing_cycle: cycleVal,
        expired_at: dateInputToUnix(expiredDate),
        auto_renew: autoRenew,
      };
      await onSave(node.id, patch);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={Boolean(node)}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>编辑节点配置 · {node?.name}</DialogTitle>
          <DialogDescription className="flex items-center gap-1.5 font-mono-num">
            <OsIcon os={node?.os} size="xs" />
            <span>
              {node?.ipv4 || "--"} · {node?.os} ({node?.arch})
            </span>
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-xs">
            <section className="space-y-3">
              <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                基础资产信息
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-muted-foreground">节点名称</span>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="如: HK-DMIT-Tier1"
                    className="h-8 bg-surface/60 text-xs"
                    required
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">服务商 / 厂商</span>
                  <Input
                    value={provider}
                    onChange={(e) => setProvider(e.target.value)}
                    placeholder="如: DMIT / 搬瓦工 / Oracle"
                    className="h-8 bg-surface/60 text-xs"
                  />
                </label>
                <div className="space-y-1.5">
                  <span className="text-muted-foreground">地区代号</span>
                  {(() => {
                    const trimmed = region.trim();
                    const upper = trimmed.toUpperCase() === "UK" ? "GB" : trimmed.toUpperCase();
                    const selectVal = customRegionMode
                      ? "__custom__"
                      : !trimmed || upper === "LOCAL"
                        ? "__local__"
                        : PRESET_REGION_CODES.has(upper)
                          ? upper
                          : "__custom__";
                    return (
                      <>
                        <Select
                          value={selectVal}
                          onValueChange={(val) => {
                            if (val === "__local__") {
                              setCustomRegionMode(false);
                              setRegion("LOCAL");
                            } else if (val === "__custom__") {
                              setCustomRegionMode(true);
                            } else {
                              setCustomRegionMode(false);
                              setRegion(val);
                            }
                          }}
                        >
                          <SelectTrigger size="sm" className="h-8 w-full bg-surface/60 text-xs">
                            <SelectValue placeholder="选择国家或地区" />
                          </SelectTrigger>
                          <SelectContent className="max-h-64">
                            <SelectItem value="__local__">
                              <span className="inline-flex items-center gap-2">
                                <RegionFlag region="LOCAL" size="xs" />
                                <span className="font-mono-num">LOCAL</span>
                                <span className="text-muted-foreground">默认区 / 未指定</span>
                              </span>
                            </SelectItem>
                            {PRESET_REGIONS.map((r) => (
                              <SelectItem key={r.code} value={r.code}>
                                <span className="inline-flex items-center gap-2">
                                  <RegionFlag region={r.code} size="xs" />
                                  <span className="font-mono-num font-medium">{r.code}</span>
                                  <span className="text-muted-foreground">{r.label}</span>
                                </span>
                              </SelectItem>
                            ))}
                            <SelectItem value="__custom__">
                              <span className="inline-flex items-center gap-2 text-muted-foreground">
                                <Globe2 className="size-3.5" />
                                <span>自定义地区代号...</span>
                              </span>
                            </SelectItem>
                          </SelectContent>
                        </Select>
                        {selectVal === "__custom__" && (
                          <div className="flex items-center gap-2">
                            <div className="flex h-8 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface/60">
                              <RegionFlag region={region} size="sm" />
                            </div>
                            <Input
                              value={region}
                              onChange={(e) => setRegion(e.target.value)}
                              placeholder="输入自定义地区，如: Tokyo, JP"
                              className="h-8 bg-surface/60 font-mono-num text-xs"
                            />
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
                <label className="space-y-1">
                  <span className="text-muted-foreground">排序权重（越大越靠前）</span>
                  <Input
                    type="number"
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value)}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <label className="space-y-1 sm:col-span-2">
                  <span className="text-muted-foreground">城市 (GeoIP)</span>
                  <Input
                    value={geoCity}
                    onChange={(e) => {
                      setGeoCity(e.target.value);
                      setGeoCityDirty(true);
                    }}
                    placeholder="如: Los Angeles / Tokyo"
                    className="h-8 bg-surface/60 text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">纬度 (Lat)</span>
                  <Input
                    type="number"
                    step="any"
                    min="-90"
                    max="90"
                    value={geoLat}
                    onChange={(e) => {
                      setGeoLat(e.target.value);
                      setGeoLatDirty(true);
                    }}
                    placeholder="34.0522"
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-muted-foreground">经度 (Lon)</span>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={refreshingGeo || (!node?.ipv4 && !node?.ipv6)}
                      onClick={() => void handleRefreshGeo()}
                      className="h-5 px-1.5 text-[11px] text-primary hover:bg-primary/10"
                    >
                      <RefreshCw className={`size-3 ${refreshingGeo ? "animate-spin" : ""}`} />
                      {refreshingGeo ? "定位中" : "重新定位"}
                    </Button>
                  </div>
                  <Input
                    type="number"
                    step="any"
                    min="-180"
                    max="180"
                    value={geoLon}
                    onChange={(e) => {
                      setGeoLon(e.target.value);
                      setGeoLonDirty(true);
                    }}
                    placeholder="-118.2437"
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-muted-foreground">备注（仅管理后台可见）</span>
                <Input
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                  placeholder="可记录线路特点、账号邮箱或工单说明"
                  className="h-8 bg-surface/60 text-xs"
                />
              </label>
            </section>

            <section className="space-y-3 border-t border-border-subtle pt-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                <Globe2 className="size-3.5 text-primary" />
                <span>分组（按地区预设或自定义）</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_GROUPS.map((g) => (
                  <Button
                    key={g}
                    type="button"
                    size="xs"
                    variant={group === g ? "default" : "outline"}
                    onClick={() => setGroup(g)}
                    className="h-7 px-2.5 text-xs"
                  >
                    {g}
                  </Button>
                ))}
                <Input
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                  placeholder="自定义分组"
                  className="h-7 w-32 bg-surface/60 text-xs"
                />
              </div>

              <div className="flex items-center gap-1.5 pt-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                <Tag className="size-3.5 text-primary" />
                <span>标签（IP 属性 / 线路 / 用途预设）</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_TAGS.map((t) => {
                  const active = tags.includes(t);
                  return (
                    <Button
                      key={t}
                      type="button"
                      size="xs"
                      variant={active ? "default" : "outline"}
                      onClick={() => toggleTag(t)}
                      className="h-6 px-2 text-xs"
                    >
                      {active ? "✓ " : ""}
                      {t}
                    </Button>
                  );
                })}
              </div>

              {tags.filter((t) => !PRESET_TAGS.includes(t as (typeof PRESET_TAGS)[number])).length >
                0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">已选自定义:</span>
                  {tags
                    .filter((t) => !PRESET_TAGS.includes(t as (typeof PRESET_TAGS)[number]))
                    .map((t) => (
                      <Badge
                        key={t}
                        variant="secondary"
                        className="cursor-pointer gap-1 rounded-sm bg-primary/10 text-xs text-primary"
                        onClick={() => toggleTag(t)}
                      >
                        #{t} ×
                      </Badge>
                    ))}
                </div>
              )}

              <div className="flex items-center gap-2">
                <Input
                  value={customTagInput}
                  onChange={(e) => setCustomTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addCustomTags();
                    }
                  }}
                  placeholder="输入自定义标签（逗号分隔，回车添加）"
                  className="h-8 flex-1 bg-surface/60 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={addCustomTags}
                  className="h-8 text-xs"
                >
                  <Plus className="size-3.5" />
                  添加
                </Button>
              </div>
            </section>

            <section className="space-y-3 border-t border-border-subtle pt-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  <Network className="size-3.5 text-primary" />
                  <span>总流量配额与分向校准</span>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setInUsedMb("0");
                    setOutUsedMb("0");
                    setInUsedDirty(true);
                    setOutUsedDirty(true);
                  }}
                  className="h-6 px-2 text-xs text-muted-foreground hover:text-primary"
                >
                  归零重算
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-muted-foreground">月流量总额 (GB, 0=不限)</span>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={quotaGb}
                    onChange={(e) => setQuotaGb(e.target.value)}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">计费方式（单向/双向）</span>
                  <Select
                    value={limitType}
                    onValueChange={(v) => setLimitType(v as TrafficLimitType)}
                  >
                    <SelectTrigger size="sm" className="w-full bg-surface/60 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="sum">双向累计 (入站 + 出站)</SelectItem>
                      <SelectItem value="up">单向仅出站 (仅上行)</SelectItem>
                      <SelectItem value="down">单向仅入站 (仅下行)</SelectItem>
                      <SelectItem value="max">单向取大 max(入站,出站)</SelectItem>
                      <SelectItem value="min">单向取小 min(入站,出站)</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">已用入站校准 (MB, ↓ 下行)</span>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={inUsedMb}
                    onChange={(e) => {
                      setInUsedMb(e.target.value);
                      setInUsedDirty(true);
                    }}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">已用出站校准 (MB, ↑ 上行)</span>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={outUsedMb}
                    onChange={(e) => {
                      setOutUsedMb(e.target.value);
                      setOutUsedDirty(true);
                    }}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">每月重置日 (1-31)</span>
                  <Input
                    type="number"
                    min="1"
                    max="31"
                    value={resetDay}
                    onChange={(e) => setResetDay(e.target.value)}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
                <div className="flex items-end pb-1.5 font-mono-num text-xs text-muted-foreground">
                  {(() => {
                    const inV = Math.max(0, Number(inUsedMb) || 0);
                    const outV = Math.max(0, Number(outUsedMb) || 0);
                    const eff =
                      limitType === "up"
                        ? outV
                        : limitType === "down"
                          ? inV
                          : limitType === "max"
                            ? Math.max(inV, outV)
                            : limitType === "min"
                              ? Math.min(inV, outV)
                              : inV + outV;
                    return (
                      <span>
                        合计 {Math.round((inV + outV) * 100) / 100} MB · 计费口径{" "}
                        <strong className="text-foreground">
                          {Math.round(eff * 100) / 100} MB
                        </strong>
                      </span>
                    );
                  })()}
                </div>
                <label className="space-y-1 sm:col-span-2">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">端口带宽 (Mbps, 0=不限)</span>
                    {formatBandwidth(Number(bandwidthMbps)) && (
                      <span className="font-mono-num text-[11px] text-primary">
                        {formatBandwidth(Number(bandwidthMbps))}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Input
                      type="number"
                      min="0"
                      step="1"
                      value={bandwidthMbps}
                      onChange={(e) => setBandwidthMbps(e.target.value)}
                      className="h-8 min-w-[120px] flex-1 bg-surface/60 font-mono-num text-xs"
                    />
                    {([
                      [100, "100M"],
                      [500, "500M"],
                      [1000, "1G"],
                      [2500, "2.5G"],
                      [10000, "10G"],
                    ] as const).map(([val, lbl]) => (
                      <Button
                        key={val}
                        type="button"
                        size="xs"
                        variant={Number(bandwidthMbps) === val ? "default" : "outline"}
                        onClick={() => setBandwidthMbps(String(val))}
                        className="h-8 px-2 font-mono-num text-xs"
                      >
                        {lbl}
                      </Button>
                    ))}
                  </div>
                </label>
              </div>
            </section>

            <section className="space-y-3 border-t border-border-subtle pt-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                <Coins className="size-3.5 text-primary" />
                <span>费用、到期时间与自动续费</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <label className="space-y-1">
                  <span className="text-muted-foreground">币种</span>
                  <Select value={currency} onValueChange={setCurrency}>
                    <SelectTrigger size="sm" className="w-full bg-surface/60 font-mono-num text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="CNY">CNY (¥)</SelectItem>
                      <SelectItem value="USD">USD ($)</SelectItem>
                      <SelectItem value="EUR">EUR (€)</SelectItem>
                      <SelectItem value="HKD">HKD (HK$)</SelectItem>
                      <SelectItem value="JPY">JPY (¥)</SelectItem>
                      <SelectItem value="GBP">GBP (£)</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">费用金额</span>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">计费周期</span>
                  <Select value={billingCycle} onValueChange={setBillingCycle}>
                    <SelectTrigger size="sm" className="w-full bg-surface/60 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="30">月付 (30天)</SelectItem>
                      <SelectItem value="90">季付 (90天)</SelectItem>
                      <SelectItem value="180">半年付 (180天)</SelectItem>
                      <SelectItem value="365">年付 (365天)</SelectItem>
                      <SelectItem value="730">两年付 (730天)</SelectItem>
                      <SelectItem value="1095">三年付 (1095天)</SelectItem>
                      <SelectItem value="0">一次性 / 不计周期</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
                <label className="space-y-1">
                  <span className="flex items-center gap-1 text-muted-foreground">
                    <CalendarClock className="size-3" />
                    到期日期
                  </span>
                  <Input
                    type="date"
                    value={expiredDate}
                    onChange={(e) => setExpiredDate(e.target.value)}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between rounded-md border border-border bg-surface/50 px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <RefreshCw className="size-3.5 text-primary" />
                  <div>
                    <div className="font-medium text-foreground">自动续费</div>
                    <div className="text-xs text-muted-foreground">
                      标记该实例已开启自动续费，避免到期提醒误报
                    </div>
                  </div>
                </div>
                <Switch checked={autoRenew} onCheckedChange={setAutoRenew} />
              </div>
            </section>

            {otherNodes.length > 0 && (
              <section className="space-y-3 border-t border-border-subtle pt-4">
                <details className="rounded-md border border-border bg-surface/40 p-3">
                  <summary className="flex cursor-pointer items-center gap-1.5 font-semibold text-foreground">
                    <ArrowLeftRight className="size-3.5 text-primary" />
                    <span>换机迁移（从旧节点继承资产、流量账本与历史数据）</span>
                  </summary>
                  <div className="mt-3 space-y-3">
                    <p className="text-xs text-muted-foreground">
                      重装系统或更换机器后，可将旧节点的分组、标签、账单、流量配额账本及全部时序历史记录无缝迁移到当前节点。
                    </p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        <Select value={migrateSourceId} onValueChange={setMigrateSourceId}>
                          <SelectTrigger size="sm" className="h-8 w-full bg-card text-xs">
                            <SelectValue placeholder="选择要继承数据的旧节点..." />
                          </SelectTrigger>
                          <SelectContent>
                            {otherNodes.map((n) => (
                              <SelectItem key={n.id} value={n.id}>
                                {n.name} ({n.ipv4 || n.region || "无IP"})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!migrateSourceId || migrating}
                        onClick={() => void handleMigrate()}
                        className="h-8 border-warning/40 text-xs text-warning hover:bg-warning/10"
                      >
                        {migrating ? "迁移中..." : "执行换机迁移"}
                      </Button>
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                      <Checkbox
                        checked={deleteSourceAfterMigrate}
                        onCheckedChange={(v) => setDeleteSourceAfterMigrate(Boolean(v))}
                      />
                      <span>迁移完成后自动删除旧节点记录</span>
                    </label>
                  </div>
                </details>
              </section>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={saving}
              className="bg-primary text-on-primary hover:bg-primary-hover"
            >
              {saving ? "保存中..." : "保存配置"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
