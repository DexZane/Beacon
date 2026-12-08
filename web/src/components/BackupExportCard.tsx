import { useRef, useState } from "react";
import { DatabaseBackup, Download, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { NodeItem, TrafficLimitType } from "../types/contract";

export interface NodeAssetExportItem {
  id: string;
  name: string;
  group: string;
  tags: string[];
  region: string;
  provider?: string;
  remark?: string;
  sort_order?: number;
  traffic_limit: number;
  traffic_limit_type: TrafficLimitType;
  traffic_reset_day: number;
  billing_cycle?: number;
  price?: number;
  currency?: string;
  expired_at?: number;
  auto_renew?: boolean;
}

interface BackupExportCardProps {
  nodes: NodeItem[];
  onDownloadBackup: () => Promise<void>;
  onImportAssets: (
    items: NodeAssetExportItem[],
  ) => Promise<{ updated: number; skipped: number }>;
}

export function BackupExportCard({
  nodes,
  onDownloadBackup,
  onImportAssets,
}: BackupExportCardProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [previewItems, setPreviewItems] = useState<NodeAssetExportItem[] | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);

  const handleBackup = async () => {
    setDownloading(true);
    try {
      await onDownloadBackup();
    } finally {
      setDownloading(false);
    }
  };

  const handleExportJson = () => {
    const payload: NodeAssetExportItem[] = nodes.map((n) => ({
      id: n.id,
      name: n.name,
      group: n.group,
      tags: n.tags ?? [],
      region: n.region,
      provider: n.provider || "",
      remark: n.remark || "",
      sort_order: n.sort_order ?? 0,
      traffic_limit: n.traffic_limit,
      traffic_limit_type: n.traffic_limit_type,
      traffic_reset_day: n.traffic_reset_day,
      billing_cycle: n.billing_cycle ?? 30,
      price: n.price ?? 0,
      currency: n.currency || "CNY",
      expired_at: n.expired_at ?? 0,
      auto_renew: Boolean(n.auto_renew),
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const dateStr = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(
      d.getDate(),
    ).padStart(2, "0")}`;
    const a = document.createElement("a");
    a.href = url;
    a.download = `beacon-nodes-${dateStr}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        setImportStatus("JSON 格式无效：根节点应为节点配置数组");
        setPreviewItems(null);
        return;
      }
      setPreviewItems(parsed as NodeAssetExportItem[]);
      setImportStatus(null);
    } catch {
      setImportStatus("无法解析所选 JSON 文件");
      setPreviewItems(null);
    }
  };

  const matchedCount = previewItems
    ? previewItems.filter((item) =>
        nodes.some((n) => n.id === item.id || (item.name && n.name === item.name)),
      ).length
    : 0;

  const handleConfirmImport = async () => {
    if (!previewItems) return;
    setImporting(true);
    try {
      const res = await onImportAssets(previewItems);
      setImportStatus(`导入完成：已更新 ${res.updated} 台节点，跳过 ${res.skipped} 条未匹配记录`);
      setPreviewItems(null);
    } finally {
      setImporting(false);
    }
  };

  return (
    <Card className="apple-card border-0 py-5">
      <CardContent className="space-y-4 px-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <DatabaseBackup className="size-4 text-primary" />
            <h2 className="text-base font-bold">数据备份与资产配置导入导出</h2>
          </div>
          <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
            BACKUP_OPS
          </Badge>
        </div>

        <p className="text-xs text-muted-foreground">
          支持一键下载 SQLite 控制面核心数据库在线快照（core.db），以及批量导出/导入节点的账单、分组、标签与流量配额配置。
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={downloading}
            onClick={() => void handleBackup()}
          >
            <DatabaseBackup className="size-3.5 text-primary" />
            <span>{downloading ? "正在生成快照..." : "下载数据库在线备份"}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={nodes.length === 0}
            onClick={handleExportJson}
          >
            <Download className="size-3.5" />
            <span>导出节点资产 JSON ({nodes.length})</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="size-3.5" />
            <span>导入节点资产 JSON</span>
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleFileSelected(e)}
            className="hidden"
          />
        </div>

        {previewItems && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3.5 py-2.5 text-xs">
            <span>
              已读取 <strong>{previewItems.length}</strong> 条记录，匹配当前控制面{" "}
              <strong className="text-primary">{matchedCount}</strong> 台节点。
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={importing}
                onClick={() => setPreviewItems(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={importing || matchedCount === 0}
                onClick={() => void handleConfirmImport()}
              >
                {importing ? "导入中..." : "确认覆盖导入"}
              </Button>
            </div>
          </div>
        )}

        {importStatus && (
          <div className="rounded-md border border-border-subtle bg-surface px-3 py-2 text-xs text-muted-foreground">
            {importStatus}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
