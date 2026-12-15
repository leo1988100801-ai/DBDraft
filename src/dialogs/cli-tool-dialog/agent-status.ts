import type { AgentInstallStatus } from '@/lib/desktop/desktop-bridge';

/** 已装的内容需要更新（升级 DBDraft 或换了安装位置后）。 */
export const agentNeedsUpdate = (s: AgentInstallStatus) =>
    s.supported &&
    ((s.cursor.skill.installed && !s.cursor.skill.current) ||
        (s.cursor.mcp.installed && !s.cursor.mcp.current));
