import type { RefObject } from "react";
import { Globe2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormField, FormInputField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PRESET_REGIONS, RegionFlag } from "../RegionFlag";

export const PRESET_REGION_CODES = new Set<string>(PRESET_REGIONS.map((r) => r.code));

interface NodeBasicSectionProps {
  name: string;
  onNameChange: (v: string) => void;
  nameError?: string | null;
  nameRef?: RefObject<HTMLInputElement | null>;
  provider: string;
  onProviderChange: (v: string) => void;
  region: string;
  onRegionChange: (v: string) => void;
  customRegionMode: boolean;
  onCustomRegionModeChange: (v: boolean) => void;
  sortOrder: string;
  onSortOrderChange: (v: string) => void;
  geoCity: string;
  onGeoCityChange: (v: string) => void;
  geoLat: string;
  onGeoLatChange: (v: string) => void;
  geoLatError?: string | null;
  geoLatRef?: RefObject<HTMLInputElement | null>;
  geoLon: string;
  onGeoLonChange: (v: string) => void;
  geoLonError?: string | null;
  geoLonRef?: RefObject<HTMLInputElement | null>;
  submitErrorId?: string;
  remark: string;
  onRemarkChange: (v: string) => void;
  refreshingGeo: boolean;
  canRefreshGeo: boolean;
  onRefreshGeo: () => void;
}

export function NodeBasicSection({
  name,
  onNameChange,
  nameError,
  nameRef,
  provider,
  onProviderChange,
  region,
  onRegionChange,
  customRegionMode,
  onCustomRegionModeChange,
  sortOrder,
  onSortOrderChange,
  geoCity,
  onGeoCityChange,
  geoLat,
  onGeoLatChange,
  geoLatError,
  geoLatRef,
  geoLon,
  onGeoLonChange,
  geoLonError,
  geoLonRef,
  submitErrorId,
  remark,
  onRemarkChange,
  refreshingGeo,
  canRefreshGeo,
  onRefreshGeo,
}: NodeBasicSectionProps) {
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
    <section className="space-y-3">
      <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
        基础资产信息
      </h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormInputField
          id="node-basic-name"
          ref={nameRef}
          containerClassName="space-y-1"
          label="节点名称"
          labelClassName="font-normal"
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="如: HK-DMIT-Tier1"
          error={nameError}
          aria-describedby={submitErrorId}
          className="h-8 bg-surface/60 text-xs"
          required
        />
        <FormInputField
          containerClassName="space-y-1"
          label="服务商 / 厂商"
          labelClassName="font-normal"
          value={provider}
          onChange={(e) => onProviderChange(e.target.value)}
          placeholder="如: DMIT / 搬瓦工 / Oracle"
          className="h-8 bg-surface/60 text-xs"
        />
        <FormField
          label="地区代号"
          labelClassName="font-normal"
          className="space-y-1.5"
        >
          {(field) => (
            <>
              <Select
                value={selectVal}
                onValueChange={(val) => {
                  if (val === "__local__") {
                    onCustomRegionModeChange(false);
                    onRegionChange("LOCAL");
                  } else if (val === "__custom__") {
                    onCustomRegionModeChange(true);
                  } else {
                    onCustomRegionModeChange(false);
                    onRegionChange(val);
                  }
                }}
              >
                <SelectTrigger id={field.id} size="sm" className="h-8 w-full bg-surface/60 text-xs">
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
                    aria-label="自定义地区"
                    value={region}
                    onChange={(e) => onRegionChange(e.target.value)}
                    placeholder="输入自定义地区，如: Tokyo, JP"
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </div>
              )}
            </>
          )}
        </FormField>
        <FormInputField
          containerClassName="space-y-1"
          label="排序权重（越大越靠前）"
          labelClassName="font-normal"
          type="number"
          value={sortOrder}
          onChange={(e) => onSortOrderChange(e.target.value)}
          className="h-8 bg-surface/60 font-mono-num text-xs"
        />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <FormInputField
          containerClassName="space-y-1 sm:col-span-2"
          label="城市 (GeoIP)"
          labelClassName="font-normal"
          value={geoCity}
          onChange={(e) => onGeoCityChange(e.target.value)}
          placeholder="如: Los Angeles / Tokyo"
          className="h-8 bg-surface/60 text-xs"
        />
        <FormInputField
          id="node-basic-geo-lat"
          ref={geoLatRef}
          containerClassName="space-y-1"
          label="纬度 (Lat)"
          labelClassName="font-normal"
          type="number"
          step="any"
          min="-90"
          max="90"
          value={geoLat}
          onChange={(e) => onGeoLatChange(e.target.value)}
          placeholder="34.0522"
          error={geoLatError}
          aria-describedby={submitErrorId}
          className="h-8 bg-surface/60 font-mono-num text-xs"
        />
        <FormInputField
          id="node-basic-geo-lon"
          ref={geoLonRef}
          containerClassName="space-y-1"
          label="经度 (Lon)"
          labelClassName="font-normal"
          labelExtra={
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={refreshingGeo || !canRefreshGeo}
              onClick={onRefreshGeo}
              className="px-1.5 text-[11px] text-primary hover:bg-primary/10"
            >
              <RefreshCw className={`size-3 ${refreshingGeo ? "animate-spin" : ""}`} />
              {refreshingGeo ? "定位中" : "重新定位"}
            </Button>
          }
          type="number"
          step="any"
          min="-180"
          max="180"
          value={geoLon}
          onChange={(e) => onGeoLonChange(e.target.value)}
          placeholder="-118.2437"
          error={geoLonError}
          aria-describedby={submitErrorId}
          className="h-8 bg-surface/60 font-mono-num text-xs"
        />
      </div>
      <FormInputField
        containerClassName="space-y-1"
        label="备注（仅管理后台可见）"
        labelClassName="font-normal"
        value={remark}
        onChange={(e) => onRemarkChange(e.target.value)}
        placeholder="可记录线路特点、账号邮箱或工单说明"
        className="h-8 bg-surface/60 text-xs"
      />
    </section>
  );
}
