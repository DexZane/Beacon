import { useEffect, useRef, useState } from "react";
import { Calendar, Clock, CloudUpload, DatabaseBackup, Download, FileCode2, Plus, RotateCcw, Rss, Upload } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import LatticeLoader from "@/components/ui/react-bits/LatticeLoader";
import {
  createSystemBackup,
  fetchRemoteBackupConfig,
  fetchSystemBackups,
  importDeclarativeConfig,
  restoreSystemBackup,
  saveRemoteBackupConfig,
  testRemoteBackup,
  uploadRestoreSystemBackup,
} from "../api/client";
import type {
  BackupSnapshotItem,
  NodeItem,
  RemoteBackupConfig,
  SiteSettings,
  TrafficLimitType,
} from "../types/contract";
import { formatBytes, formatDateTime } from "../utils/format";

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

import {
  getTelemetryNodes,
  useNodeCount,
  useNodeNavList,
} from "../stores/telemetryStore";

interface BackupExportCardProps {
  nodes?: NodeItem[];
  site: SiteSettings;
  onPatchSite: (patch: Partial<SiteSettings>, successMsg?: string) => Promise<void>;
  onDownloadBackup: () => Promise<void>;
  onImportAssets: (
    items: NodeAssetExportItem[],
  ) => Promise<{ updated: number; skipped: number }>;
}

