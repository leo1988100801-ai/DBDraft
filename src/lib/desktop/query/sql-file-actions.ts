import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import {
    activateTab,
    findFileTab,
    openTab,
    sqlTargetTab,
    tabsFull,
    updateTab,
    type QueryTab,
} from './query-tabs-store';

// 查询标签和本机 SQL 文件之间的打开、保存。结果交给界面提示。

export type SqlFileOutcome =
    | { status: 'cancelled' }
    | { status: 'done'; name: string; path: string; switched?: boolean }
    | { status: 'error'; message: string };

const errorText = (error: unknown) => {
    const text = error instanceof Error ? error.message : String(error);
    // ipcRenderer.invoke 的报错带着通道名前缀，只留原因。
    return text.replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
    );
};

/** 打开 SQL 文件：已在某个标签里打开时切过去，否则新建一个查询标签，连接沿用当前的查询标签。 */
export const openSqlFile = async (): Promise<SqlFileOutcome> => {
    const bridge = desktopBridge?.sqlFiles;
    if (!bridge) return { status: 'error', message: '只有桌面版能打开文件' };
    try {
        const file = await bridge.open();
        if (!file) return { status: 'cancelled' };
        const existing = findFileTab(file.path);
        if (existing) {
            activateTab(existing.id);
            return { status: 'done', ...file, switched: true };
        }
        if (tabsFull()) {
            return {
                status: 'error',
                message: '打开的标签太多了，先关掉几个再打开',
            };
        }
        const id = openTab({
            title: file.name,
            sql: file.content,
            filePath: file.path,
            fileBom: file.bom,
            connectionId: sqlTargetTab()?.connectionId,
        });
        if (!id) return { status: 'error', message: '没有打开的项目' };
        return { status: 'done', name: file.name, path: file.path };
    } catch (error) {
        return { status: 'error', message: errorText(error) };
    }
};

/** 保存查询标签的 SQL：关联了文件时写回，否则（或另存为时）先选位置；保存后标签关联新文件，标签名改为文件名。 */
export const saveSqlFile = async (
    tab: QueryTab,
    content: string,
    { saveAs = false } = {}
): Promise<SqlFileOutcome> => {
    const bridge = desktopBridge?.sqlFiles;
    if (!bridge) return { status: 'error', message: '只有桌面版能保存文件' };
    try {
        const saved = await bridge.save({
            path: tab.filePath,
            content,
            bom: tab.fileBom,
            saveAs,
            suggestedName: tab.title,
        });
        if (!saved) return { status: 'cancelled' };
        updateTab(tab.id, {
            sql: content,
            filePath: saved.path,
            fileBom: saved.bom,
            title: saved.name,
        });
        return { status: 'done', name: saved.name, path: saved.path };
    } catch (error) {
        return { status: 'error', message: errorText(error) };
    }
};
