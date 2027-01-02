import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LangRegion } from "@/components/ui/lang-region";
import { migrateNodeData, refreshNodeGeo } from "../api/client";
import {
  getTelemetryNodeById,
  useNodeMetaById,
  useNodesMeta,
  type NodeDrawerMeta,
  type NodeMetaItem,
} from "../stores/telemetryStore";
import type { NodeItem, NodePatch, TrafficLimitType } from "../types/contract";
import {
  convertTrafficValue,
  selectInitialTrafficUnit,
  trafficValueToBytes,
  type TrafficUnit,
} from "../utils/trafficUnit";
import { NodeBasicSection, PRESET_REGION_CODES } from "./node-edit/NodeBasicSection";
import { NodeBillingSection } from "./node-edit/NodeBillingSection";
import { NodeGroupTagsSection } from "./node-edit/NodeGroupTagsSection";
import { NodeMigrateSection } from "./node-edit/NodeMigrateSection";
import { NodeTrafficSection } from "./node-edit/NodeTrafficSection";
import { OsIcon } from "./OsIcon";

interface NodeEditModalProps {
  nodeId?: string | null;
  node?: NodeItem | null;
  allNodes?: readonly NodeMetaItem[];
  onClose: () => void;
  onSave: (nodeId: string, patch: NodePatch) => Promise<void>;
  onMigrated?: () => Promise<void>;
}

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

