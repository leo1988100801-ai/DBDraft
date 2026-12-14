import type { DBTable } from '@/lib/domain/db-table';
import { CliError, EXIT } from './args';
import type { CliHost } from './host';

export const tableName = (t: DBTable) =>
    t.schema ? `${t.schema}.${t.name}` : t.name;

export const tableKind = (t: DBTable) =>
    t.isMaterializedView ? 'materialized_view' : t.isView ? 'view' : 'table';

export const str = (v: string | true | undefined) =>
    typeof v === 'string' ? v.trim() : '';

/** --out 的完整路径；已有同名文件时要加 --force 才覆盖。 */
export const outputPath = (
    host: CliHost,
    options: Record<string, string | true>,
    ext?: string
) => {
    const out = str(options.out);
    if (!out) return undefined;
    if (ext && !out.toLowerCase().endsWith(ext)) {
        throw new CliError(`--out 的文件要以 ${ext} 结尾`, EXIT.USAGE);
    }
    const path = host.resolvePath(host.cwd, out);
    if (host.exists(path) && !options.force) {
        throw new CliError(
            `文件已存在：${path}。要覆盖请加 --force`,
            EXIT.USAGE
        );
    }
    return path;
};

export const byteLength = (text: string) =>
    new TextEncoder().encode(text).length;
