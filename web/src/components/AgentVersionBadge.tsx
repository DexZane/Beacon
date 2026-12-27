import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "../i18n";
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
  const { locale } = useI18n();
  if (!agentVersion) return null;
  const isEn = locale === "en-US";
  const outdated = isAgentOutdated(agentVersion, serverVersion);
  return (
    <Badge
      variant="outline"
      title={
        outdated
          ? isEn
            ? `Agent ${agentVersion} is behind server ${serverVersion}; upgrade recommended`
            : `Agent 版本 ${agentVersion} 落后于服务端 ${serverVersion}，建议升级`
          : isEn
            ? `Agent ${agentVersion}`
            : `Agent 版本 ${agentVersion}`
      }
      className={`rounded-sm font-mono-num text-xs ${
        compact ? "px-1.5 py-0" : "px-2 py-0.5"
      } ${
        outdated
          ? "border-warning/40 bg-warning/10 text-warning"
          : "bg-surface text-text-secondary"
      }`}
    >
      {outdated && <AlertTriangle className="mr-1 size-3 shrink-0" />}
      {agentVersion}
      {outdated && !compact ? (isEn ? " · Outdated" : " · 待升级") : ""}
    </Badge>
  );
}
