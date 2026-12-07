import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { isAgentOutdated } from "../utils/format";

interface AgentVersionBadgeProps {
  agentVersion?: string;
  serverVersion?: string;
  compact?: boolean;
}

export function AgentVersionBadge({
  agentVersion,
  serverVersion,
  compact = false,
}: AgentVersionBadgeProps) {
  if (!agentVersion) return null;
  const outdated = isAgentOutdated(agentVersion, serverVersion);
  return (
    <Badge
      variant="outline"
      title={
        outdated
          ? `Agent 版本 ${agentVersion} 落后于服务端 ${serverVersion}，建议升级`
          : `Agent 版本 ${agentVersion}`
      }
      className={`rounded-sm font-mono-num ${
        compact ? "px-1.5 py-0 text-[10px]" : "px-2 py-0.5 text-[11px]"
      } ${
        outdated
          ? "border-warning/40 bg-warning/10 text-warning"
          : "bg-surface text-text-secondary"
      }`}
    >
      {outdated && <AlertTriangle className="mr-1 size-3 shrink-0" />}
      {agentVersion}
      {outdated && !compact ? " · 待升级" : ""}
    </Badge>
  );
}