export function BackupExportCard({
  nodes: nodesProp,
  site,
  onPatchSite,
  onDownloadBackup,
  onImportAssets,
}: BackupExportCardProps) {
  const storeNodeCount = useNodeCount();
  const storeNodeNav = useNodeNavList();
  const nodeCount = nodesProp ? nodesProp.length : storeNodeCount;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const declarativeInputRef = useRef<HTMLInputElement>(null);
  const [importingDeclarative, setImportingDeclarative] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [creatingSnap, setCreatingSnap] = useState(false);
  const [restoringSnap, setRestoringSnap] = useState<string | null>(null);
  const [confirmSnapName, setConfirmSnapName] = useState<string | null>(null);
  const [pendingUploadRestoreFile, setPendingUploadRestoreFile] = useState<File | null>(null);
  const [uploadingRestore, setUploadingRestore] = useState(false);
  const [snapshots, setSnapshots] = useState<BackupSnapshotItem[]>([]);
  const [intervalHours, setIntervalHours] = useState(
    String(site.backup_interval_hours || 24),
  );
  const [retainCount, setRetainCount] = useState(
    String(site.backup_retain_count || 7),
  );
  const [previewItems, setPreviewItems] = useState<NodeAssetExportItem[] | null>(null);
  const [importStatus, setImportStatus] = useState<{
    message: string;
    isError: boolean;
  } | null>(null);
  const [remoteCfg, setRemoteCfg] = useState<RemoteBackupConfig>({
    enabled: false,
    provider: "webdav",
    endpoint: "",
    bucket: "",
    region: "auto",
    prefix: "beacon",
    username: "",
    secret: "",
    has_secret: false,
  });
  const [savingRemote, setSavingRemote] = useState(false);
  const [testingRemote, setTestingRemote] = useState(false);

  useEffect(() => {
    setIntervalHours(String(site.backup_interval_hours || 24));
    setRetainCount(String(site.backup_retain_count || 7));
  }, [site.backup_interval_hours, site.backup_retain_count]);

  const loadSnapshots = async () => {
    try {
      const items = await fetchSystemBackups();
      setSnapshots(items ?? []);
    } catch {
      // ignore initial load error
    }
  };

  useEffect(() => {
    void loadSnapshots();
    void fetchRemoteBackupConfig()
      .then((cfg) => setRemoteCfg({ ...cfg, secret: "" }))
      .catch(() => {});
  }, []);

  const handleSaveRemote = async () => {
    setSavingRemote(true);
    try {
      const saved = await saveRemoteBackupConfig(remoteCfg);
      setRemoteCfg({ ...saved, secret: "" });
      toast.success("远程对象存储备份配置已保存（密钥已加密存储）");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存远程备份配置失败");
    } finally {
      setSavingRemote(false);
    }
  };

  const handleTestRemote = async () => {
    setTestingRemote(true);
    try {
      const res = await testRemoteBackup();
      toast.success(`远程上传测试成功：${res.file}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "远程上传测试失败");
    } finally {
      setTestingRemote(false);
    }
  };

  const handleBackup = async () => {
    setDownloading(true);
    try {
      await onDownloadBackup();
    } finally {
      setDownloading(false);
    }
  };

  const handleCreateSnapshot = async () => {
    if (creatingSnap) return;
    setCreatingSnap(true);
    try {
      const created = await createSystemBackup();
      toast.success(`已创建服务端快照 ${created.name}`);
      await loadSnapshots();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建服务端快照失败");
    } finally {
      setCreatingSnap(false);
    }
  };

  const waitForRestartAndReload = () => {
    let attempts = 0;
    const poll = async () => {
      attempts++;
      try {
        const res = await fetch("/api/v1/bootstrap", { cache: "no-store" });
        if (res.ok) {
          window.location.reload();
          return;
        }
      } catch {
        // server still restarting
      }
      if (attempts < 25) {
        window.setTimeout(() => void poll(), 1500);
      }
    };
    window.setTimeout(() => void poll(), 2000);
  };

  const handleConfirmRestoreSnapshot = async () => {
    if (!confirmSnapName || restoringSnap) return;
    const target = confirmSnapName;
    setRestoringSnap(target);
    try {
      const res = await restoreSystemBackup(target);
      setConfirmSnapName(null);
      toast.success(`已校验并恢复快照 ${res.restored_from || target}，服务正在重启...`);
      waitForRestartAndReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "恢复快照失败");
    } finally {
      setRestoringSnap(null);
    }
  };

  const handleUploadRestoreSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || uploadingRestore) return;
    setPendingUploadRestoreFile(file);
  };

  const handleConfirmUploadRestore = async () => {
    if (!pendingUploadRestoreFile || uploadingRestore) return;
    const file = pendingUploadRestoreFile;
    setUploadingRestore(true);
    try {
      const res = await uploadRestoreSystemBackup(file);
      setPendingUploadRestoreFile(null);
      toast.success(`已校验并恢复 ${res.restored_from || file.name}，服务正在重启...`);
      waitForRestartAndReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "上传恢复失败");
    } finally {
      setUploadingRestore(false);
    }
  };

  const handleExportJson = () => {
    const currentNodes = nodesProp ?? getTelemetryNodes();
    const payload: NodeAssetExportItem[] = currentNodes.map((n) => ({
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
        setImportStatus({
          message: "JSON 格式无效：根节点应为节点配置数组",
          isError: true,
        });
        setPreviewItems(null);
        return;
      }
      setPreviewItems(parsed as NodeAssetExportItem[]);
      setImportStatus(null);
    } catch {
      setImportStatus({
        message: "无法解析所选 JSON 文件",
        isError: true,
      });
      setPreviewItems(null);
    }
  };

  const matchedCount = previewItems
    ? previewItems.filter((item) => {
        const list = nodesProp ?? storeNodeNav;
        return list.some((n) => n.id === item.id || (item.name && n.name === item.name));
      }).length
    : 0;

  const handleConfirmImport = async () => {
    if (!previewItems) return;
    setImporting(true);
    try {
      const res = await onImportAssets(previewItems);
      setImportStatus({
        message: `导入完成：已更新 ${res.updated} 台节点，跳过 ${res.skipped} 条未匹配记录`,
        isError: false,
      });
      setPreviewItems(null);
    } finally {
      setImporting(false);
    }
  };

  const handleExportDeclarative = () => {
    window.location.href = "/api/v1/system/declarative?download=1";
  };

  const handleDeclarativeSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || importingDeclarative) return;
    setImportingDeclarative(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const d = (await importDeclarativeConfig(parsed)) ?? {};
      const msg = `声明式配置已应用：站点=${d.site_updated ? "已更新" : "未变更"}，探测=${d.probes_upserted ?? 0}，告警规则=${d.rules_upserted ?? 0}`;
      setImportStatus({ message: msg, isError: false });
      toast.success(msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "导入声明式配置失败";
      setImportStatus({ message: msg, isError: true });
      toast.error(msg);
    } finally {
      setImportingDeclarative(false);
    }
  };

  return (
    <Card className="apple-card border-0 py-5">
      <CardContent className="space-y-5 px-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <DatabaseBackup className="size-4 text-primary" />
            <h3 className="text-base font-bold">数据备份、定时快照与资产导入导出</h3>
          </div>
          <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
            BACKUP_OPS
          </Badge>
        </div>

        <p className="text-xs text-muted-foreground">
          支持一键下载 SQLite 控制面核心数据库在线快照（core.db）、配置服务端定时自动备份与保留份数轮转，以及批量导出/导入节点资产配置。
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={downloading}
            onClick={() => void handleBackup()}
          >
            {downloading ? (
              <LatticeLoader decorative label="正在生成快照" fontSize={12} cellSize={4} gap={1.5} />
            ) : (
              <>
                <DatabaseBackup className="size-3.5 text-primary" />
                <span>立即下载在线备份</span>
              </>
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={creatingSnap}
            onClick={() => void handleCreateSnapshot()}
          >
            <Plus className="size-3.5" />
            <span>{creatingSnap ? "保存中..." : "保存服务端快照"}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={nodeCount === 0}
            onClick={handleExportJson}
          >
            <Download className="size-3.5" />
            <span>导出节点资产 JSON ({nodeCount})</span>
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
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={uploadingRestore}
            onClick={() => restoreInputRef.current?.click()}
          >
            {uploadingRestore ? (
              <LatticeLoader decorative label="校验恢复中" fontSize={12} cellSize={4} gap={1.5} />
            ) : (
              <>
                <RotateCcw className="size-3.5 text-warning" />
                <span>上传 .db 快照恢复</span>
              </>
            )}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            aria-label="导入资产 JSON 文件"
            accept="application/json,.json"
            onChange={(e) => void handleFileSelected(e)}
            className="hidden"
          />
          <input
            ref={restoreInputRef}
            type="file"
            aria-label="上传数据库快照文件恢复"
            accept=".db,.sqlite,.sqlite3,application/octet-stream"
            onChange={(e) => void handleUploadRestoreSelected(e)}
            className="hidden"
          />
        </div>

        {/* 定时自动备份配置 */}
        <div className="space-y-3 rounded-lg border border-border bg-surface/50 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              <Clock className="size-3.5 text-primary" />
              <div>
                <div className="font-semibold text-foreground">定时自动备份（本地轮转）</div>
                <div className="text-muted-foreground">
                  按间隔自动生成 core.db 快照并保存在数据目录 backups/ 下，超出份数自动清理
                </div>
              </div>
            </div>
            <Switch
              aria-label="启用定时自动备份（本地轮转）"
              checked={Boolean(site.backup_enabled)}
              onCheckedChange={(checked) =>
                void onPatchSite(
                  {
                    backup_enabled: checked,
                    backup_interval_hours: Math.max(1, Number(intervalHours) || 24),
                    backup_retain_count: Math.max(1, Number(retainCount) || 7),
                  },
                  checked ? "已开启服务端定时自动备份" : "已关闭服务端定时自动备份",
                )
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">备份间隔（小时，1-720）</span>
              <Input
                type="number"
                min={1}
                max={720}
                value={intervalHours}
                onChange={(e) => setIntervalHours(e.target.value)}
                className="h-8 bg-card font-mono-num text-xs"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">保留快照份数（1-100）</span>
              <Input
                type="number"
                min={1}
                max={100}
                value={retainCount}
                onChange={(e) => setRetainCount(e.target.value)}
                className="h-8 bg-card font-mono-num text-xs"
              />
            </label>
            <div className="flex items-end">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 w-full text-xs"
                onClick={() =>
                  void onPatchSite(
                    {
                      backup_interval_hours: Math.min(720, Math.max(1, Number(intervalHours) || 24)),
                      backup_retain_count: Math.min(100, Math.max(1, Number(retainCount) || 7)),
                    },
                    "已保存定时备份策略",
                  )
                }
              >
                保存策略
              </Button>
            </div>
          </div>

          {snapshots.length > 0 && (
            <div className="space-y-1.5 border-t border-border-subtle pt-2.5">
              <div
                id="backup-saved-snapshots-heading"
                className="text-xs font-medium text-muted-foreground"
              >
                服务端已保存快照 ({snapshots.length})
              </div>
              <ul
                aria-labelledby="backup-saved-snapshots-heading"
                className="max-h-44 space-y-1 overflow-y-auto"
              >
                {snapshots.map((snap) => (
                  <li
                    key={snap.name}
                    className="flex items-center justify-between gap-2 rounded border border-border-subtle bg-card px-2.5 py-1.5 font-mono-num text-xs"
                  >
                    <div className="min-w-0 truncate">
                      <span className="text-foreground">{snap.name}</span>
                      <span className="ml-2 text-muted-foreground">
                        {formatBytes(snap.size)} · {formatDateTime(snap.created_at)}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5">
                      <button
                        type="button"
                        disabled={Boolean(restoringSnap)}
                        onClick={() => setConfirmSnapName(snap.name)}
                        aria-label={
                          restoringSnap === snap.name
                            ? `恢复中... ${snap.name}`
                            : `校验并恢复快照 ${snap.name}`
                        }
                        className="inline-flex min-h-6 items-center text-warning hover:underline disabled:opacity-50"
                      >
                        {restoringSnap === snap.name ? "恢复中..." : "校验并恢复"}
                      </button>
                      <a
                        href={`/api/v1/system/backups/${encodeURIComponent(snap.name)}`}
                        aria-label={`下载快照 ${snap.name}`}
                        className="inline-flex min-h-6 items-center text-primary hover:underline"
                      >
                        下载
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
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
                {importing ? <LatticeLoader decorative label="导入中" fontSize={12} cellSize={4} gap={1.5} showTimer={false} /> : "确认覆盖导入"}
              </Button>
            </div>
          </div>
        )}

        {/* 远程异地备份（WebDAV / S3 / R2 / B2） */}
        <div className="space-y-3 rounded-lg border border-border bg-surface/50 p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CloudUpload className="size-3.5 text-primary" />
              <div>
                <div className="font-semibold text-foreground">远程异地备份（WebDAV / S3 / R2）</div>
                <div className="text-muted-foreground">
                  开启后，每次生成快照将自动同步推送到远程对象存储或 WebDAV 网盘
                </div>
              </div>
            </div>
            <Switch
              aria-label="启用远程异地备份"
              checked={remoteCfg.enabled}
              onCheckedChange={(checked) => setRemoteCfg((c) => ({ ...c, enabled: checked }))}
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="backup-remote-provider" className="block text-muted-foreground">存储协议</label>
              <Select
                value={remoteCfg.provider}
                onValueChange={(v) =>
                  setRemoteCfg((c) => ({ ...c, provider: v as "webdav" | "s3" }))
                }
              >
                <SelectTrigger id="backup-remote-provider" className="h-8 bg-card text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="webdav">WebDAV（坚果云 / Nextcloud / Alist）</SelectItem>
                  <SelectItem value="s3">S3 兼容（Cloudflare R2 / B2 / MinIO / AWS）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label className="space-y-1">
              <span className="text-muted-foreground">Endpoint URL</span>
              <Input
                value={remoteCfg.endpoint}
                onChange={(e) => setRemoteCfg((c) => ({ ...c, endpoint: e.target.value }))}
                placeholder={
                  remoteCfg.provider === "s3"
                    ? "https://<account>.r2.cloudflarestorage.com"
                    : "https://dav.example.com/remote.php/dav/files/user"
                }
                className="h-8 bg-card font-mono-num text-xs"
              />
            </label>
            {remoteCfg.provider === "s3" && (
              <>
                <label className="space-y-1">
                  <span className="text-muted-foreground">Bucket 名称</span>
                  <Input
                    value={remoteCfg.bucket || ""}
                    onChange={(e) => setRemoteCfg((c) => ({ ...c, bucket: e.target.value }))}
                    placeholder="beacon-backups"
                    className="h-8 bg-card font-mono-num text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">Region（R2 填 auto）</span>
                  <Input
                    value={remoteCfg.region || ""}
                    onChange={(e) => setRemoteCfg((c) => ({ ...c, region: e.target.value }))}
                    placeholder="auto"
                    className="h-8 bg-card font-mono-num text-xs"
                  />
                </label>
              </>
            )}
            <label className="space-y-1">
              <span className="text-muted-foreground">
                {remoteCfg.provider === "s3" ? "Access Key ID" : "WebDAV 用户名"}
              </span>
              <Input
                value={remoteCfg.username || ""}
                onChange={(e) => setRemoteCfg((c) => ({ ...c, username: e.target.value }))}
                className="h-8 bg-card font-mono-num text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">
                {remoteCfg.provider === "s3" ? "Secret Access Key" : "WebDAV 密码"}
                {remoteCfg.has_secret ? "（已保存，留空不修改）" : ""}
              </span>
              <Input
                type="password"
                value={remoteCfg.secret || ""}
                onChange={(e) => setRemoteCfg((c) => ({ ...c, secret: e.target.value }))}
                placeholder={remoteCfg.has_secret ? "••••••••" : "输入密钥或应用密码"}
                className="h-8 bg-card font-mono-num text-xs"
              />
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-muted-foreground">远程目录前缀（可选）</span>
              <Input
                value={remoteCfg.prefix || ""}
                onChange={(e) => setRemoteCfg((c) => ({ ...c, prefix: e.target.value }))}
                placeholder="beacon/backups"
                className="h-8 bg-card font-mono-num text-xs"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={testingRemote || !remoteCfg.endpoint}
              onClick={() => void handleTestRemote()}
            >
              {testingRemote ? "测试上传中..." : "测试远程上传"}
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={savingRemote}
              onClick={() => void handleSaveRemote()}
            >
              {savingRemote ? "保存中..." : "保存远程配置"}
            </Button>
          </div>
        </div>

        {/* 声明式配置与公共订阅源 */}
        <div className="space-y-3 rounded-lg border border-border bg-surface/50 p-3.5 text-xs">
          <div className="flex items-center gap-2">
            <FileCode2 className="size-3.5 text-primary" />
            <div>
              <div className="font-semibold text-foreground">声明式配置与订阅（GitOps / RSS / iCal）</div>
              <div className="text-muted-foreground">
                一键导出/应用站点、拨测任务与告警规则的声明式 JSON 配置，或订阅事件 RSS 与节点到期日历
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={handleExportDeclarative}
            >
              <Download className="size-3.5" />
              <span>导出声明式配置 JSON</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={importingDeclarative}
              onClick={() => declarativeInputRef.current?.click()}
            >
              {importingDeclarative ? (
                <LatticeLoader decorative label="应用中" fontSize={12} cellSize={4} gap={1.5} showTimer={false} />
              ) : (
                <>
                  <Upload className="size-3.5" />
                  <span>导入声明式配置 JSON</span>
                </>
              )}
            </Button>
            <input
              ref={declarativeInputRef}
              type="file"
              aria-label="导入声明式配置 JSON 文件"
              accept="application/json,.json"
              onChange={(e) => void handleDeclarativeSelected(e)}
              className="hidden"
            />
            <a
              href="/feed.xml"
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs text-foreground transition-colors hover:border-primary/40 hover:text-primary"
            >
              <Rss className="size-3.5 text-primary" />
              <span>事件 RSS (/feed.xml)</span>
            </a>
            <a
              href="/api/v1/nodes/calendar.ics"
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs text-foreground transition-colors hover:border-primary/40 hover:text-primary"
            >
              <Calendar className="size-3.5 text-primary" />
              <span>节点到期 iCal (.ics)</span>
            </a>
          </div>
        </div>

        {importStatus &&
          (importStatus.isError ? (
            <div
              role="alert"
              className="rounded-md border border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
            >
              {importStatus.message}
            </div>
          ) : (
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="rounded-md border border-border-subtle bg-surface px-3 py-2 text-xs text-muted-foreground"
            >
              {importStatus.message}
            </div>
          ))}
      </CardContent>
      <ConfirmDialog
        open={Boolean(confirmSnapName)}
        onOpenChange={(open) => {
          if (!open && !restoringSnap) setConfirmSnapName(null);
        }}
        title="确认校验并恢复数据库快照"
        description={`将对快照「${confirmSnapName ?? ""}」执行 SQLite 完整性校验并覆盖当前 core.db（恢复前会自动留存当前库备份，完成后服务将自动重启）。`}
        confirmLabel={restoringSnap ? "正在恢复..." : "确认校验并恢复"}
        destructive
        onConfirm={handleConfirmRestoreSnapshot}
      />
      <ConfirmDialog
        open={Boolean(pendingUploadRestoreFile)}
        onOpenChange={(open) => {
          if (!open && !uploadingRestore) setPendingUploadRestoreFile(null);
        }}
        title="确认上传并恢复数据库文件"
        description={`确认使用上传文件「${pendingUploadRestoreFile?.name ?? ""}」校验并覆盖当前 core.db？恢复前会自动留存当前库备份并重启服务。`}
        confirmLabel={uploadingRestore ? "正在恢复..." : "确认校验并恢复"}
        destructive
        onConfirm={handleConfirmUploadRestore}
      />
    </Card>
  );
}
