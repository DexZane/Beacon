import { Badge } from "@/components/ui/badge";
import { AuditLogPanel } from "../components/AuditLogPanel";
import type { AuditLogItem } from "../types/contract";

interface AuditViewProps {
  audits: AuditLogItem[];
  auditNextCursor: number;
  auditHasMore: boolean;
  normalizedQuery: string;
  onAuditsReplace: (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => void;
  onAuditsAppend: (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => void;
}

export function AuditView({
  audits,
  auditNextCursor,
  auditHasMore,
  normalizedQuery,
  onAuditsReplace,
  onAuditsAppend,
}: AuditViewProps) {
  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">操作审计</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            不可变控制面操作审计日志，记录节点变更、告警规则与系统配置操作
          </p>
        </div>
        <Badge
          variant="secondary"
          className="self-start whitespace-nowrap rounded-full bg-surface px-3 py-1 font-mono-num text-xs text-muted-foreground"
        >
          已加载 {audits.length} 条记录
        </Badge>
      </div>

      <AuditLogPanel
        audits={audits}
        auditNextCursor={auditNextCursor}
        auditHasMore={auditHasMore}
        normalizedQuery={normalizedQuery}
        onAuditsReplace={onAuditsReplace}
        onAuditsAppend={onAuditsAppend}
      />
    </div>
  );
}
