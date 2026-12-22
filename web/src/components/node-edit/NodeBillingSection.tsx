import { CalendarClock, Coins, RefreshCw } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

interface NodeBillingSectionProps {
  currency: string;
  onCurrencyChange: (v: string) => void;
  price: string;
  onPriceChange: (v: string) => void;
  billingCycle: string;
  onBillingCycleChange: (v: string) => void;
  expiredDate: string;
  onExpiredDateChange: (v: string) => void;
  autoRenew: boolean;
  onAutoRenewChange: (v: boolean) => void;
}

export function NodeBillingSection({
  currency,
  onCurrencyChange,
  price,
  onPriceChange,
  billingCycle,
  onBillingCycleChange,
  expiredDate,
  onExpiredDateChange,
  autoRenew,
  onAutoRenewChange,
}: NodeBillingSectionProps) {
  return (
    <section className="space-y-3 border-t border-border-subtle pt-4">
      <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
        <Coins className="size-3.5 text-primary" />
        <span>费用、到期时间与自动续费</span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <div className="space-y-1">
          <label htmlFor="node-billing-currency" className="block text-muted-foreground">币种</label>
          <Select value={currency} onValueChange={onCurrencyChange}>
            <SelectTrigger id="node-billing-currency" size="sm" className="w-full bg-surface/60 font-mono-num text-xs">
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
        </div>
        <label className="space-y-1">
          <span className="text-muted-foreground">费用金额</span>
          <Input
            type="number"
            min="0"
            step="0.01"
            value={price}
            onChange={(e) => onPriceChange(e.target.value)}
            className="h-8 bg-surface/60 font-mono-num text-xs"
          />
        </label>
        <div className="space-y-1">
          <label htmlFor="node-billing-cycle" className="block text-muted-foreground">计费周期</label>
          <Select value={billingCycle} onValueChange={onBillingCycleChange}>
            <SelectTrigger id="node-billing-cycle" size="sm" className="w-full bg-surface/60 text-xs">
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
        </div>
        <label className="space-y-1">
          <span className="flex items-center gap-1 text-muted-foreground">
            <CalendarClock className="size-3" />
            到期日期
          </span>
          <Input
            type="date"
            value={expiredDate}
            onChange={(e) => onExpiredDateChange(e.target.value)}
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
        <Switch
          aria-label="自动续费"
          checked={autoRenew}
          onCheckedChange={onAutoRenewChange}
        />
      </div>
    </section>
  );
}