export function NodeEditModal({
  nodeId = null,
  node: nodeProp,
  allNodes: allNodesProp,
  onClose,
  onSave,
  onMigrated,
}: NodeEditModalProps) {
  const storeNode = useNodeMetaById(nodeId);
  const storeAllNodes = useNodesMeta();
  const node: NodeItem | NodeDrawerMeta | null =
    nodeProp !== undefined ? nodeProp : storeNode;
  const allNodes = allNodesProp ?? storeAllNodes;
  const [saving, setSaving] = useState(false);
  const [migrateSourceId, setMigrateSourceId] = useState("");
  const [deleteSourceAfterMigrate, setDeleteSourceAfterMigrate] = useState(false);
  const [confirmMigrateOpen, setConfirmMigrateOpen] = useState(false);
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

  const [quotaValue, setQuotaValue] = useState("0");
  const [quotaUnit, setQuotaUnit] = useState<TrafficUnit>("GB");
  const [inUsedValue, setInUsedValue] = useState("0");
  const [inUsedUnit, setInUsedUnit] = useState<TrafficUnit>("MB");
  const [outUsedValue, setOutUsedValue] = useState("0");
  const [outUsedUnit, setOutUsedUnit] = useState<TrafficUnit>("MB");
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

  const [nameError, setNameError] = useState<string | null>(null);
  const [geoLatError, setGeoLatError] = useState<string | null>(null);
  const [geoLonError, setGeoLonError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const geoLatRef = useRef<HTMLInputElement>(null);
  const geoLonRef = useRef<HTMLInputElement>(null);
  const submitErrorId = "node-edit-server-error";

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

    const initialQuota = selectInitialTrafficUnit(node.traffic_limit, "GB");
    setQuotaValue(initialQuota.value);
    setQuotaUnit(initialQuota.unit);
    const usageSource =
      nodeProp !== undefined ? nodeProp : getTelemetryNodeById(node.id);
    const pin = usageSource?.period_in ?? 0;
    const pout = usageSource?.period_out ?? 0;
    const initialInUsed = selectInitialTrafficUnit(pin, "MB");
    const initialOutUsed = selectInitialTrafficUnit(pout, "MB");
    setInUsedValue(initialInUsed.value);
    setInUsedUnit(initialInUsed.unit);
    setOutUsedValue(initialOutUsed.value);
    setOutUsedUnit(initialOutUsed.unit);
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
    setConfirmMigrateOpen(false);
    setNameError(null);
    setGeoLatError(null);
    setGeoLonError(null);
    setSubmitError(null);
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

  const otherNodes = useMemo(
    () => (node ? allNodes.filter((n) => n.id !== node.id) : []),
    [allNodes, node?.id],
  );
  const migrateSourceNode = useMemo(
    () => otherNodes.find((n) => n.id === migrateSourceId),
    [otherNodes, migrateSourceId],
  );

  const requestMigrate = () => {
    if (!node || !migrateSourceId || migrating) return;
    setConfirmMigrateOpen(true);
  };

  const handleConfirmMigrate = async () => {
    if (!node || !migrateSourceId || migrating) return;
    setMigrating(true);
    try {
      const res = await migrateNodeData(node.id, {
        source_id: migrateSourceId,
        delete_source: deleteSourceAfterMigrate,
      });
      setConfirmMigrateOpen(false);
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
    if (!node) return;
    setSubmitError(null);

    const nextNameErr = !name.trim() ? "请输入节点名称" : null;
    const latVal = geoLat.trim() === "" ? 0 : Number(geoLat);
    const lonVal = geoLon.trim() === "" ? 0 : Number(geoLon);
    const nextLatErr =
      (geoLatDirty || geoLat.trim() !== "") &&
      (Number.isNaN(latVal) || latVal < -90 || latVal > 90)
        ? "纬度必须在 -90 到 90 之间"
        : null;
    const nextLonErr =
      (geoLonDirty || geoLon.trim() !== "") &&
      (Number.isNaN(lonVal) || lonVal < -180 || lonVal > 180)
        ? "经度必须在 -180 到 180 之间"
        : null;

    setNameError(nextNameErr);
    setGeoLatError(nextLatErr);
    setGeoLonError(nextLonErr);

    if (nextNameErr || nextLatErr || nextLonErr) {
      if (nextNameErr) {
        nameRef.current?.focus();
      } else if (nextLatErr) {
        geoLatRef.current?.focus();
      } else {
        geoLonRef.current?.focus();
      }
      return;
    }

    setSaving(true);
    try {
      const priceVal = Math.max(0, Number(price) || 0);
      const resetVal = Math.min(31, Math.max(1, Math.round(Number(resetDay) || 1)));
      const sortVal = Math.round(Number(sortOrder) || 0);
      const cycleVal = Math.max(0, Math.round(Number(billingCycle) || 0));
      const bwVal = Math.max(0, Math.round(Number(bandwidthMbps) || 0));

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
        traffic_limit: trafficValueToBytes(quotaValue, quotaUnit),
        traffic_limit_type: limitType,
        traffic_reset_day: resetVal,
        bandwidth_mbps: bwVal,
        ...(inUsedDirty
          ? { traffic_in_used: trafficValueToBytes(inUsedValue, inUsedUnit) }
          : {}),
        ...(outUsedDirty
          ? { traffic_out_used: trafficValueToBytes(outUsedValue, outUsedUnit) }
          : {}),
        price: priceVal,
        currency,
        billing_cycle: cycleVal,
        expired_at: dateInputToUnix(expiredDate),
        auto_renew: autoRenew,
      };
      await onSave(node.id, patch);
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "保存节点配置失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog
        open={Boolean(node)}
        onOpenChange={(open) => {
          if (!open && !saving && !migrating) onClose();
        }}
      >
      <LangRegion lang="zh-CN" asChild>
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

        <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4 text-xs sm:px-5">
            <NodeBasicSection
              name={name}
              onNameChange={(v) => {
                setName(v);
                if (nameError) setNameError(null);
                if (submitError) setSubmitError(null);
              }}
              nameError={nameError}
              nameRef={nameRef}
              provider={provider}
              onProviderChange={setProvider}
              region={region}
              onRegionChange={setRegion}
              customRegionMode={customRegionMode}
              onCustomRegionModeChange={setCustomRegionMode}
              sortOrder={sortOrder}
              onSortOrderChange={setSortOrder}
              geoCity={geoCity}
              onGeoCityChange={(v) => {
                setGeoCity(v);
                setGeoCityDirty(true);
              }}
              geoLat={geoLat}
              onGeoLatChange={(v) => {
                setGeoLat(v);
                setGeoLatDirty(true);
                if (geoLatError) setGeoLatError(null);
                if (submitError) setSubmitError(null);
              }}
              geoLatError={geoLatError}
              geoLatRef={geoLatRef}
              geoLon={geoLon}
              onGeoLonChange={(v) => {
                setGeoLon(v);
                setGeoLonDirty(true);
                if (geoLonError) setGeoLonError(null);
                if (submitError) setSubmitError(null);
              }}
              geoLonError={geoLonError}
              geoLonRef={geoLonRef}
              submitErrorId={submitError ? submitErrorId : undefined}
              remark={remark}
              onRemarkChange={setRemark}
              refreshingGeo={refreshingGeo}
              canRefreshGeo={Boolean(node?.ipv4 || node?.ipv6)}
              onRefreshGeo={() => void handleRefreshGeo()}
            />

            <NodeGroupTagsSection
              group={group}
              onGroupChange={setGroup}
              tags={tags}
              onToggleTag={toggleTag}
              customTagInput={customTagInput}
              onCustomTagInputChange={setCustomTagInput}
              onAddCustomTags={addCustomTags}
            />

            <NodeTrafficSection
              quotaValue={quotaValue}
              onQuotaValueChange={setQuotaValue}
              quotaUnit={quotaUnit}
              onQuotaUnitChange={(nextUnit) => {
                setQuotaValue((prev) => convertTrafficValue(prev, quotaUnit, nextUnit));
                setQuotaUnit(nextUnit);
              }}
              limitType={limitType}
              onLimitTypeChange={setLimitType}
              inUsedValue={inUsedValue}
              onInUsedValueChange={(v) => {
                setInUsedValue(v);
                setInUsedDirty(true);
              }}
              inUsedUnit={inUsedUnit}
              onInUsedUnitChange={(nextUnit) => {
                setInUsedValue((prev) => convertTrafficValue(prev, inUsedUnit, nextUnit));
                setInUsedUnit(nextUnit);
              }}
              outUsedValue={outUsedValue}
              onOutUsedValueChange={(v) => {
                setOutUsedValue(v);
                setOutUsedDirty(true);
              }}
              outUsedUnit={outUsedUnit}
              onOutUsedUnitChange={(nextUnit) => {
                setOutUsedValue((prev) => convertTrafficValue(prev, outUsedUnit, nextUnit));
                setOutUsedUnit(nextUnit);
              }}
              resetDay={resetDay}
              onResetDayChange={setResetDay}
              bandwidthMbps={bandwidthMbps}
              onBandwidthMbpsChange={setBandwidthMbps}
              onResetUsage={() => {
                setInUsedValue("0");
                setOutUsedValue("0");
                setInUsedDirty(true);
                setOutUsedDirty(true);
              }}
            />

            <NodeBillingSection
              currency={currency}
              onCurrencyChange={setCurrency}
              price={price}
              onPriceChange={setPrice}
              billingCycle={billingCycle}
              onBillingCycleChange={setBillingCycle}
              expiredDate={expiredDate}
              onExpiredDateChange={setExpiredDate}
              autoRenew={autoRenew}
              onAutoRenewChange={setAutoRenew}
            />

            <NodeMigrateSection
              otherNodes={otherNodes}
              migrateSourceId={migrateSourceId}
              onMigrateSourceIdChange={setMigrateSourceId}
              deleteSourceAfterMigrate={deleteSourceAfterMigrate}
              onDeleteSourceAfterMigrateChange={setDeleteSourceAfterMigrate}
              migrating={migrating}
              onMigrate={requestMigrate}
            />

            {submitError && (
              <Alert
                id={submitErrorId}
                variant="destructive"
                role="alert"
                className="rounded-md border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
              >
                <AlertDescription className="text-xs text-error">
                  {submitError}
                </AlertDescription>
              </Alert>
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
      </LangRegion>
    </Dialog>
      <ConfirmDialog
        open={confirmMigrateOpen}
        onOpenChange={(open) => {
          if (!open && !migrating) setConfirmMigrateOpen(false);
        }}
        title="确认迁移并合并旧节点数据"
        description={`确认将旧节点「${migrateSourceNode?.name ?? migrateSourceId}」的资产配置、月度流量账本与全部历史采样迁移合并到当前节点「${node?.name ?? ""}」？${deleteSourceAfterMigrate ? "迁移完成后将删除旧节点。" : ""}`}
        confirmLabel={migrating ? "正在迁移..." : "确认迁移并合并"}
        destructive={deleteSourceAfterMigrate}
        onConfirm={handleConfirmMigrate}
      />
    </>
  );
}
