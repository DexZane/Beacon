import { useEffect, useState } from "react";
import { CalendarClock, Coins, Globe2, Network, Plus, RefreshCw, Tag, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { NodeItem, NodePatch, TrafficLimitType } from "../types/contract";
import { PRESET_GROUPS, PRESET_TAGS } from "../utils/format";

interface NodeEditModalProps {
  node: NodeItem | null;
  onClose: () => void;
  onSave: (nodeId: string, patch: NodePatch) => Promise<void>;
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

export function NodeEditModal({ node, onClose, onSave }: NodeEditModalProps) {
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState("");
  const [region, setRegion] = useState("");
  const [provider, setProvider] = useState("");
  const [sortOrder, setSortOrder] = useState("0");
  const [remark, setRemark] = useState("");

  const [group, setGroup] = useState("default");
  const [tags, setTags] = useState<string[]>([]);
  const [customTagInput, setCustomTagInput] = useState("");

  const [quotaGb, setQuotaGb] = useState("0");
  const [usedMb, setUsedMb] = useState("0");
  const [usedMbDirty, setUsedMbDirty] = useState(false);
  const [limitType, setLimitType] = useState<TrafficLimitType>("sum");
  const [resetDay, setResetDay] = useState("1");

  const [price, setPrice] = useState("0");
  const [currency, setCurrency] = useState("CNY");
  const [billingCycle, setBillingCycle] = useState("30");
  const [expiredDate, setExpiredDate] = useState("");
  const [autoRenew, setAutoRenew] = useState(false);

  useEffect(() => {
    if (!node) return;
    setName(node.name);
    setRegion(node.region || "");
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
    setUsedMb(
      node.quota_used > 0
        ? String(Math.round((node.quota_used / MB_BYTES) * 100) / 100)
        : "0",
    );
    setUsedMbDirty(false);
    setLimitType(node.traffic_limit_type || "sum");
    setResetDay(String(node.traffic_reset_day || 1));

    setPrice(node.price && node.price > 0 ? String(node.price) : "0");
    setCurrency(node.currency || "CNY");
    setBillingCycle(String(node.billing_cycle ?? 30));
    setExpiredDate(unixToDateInput(node.expired_at));
    setAutoRenew(Boolean(node.auto_renew));
  }, [node?.id]);

  useEffect(() => {
    if (!node) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [node, saving, onClose]);

  if (!node) return null;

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
    if (!name.trim()) return;
    setSaving(true);
    try {
      const gbVal = Math.max(0, Number(quotaGb) || 0);
      const priceVal = Math.max(0, Number(price) || 0);
      const resetVal = Math.min(28, Math.max(1, Math.round(Number(resetDay) || 1)));
      const sortVal = Math.round(Number(sortOrder) || 0);
      const cycleVal = Math.max(0, Math.round(Number(billingCycle) || 0));

      const patch: NodePatch = {
        name: name.trim(),
        region: region.trim(),
        provider: provider.trim(),
        remark: remark.trim(),
        sort_order: sortVal,
        group: group.trim() || "default",
        tags,
        traffic_limit: Math.round(gbVal * GB_BYTES),
        traffic_limit_type: limitType,
        traffic_reset_day: resetVal,
        ...(usedMbDirty
          ? { traffic_used: Math.round(Math.max(0, Number(usedMb) || 0) * MB_BYTES) }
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
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={() => !saving && onClose()}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <div>
            <h2 className="text-base font-bold tracking-tight">
              编辑节点配置 · {node.name}
            </h2>
            <p className="mt-0.5 font-mono-num text-xs text-text-secondary">
              {node.ipv4 || "--"} · {node.os} ({node.arch})
            </p>
          </div>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={saving}
            onClick={onClose}
            aria-label="关闭编辑弹窗"
          >
            <X className="size-4" />
          </Button>
        </div>

        {/* 表单主体 */}
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5 text-xs">
            {/* 1. 基础信息 */}
            <section className="space-y-3">
              <h3 className="text-[11px] font-semibold tracking-wider text-text-muted uppercase">
                基础资产信息
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-text-secondary">节点名称</span>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="如: HK-DMIT-Tier1"
                    className="h-8 bg-surface text-xs shadow-none"
                    required
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-text-secondary">服务商 / 厂商</span>
                  <Input
                    value={provider}
                    onChange={(e) => setProvider(e.target.value)}
                    placeholder="如: DMIT / 搬瓦工 / Oracle"
                    className="h-8 bg-surface text-xs shadow-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-text-secondary">地区代号</span>
                  <Input
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                    placeholder="如: HK / JP / US / SG"
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-text-secondary">排序权重（越大越靠前）</span>
                  <Input
                    type="number"
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value)}
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-text-secondary">备注（仅管理后台可见）</span>
                <Input
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                  placeholder="可记录线路特点、账号邮箱或工单说明"
                  className="h-8 bg-surface text-xs shadow-none"
                />
              </label>
            </section>

            {/* 2. 分组与标签 */}
            <section className="space-y-3 border-t border-border-subtle pt-4">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-text-muted uppercase">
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
                  className="h-7 w-32 bg-surface text-xs shadow-none"
                />
              </div>

              <div className="flex items-center gap-1.5 pt-1 text-[11px] font-semibold tracking-wider text-text-muted uppercase">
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
                      className="h-6 px-2 text-[11px]"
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
                  <span className="text-[11px] text-text-muted">已选自定义:</span>
                  {tags
                    .filter((t) => !PRESET_TAGS.includes(t as (typeof PRESET_TAGS)[number]))
                    .map((t) => (
                      <Badge
                        key={t}
                        variant="secondary"
                        className="cursor-pointer gap-1 rounded-sm bg-primary/10 text-[11px] text-primary"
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
                  className="h-8 flex-1 bg-surface text-xs shadow-none"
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

            {/* 3. 流量配额 */}
            <section className="space-y-3 border-t border-border-subtle pt-4">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-text-muted uppercase">
                <Network className="size-3.5 text-primary" />
                <span>总流量配额与统计口径</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-text-secondary">月流量总额 (GB, 0=不限)</span>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={quotaGb}
                    onChange={(e) => setQuotaGb(e.target.value)}
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-text-secondary">当前已用校准 (MB, 对齐面板)</span>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={usedMb}
                    onChange={(e) => {
                      setUsedMb(e.target.value);
                      setUsedMbDirty(true);
                    }}
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-text-secondary">计费方式（单向/双向）</span>
                  <Select
                    value={limitType}
                    onValueChange={(v) => setLimitType(v as TrafficLimitType)}
                  >
                    <SelectTrigger size="sm" className="w-full bg-surface text-xs shadow-none">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="sum">双向累计 (上行 + 下行)</SelectItem>
                      <SelectItem value="up">单向仅出站 (仅上行)</SelectItem>
                      <SelectItem value="down">单向仅入站 (仅下行)</SelectItem>
                      <SelectItem value="max">单向取大 max(上行,下行)</SelectItem>
                      <SelectItem value="min">单向取小 min(上行,下行)</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
                <label className="space-y-1">
                  <span className="text-text-secondary">每月重置日 (1-28)</span>
                  <Input
                    type="number"
                    min="1"
                    max="28"
                    value={resetDay}
                    onChange={(e) => setResetDay(e.target.value)}
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
              </div>
            </section>

            {/* 4. 费用与到期续费 */}
            <section className="space-y-3 border-t border-border-subtle pt-4">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-text-muted uppercase">
                <Coins className="size-3.5 text-primary" />
                <span>费用、到期时间与自动续费</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <label className="space-y-1">
                  <span className="text-text-secondary">币种</span>
                  <Select value={currency} onValueChange={setCurrency}>
                    <SelectTrigger size="sm" className="w-full bg-surface font-mono-num text-xs shadow-none">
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
                  <span className="text-text-secondary">费用金额</span>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-text-secondary">计费周期</span>
                  <Select value={billingCycle} onValueChange={setBillingCycle}>
                    <SelectTrigger size="sm" className="w-full bg-surface text-xs shadow-none">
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
                  <span className="flex items-center gap-1 text-text-secondary">
                    <CalendarClock className="size-3" />
                    到期日期
                  </span>
                  <Input
                    type="date"
                    value={expiredDate}
                    onChange={(e) => setExpiredDate(e.target.value)}
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between rounded-md border border-border bg-surface px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <RefreshCw className="size-3.5 text-primary" />
                  <div>
                    <div className="font-medium text-foreground">自动续费</div>
                    <div className="text-[11px] text-text-secondary">
                      标记该实例已开启自动续费，避免到期提醒误报
                    </div>
                  </div>
                </div>
                <Switch checked={autoRenew} onCheckedChange={setAutoRenew} />
              </div>
            </section>
          </div>

          {/* 底部操作栏 */}
          <div className="flex items-center justify-end gap-2 border-t border-border bg-surface/60 px-6 py-3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? "保存中..." : "保存配置"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
