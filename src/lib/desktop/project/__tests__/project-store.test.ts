import { describe, expect, it, vi } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import { createProjectFile } from '../project-file';

let releaseWrite: () => void = () => undefined;
const writes: string[] = [];

vi.mock('@/lib/desktop/desktop-bridge', () => ({
    desktopBridge: {
        projects: {
            write: (path: string, content: string) =>
                new Promise((resolve) => {
                    writes.push(content);
                    releaseWrite = () =>
                        resolve({ path, savedAt: new Date().toISOString() });
                }),
        },
    },
}));

const { getProjectAi, saveProjectNow, setCurrentProject, updateProjectAi } =
    await import('../project-store');

describe('project store', () => {
    it('keeps AI settings changed while a save is in flight', async () => {
        setCurrentProject(
            'D:/p/test.dbm',
            createProjectFile({ name: 't', databaseType: DatabaseType.MYSQL })
        );
        updateProjectAi({ enabled: true, rules: 'a' });
        const saving = saveProjectNow();
        await Promise.resolve();
        updateProjectAi({ rules: 'b' });
        releaseWrite();
        await saving;
        expect(getProjectAi()?.rules).toBe('b');
    });
});
