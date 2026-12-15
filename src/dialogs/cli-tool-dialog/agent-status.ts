import type { AgentInstallStatus } from '@/lib/desktop/desktop-bridge';

/** 已装的内容需要更新（升级 DBDraft、换了安装位置，或 Cursor 旧位置还有一份）。 */
export const agentNeedsUpdate = (s: AgentInstallStatus) =>
    s.supported &&
    (s.legacySkill.installed ||
        s.skills.some((k) => k.installed && !k.current) ||
        s.tools.some((t) => t.installed && !t.current && !t.problem));
