import { DatabaseType } from '@/lib/domain/database-type';
import type { AiBridge } from '@/lib/ai/ai-bridge';

/** 通过跳板机连接数据库：保存在项目文件里，密码和私钥口令只保存在本机 */
export interface SshTunnelConfig {
    host: string;
    port?: number | string;
    user: string;
    auth: 'password' | 'key';
    /** 私钥文件的完整路径（auth 为 key 时） */
    keyPath?: string;
    /** 跳板机密码或私钥口令；不填时主进程按连接标识填入保存的 */
    secret?: string;
}

export interface DatabaseConnection {
    /** Saved connection name, e.g. dev / uat / prod */
    name?: string;
    host: string;
    port?: number | string;
    user?: string;
    password?: string;
    database?: string;
    ssl?: boolean;
    /** A saved connection; main fills in its password when none is given */
    ref?: ConnectionRef;
    /** 只读连接：查询标签里只能执行查询，数据库端会话也设为只读 */
    readOnly?: boolean;
    ssh?: SshTunnelConfig;
}

/** 第一次连接跳板机时请用户核对的主机密钥 */
export interface SshHostKeyRequest {
    host: string;
    port: number;
    fingerprint: string;
    keyType: string;
}

export interface SshBridge {
    chooseKeyFile: () => Promise<string | null>;
    /** 忘记记住的主机密钥指纹，下次连接时重新确认 */
    forgetHost: (host: string, port?: number | string) => Promise<boolean>;
    /** 登记确认方式，返回取消登记的函数 */
    onConfirmHostKey: (
        handler: (request: SshHostKeyRequest) => Promise<boolean>
    ) => () => void;
}

/** 结果列的大类，供结果网格决定对齐和显示方式 */
export type QueryColumnKind =
    | 'number'
    | 'text'
    | 'bool'
    | 'time'
    | 'json'
    | 'array'
    | 'binary';

export interface QueryColumn {
    name: string;
    kind?: QueryColumnKind;
}

export type QueryCell = string | number | boolean | null | object;

export interface QueryStatementResult {
    index: number;
    statement: string;
    columns?: QueryColumn[];
    rows?: QueryCell[][];
    /** 已取到的行数 */
    fetched?: number;
    /** 结果已全部取完（或只保留了第一批） */
    done?: boolean;
    /** 读到上限后停止 */
    limited?: boolean;
    /** 脚本中间的语句只保留第一批结果 */
    truncated?: boolean;
    /** 同一条语句后面还有几个结果集没有显示（SQL Server 存储过程等） */
    extraResults?: number;
    affectedRows?: number;
    error?: string;
    /** 出错位置：语句内从 0 开始的字符偏移 */
    errorOffset?: number;
    cancelled?: boolean;
    ms: number;
}

export interface QueryExecuteResult {
    queryId: string;
    statementCount: number;
    results: QueryStatementResult[];
    /** 执行后标签会话的事务状态 */
    transaction?: QueryTransaction;
    /** 上次的连接已断开，这次是重新连接的：之前的事务和会话设置已丢失 */
    reconnected?: boolean;
}

export interface QueryTransaction {
    /** 有没结束的事务（未提交的修改） */
    open: boolean;
    /** 事务里有语句出错，只能回滚（PostgreSQL） */
    failed?: boolean;
}

export interface QueryTransactionEnd {
    transaction: QueryTransaction;
    lost?: boolean;
    error?: string;
}

export interface QueryTransactionNotice {
    tabId: string;
    /** idle-warning：空闲快到时限，会话即将释放；idle-released：已释放，未提交的修改已回滚 */
    kind: 'idle-warning' | 'idle-released';
}

export interface QueryBatch {
    rows: QueryCell[][];
    fetched: number;
    done: boolean;
    limited: boolean;
    extraResults?: number;
}

export interface QueryTabRequest {
    tabId: string;
}

/** 执行计划的一步。有循环时行数和耗时已乘上执行次数。 */
export interface PlanNode {
    label: string;
    /** 表或索引 */
    object?: string;
    /** 条件、排序键、缓存命中等说明 */
    details: string[];
    /** 估算行数 */
    rows?: number;
    cost?: number;
    actualRows?: number;
    /** 含子步骤的实际耗时（毫秒） */
    actualMs?: number;
    loops?: number;
    fullScan?: boolean;
    /** 实际执行时没有走到这一步 */
    neverExecuted?: boolean;
    children: PlanNode[];
}

export interface ExplainResult {
    statement: string;
    analyze: boolean;
    ms: number;
    error?: string;
    /** 出错位置：语句内从 0 开始的字符偏移 */
    errorOffset?: number;
    format?: 'json' | 'text';
    /** 数据库返回的原文（JSON 已格式化） */
    raw?: string;
    root?: PlanNode;
    planningMs?: number;
    totalMs?: number;
    /** 解析不了，只有原文 */
    parseFailed?: boolean;
}

export interface QueryBridge {
    execute: (
        request: QueryTabRequest & {
            databaseType: DatabaseType;
            connection: DatabaseConnection;
            sql: string;
            /** 手动提交：写语句前自动开始事务，要点“提交”才生效 */
            manualCommit?: boolean;
        }
    ) => Promise<QueryExecuteResult>;
    /** 提交或回滚标签上的事务；lost 表示会话已经不在，error 是提交时数据库报的错 */
    commit?: (request: QueryTabRequest) => Promise<QueryTransactionEnd>;
    rollback?: (request: QueryTabRequest) => Promise<QueryTransactionEnd>;
    /** 手动提交时，要执行的语句里会先提交前面修改的 DDL（MySQL、MariaDB） */
    implicitCommit?: (
        request: QueryTabRequest & { databaseType: DatabaseType; sql: string }
    ) => Promise<{ index: number; statement: string } | null>;
    onTransactionNotice?: (
        listener: (notice: QueryTransactionNotice) => void
    ) => () => void;
    /** 关闭窗口时有未提交的修改，返回 false 取消关闭 */
    setTransactionsCloseHandler?: (
        handler: ((tabIds: string[]) => Promise<boolean>) | null
    ) => void;
    /** 分析一条语句的执行计划；analyze 为真时实际执行（只允许查询） */
    explain: (
        request: QueryTabRequest & {
            databaseType: DatabaseType;
            connection: DatabaseConnection;
            sql: string;
            analyze?: boolean;
        }
    ) => Promise<ExplainResult>;
    /** 取最后一条语句的下一批结果 */
    fetchMore: (
        request: QueryTabRequest & { queryId: string }
    ) => Promise<QueryBatch>;
    cancel: (
        request: QueryTabRequest
    ) => Promise<{ status: 'idle' | 'cancelled' | 'forced' }>;
    closeResult: (
        request: QueryTabRequest & { queryId: string }
    ) => Promise<void>;
    /** 关闭标签时释放它的数据库会话 */
    closeTab: (request: QueryTabRequest) => Promise<void>;
    /** 命令行执行的查询记录（主进程存在本机），在执行历史里合并显示 */
    cliHistory?: (projectId: string) => Promise<CliHistoryEntry[]>;
    removeCliHistory?: (projectId: string, id: string) => Promise<void>;
    clearCliHistory?: (projectId: string) => Promise<void>;
}

export interface CliHistoryEntry {
    id: string;
    sql: string;
    connectionId?: string;
    connectionName?: string;
    database?: string;
    at: number;
    ms: number;
    ok: boolean;
    rows?: number;
    error?: string;
    /** 导出时的文件名 */
    file?: string;
    source: 'cli';
}

export type CatalogKind =
    | 'database'
    | 'schema'
    | 'table'
    | 'view'
    | 'materializedView'
    | 'dictionary'
    | 'function'
    | 'procedure'
    | 'column'
    | 'index';

/** 对象树的一个节点 */
export interface CatalogItem {
    kind: CatalogKind;
    name: string;
    /** 字段类型、函数参数、索引的列、ClickHouse 表引擎等 */
    detail?: string;
    comment?: string;
    /** 估算行数 */
    rows?: number;
    /** ClickHouse 表的排序键和分区键 */
    sortingKey?: string;
    partitionKey?: string;
    notNull?: boolean;
    primaryKey?: boolean;
    unique?: boolean;
    /** PostgreSQL 函数的编号，查看定义时用 */
    oid?: string;
}

/** 节点在树中的位置 */
export interface CatalogRef {
    kind: CatalogKind | 'connection';
    database?: string;
    schema?: string;
    name?: string;
    oid?: string;
}

export interface CatalogBridge {
    children: (request: {
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        node: CatalogRef;
    }) => Promise<CatalogItem[]>;
    ddl: (request: {
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        item: CatalogRef;
    }) => Promise<string>;
}

/** AI 查询请求：连接、项目里的环境和只读设置（主进程据此核对“允许 AI 使用”） */
export interface AiQueryTarget {
    databaseType: DatabaseType;
    connection: DatabaseConnection;
    guard: { env: string; readOnly: boolean };
}

/** 卡片里显示的一条语句的结果 */
export interface AiQueryResult {
    columns?: QueryColumn[];
    /** 最多 200 行 */
    rows?: QueryCell[][];
    /** 读到的行数，最多 1000 */
    fetched?: number;
    more?: boolean;
    ms?: number;
    error?: string;
    errorOffset?: number;
}

export interface AiQueryRunResult extends AiQueryResult {
    /** 发给模型的内容，原样展示给用户 */
    modelText: string;
    /** 是否带了行数据 */
    sentData: boolean;
}

export interface AiQueryBridge {
    schema: (
        request: AiQueryTarget & { node: CatalogRef }
    ) => Promise<CatalogItem[]>;
    /** 出卡片前检查授权和语句，不连接数据库；不通过时抛出原因 */
    check: (
        request: AiQueryTarget & { mode: 'read' | 'write'; sql: string }
    ) => Promise<{ ok: true }>;
    run: (
        request: AiQueryTarget & { cardId: string; sql: string }
    ) => Promise<AiQueryRunResult>;
    /** 写入卡片的执行方案和估算影响行数 */
    plan: (
        request: AiQueryTarget & { sql: string }
    ) => Promise<{ plan: WritePlan; estimates: WriteEstimates }>;
    write: (
        request: AiQueryTarget & {
            cardId: string;
            sql: string;
            confirm: WriteConfirm;
        }
    ) => Promise<WriteOutcome>;
    /** 只取执行计划，不实际执行 */
    explain: (
        request: AiQueryTarget & { sql: string }
    ) => Promise<ExplainResult>;
    cancel: (request: {
        cardId: string;
    }) => Promise<{ status: 'idle' | 'cancelled' | 'forced' }>;
}

export type ExportFormat = 'csv' | 'xlsx' | 'json' | 'markdown' | 'sql';

export interface ExportOptions {
    /** CSV 分隔符 */
    delimiter?: ',' | '\t' | ';' | '|';
    /** CSV 是否写列名 */
    header?: boolean;
    /** CSV 开头写 BOM，Excel 打开中文不乱码 */
    bom?: boolean;
    /** CSV 里空值的写法 */
    nullText?: '' | 'NULL';
    /** JSON 写成一个数组，或一行一条 */
    style?: 'array' | 'lines';
    /** INSERT 语句的表名 */
    table?: string;
    rowsPerInsert?: number;
    /** Excel 超过一个工作表的行数时：续到下一个工作表，或停止 */
    overflow?: 'split' | 'stop';
}

export interface ExportSummary {
    rows: number;
    bytes: number;
    /** 文件名（不含目录） */
    file: string;
    ms: number;
    sheets?: number;
    /** Excel 写满一个工作表后停止了 */
    full?: boolean;
    /** 超过 Excel 单元格上限被截断的单元格数 */
    truncatedCells?: number;
    /** 只有预览、不完整的二进制值个数 */
    binaryPreviews?: number;
}

interface ExportTarget {
    jobId: string;
    /** 保存对话框返回的凭据 */
    token: string;
    databaseType: DatabaseType;
    format: ExportFormat;
    options: ExportOptions;
}

export interface ExportBridge {
    /** 弹出保存对话框；取消时返回 null */
    chooseFile: (request: {
        name: string;
        format: ExportFormat;
    }) => Promise<{ token: string; name: string } | null>;
    /** 整条查询导出：在单独的只读会话里重新执行 */
    query: (
        request: ExportTarget & {
            connection: DatabaseConnection;
            sql: string;
        }
    ) => Promise<ExportSummary>;
    beginResult: (
        request: ExportTarget & { columns: QueryColumn[] }
    ) => Promise<void>;
    writeResult: (request: {
        jobId: string;
        rows: QueryCell[][];
    }) => Promise<{ written: number; full: boolean }>;
    finishResult: (request: { jobId: string }) => Promise<ExportSummary>;
    cancel: (request: {
        jobId: string;
    }) => Promise<{ status: 'idle' | 'cancelled' }>;
    reveal: (request: { jobId: string }) => Promise<boolean>;
    onProgress: (
        listener: (progress: { jobId: string; rows: number }) => void
    ) => () => void;
}

export interface ConnectionRef {
    scope: string;
    id: string;
}

/** AI 使用连接时的选项，只存本机，随授权一起失效 */
export interface AiConnectionOptions {
    /** 发给模型的样本行数，0 为不发送行数据，最多 50 */
    sampleRows: number;
    /** 不发送值的列名，支持 * 通配 */
    excludeColumns: string[];
    /** 只读查询不用确认直接执行；生产连接总是 false */
    autoRun: boolean;
}

export interface ConnectionGrants {
    ai: boolean;
    cli: boolean;
    aiOptions?: AiConnectionOptions;
}

/** Where a connection points and how strict it is, as a grant was given. */
export interface ConnectionGuard {
    env: string;
    readOnly: boolean;
    host: string;
    port?: number | string;
    user?: string;
    database?: string;
    /** 跳板机换了，授权也失效 */
    ssh?: Pick<SshTunnelConfig, 'host' | 'port' | 'user'>;
}

export interface ConnectionLocalStatus extends ConnectionGrants {
    aiOptions: AiConnectionOptions;
    hasPassword: boolean;
    /** Typed in without "remember", kept by main until the app quits */
    hasSessionPassword?: boolean;
    /** 跳板机密码或私钥口令已保存 / 本次运行里填过 */
    hasSshSecret?: boolean;
    hasSessionSshSecret?: boolean;
    /** The project file changed since the grants were given; they are off */
    stale: boolean;
}

export interface ConnectionSecretsBridge {
    canEncrypt: () => Promise<boolean>;
    /** An empty password clears the saved one */
    setPassword: (scope: string, id: string, plain: string) => Promise<boolean>;
    /** Kept in memory by main only; an empty password clears it */
    setSessionPassword?: (
        scope: string,
        id: string,
        plain: string
    ) => Promise<boolean>;
    /** 跳板机密码或私钥口令；空字符串清除 */
    setSshSecret?: (
        scope: string,
        id: string,
        plain: string
    ) => Promise<boolean>;
    setSessionSshSecret?: (
        scope: string,
        id: string,
        plain: string
    ) => Promise<boolean>;
    /** 数据库密码连同跳板机密码一起复制 */
    copyPassword: (from: ConnectionRef, to: ConnectionRef) => Promise<boolean>;
    /** Forgets the password and the grants */
    remove: (scope: string, id: string) => Promise<boolean>;
    setGrants: (
        scope: string,
        id: string,
        grants: ConnectionGrants,
        guard: ConnectionGuard
    ) => Promise<boolean>;
    status: (
        scope: string,
        connections: (ConnectionGuard & { id: string })[]
    ) => Promise<Record<string, ConnectionLocalStatus>>;
    /** Resolves to the `scope/id` keys the store now holds */
    importLegacy: (
        entries: { scope: string; id: string; cipher: string }[]
    ) => Promise<string[]>;
}

export type WriteDanger = 'delete-all' | 'update-all' | 'drop' | 'truncate';

export interface WriteStatementPlan {
    index: number;
    statement: string;
    kind: 'read' | 'dml' | 'ddl';
    dangers: WriteDanger[];
    /** 所在的组 */
    group: number;
    /** 按 statements 传入时，来自第几项 */
    source?: number;
}

/** 写入的执行方案：同一组的语句放在一个事务里，transactional 为假的组不能回滚 */
export interface WritePlan {
    statements: WriteStatementPlan[];
    groups: { transactional: boolean; indexes: number[]; note?: string }[];
    notes: string[];
    rollbackable: boolean;
    /** 有没有写语句（只有查询时为假） */
    writes: boolean;
    dangers: WriteDanger[];
}

/** 估算的影响行数，按语句序号；count 是同条件计数，plan 是执行计划的估算，values 是 VALUES 的行数 */
export type WriteEstimates = Record<
    number,
    { rows: number; source: 'count' | 'plan' | 'values' }
>;

export interface WriteStatementResult extends AiQueryResult {
    statement: string;
    /** ok 已生效，rolledBack 执行过但已回滚，skipped 没有执行 */
    status: 'ok' | 'error' | 'skipped' | 'rolledBack';
    affectedRows?: number;
}

export interface WriteOutcome {
    plan: WritePlan;
    results: WriteStatementResult[];
    groups: {
        status: 'committed' | 'rolledBack' | 'done' | 'failed' | 'skipped';
    }[];
    failed: boolean;
    cancelled: boolean;
    disconnected: boolean;
    rolledBack: boolean;
    /** 已生效的语句数 */
    effective: number;
}

export interface WriteConfirm {
    /** 生产连接时输入的连接名 */
    name?: string;
    /** 已勾选确认危险语句 */
    dangers?: boolean;
}

export interface WriteBridge {
    /** 不连接数据库：分组、危险语句；forbidDrop 时有 DROP、TRUNCATE 就抛出 */
    plan: (request: {
        databaseType: DatabaseType;
        sql?: string;
        statements?: string[];
        forbidDrop?: boolean;
    }) => Promise<WritePlan>;
    estimate: (request: {
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        sql?: string;
        statements?: string[];
    }) => Promise<WriteEstimates>;
    execute: (request: {
        requestId: string;
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        guard: { env: string; readOnly: boolean; name: string };
        confirm: WriteConfirm;
        sql?: string;
        statements?: string[];
        forbidDrop?: boolean;
    }) => Promise<WriteOutcome>;
    cancel: (request: { requestId: string }) => Promise<{ status: string }>;
}

export interface TableEditColumn {
    name: string;
    /** 数据库里的类型，如 integer、varchar(20) */
    type: string;
    notNull: boolean;
    /** 不能编辑时的原因（生成列、标识列、二进制、数组等） */
    readOnly?: string;
}

/** 表能否编辑；能编辑时给出定位行用的键 */
export interface TableEditInfo {
    editable: boolean;
    reason?: string;
    key?: string[];
    columns?: TableEditColumn[];
}

/** 新值：文本或 NULL；原值和键值按查询结果原样传 */
export type TableEditValue = string | null;

export interface TableEditChanges {
    updates: {
        key: Record<string, QueryCell>;
        old: Record<string, QueryCell>;
        set: Record<string, TableEditValue>;
    }[];
    deletes: { key: Record<string, QueryCell> }[];
    inserts: { values: Record<string, TableEditValue> }[];
}

export interface TableEditBridge {
    info: (request: {
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        table: { database?: string; schema?: string; name: string };
    }) => Promise<TableEditInfo>;
    preview: (request: {
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        table: { database?: string; schema?: string; name: string };
        changes: TableEditChanges;
    }) => Promise<{ statements: string[]; plan: WritePlan }>;
    /** 每条语句应正好影响 1 行，否则整体回滚 */
    execute: (request: {
        requestId: string;
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        guard: { env: string; readOnly: boolean; name: string };
        confirm: WriteConfirm;
        table: { database?: string; schema?: string; name: string };
        changes: TableEditChanges;
    }) => Promise<WriteOutcome>;
}

export type ExecLogSource = 'user' | 'ai' | 'cli' | 'mcp';

/** 执行日志的一条：一次执行的一条语句，或一次提交、回滚；不含结果数据 */
export interface ExecLogEntry {
    id: string;
    at: number;
    source: ExecLogSource;
    action:
        | 'query'
        | 'explain'
        | 'analyze'
        | 'write'
        | 'sync'
        | 'edit'
        | 'export'
        | 'import'
        | 'commit'
        | 'rollback';
    projectId?: string;
    projectName?: string;
    connectionId?: string;
    connectionName?: string;
    env?: string;
    database?: string;
    databaseType?: string;
    sql?: string;
    ms?: number;
    ok: boolean;
    /** 影响行数 */
    rows?: number;
    /** 命令行查询、导出读到的行数 */
    returned?: number;
    error?: string;
    /** 事务丢失等原因 */
    reason?: string;
    file?: string;
    /** auto 自动提交；事务里的语句为事务的最终状态，还没结束时为 open */
    tx?: {
        id?: string;
        state: 'auto' | 'open' | 'committed' | 'rolledBack';
    };
}

export interface ExecLogPage {
    entries: ExecLogEntry[];
    /** 还有更早的记录 */
    more: boolean;
    projects: { id: string; name: string }[];
    connections: { id: string; name: string; projectName?: string }[];
}

export interface ExecLogBridge {
    /** 窗口当前打开的项目，随每次执行记进日志；envs 为连接标识到环境 */
    setProject: (
        project: {
            id: string;
            name: string;
            envs: Record<string, string>;
        } | null
    ) => void;
    list: (request: {
        before?: number;
        limit?: number;
        projectId?: string;
        connectionId?: string;
        source?: ExecLogSource;
        search?: string;
    }) => Promise<ExecLogPage>;
}

export type ImportColumnKind =
    | 'bool'
    | 'int'
    | 'num'
    | 'date'
    | 'datetime'
    | 'time'
    | 'text';

export interface ImportColumn {
    name: string;
    type: string;
    notNull: boolean;
    kind: ImportColumnKind;
    /** 不能导入的原因（生成列、标识列等） */
    readOnly?: string;
}

export interface ImportTableInfo {
    importable: boolean;
    reason?: string;
    /** ClickHouse 为 false：没有事务，出错时已写入的批次保留 */
    transactional?: boolean;
    target?: string;
    columns?: ImportColumn[];
}

export interface ImportSourceOptions {
    /** Excel 的工作表名 */
    sheet?: string;
    /** CSV：auto、utf-8、gbk、utf-16le、utf-16be */
    encoding?: string;
    /** CSV：auto 或单个字符 */
    delimiter?: string;
    /** 第一行是列名，默认是 */
    header?: boolean;
    /** 空单元格写成 NULL，默认是 */
    emptyAsNull?: boolean;
}

export interface ImportMapping {
    column: string;
    /** 文件里的列序号；null 为不导入 */
    source: number | null;
}

export interface ImportPreview {
    format: 'csv' | 'xlsx';
    name: string;
    sheets?: string[];
    sheet?: string;
    encoding?: string;
    delimiter?: string;
    header: string[];
    rows: { line: number; values: string[] }[];
    mapping?: ImportMapping[];
    mappingError?: string;
    /** 和 rows 一一对应：这一行不合法的值 */
    checks?: { column: string; error: string }[][];
}

export interface ImportResult {
    status: 'done' | 'failed' | 'cancelled';
    read: number;
    imported: number;
    skipped: number;
    rolledBack: boolean;
    transactional: boolean;
    ms: number;
    error?: string;
    line?: number;
    errorFile?: string;
}

export interface ImportBridge {
    /** 用户取消时为 null */
    chooseFile: () => Promise<{
        token: string;
        name: string;
        format: 'csv' | 'xlsx';
        size: number;
    } | null>;
    tableInfo: (request: {
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        table: { database?: string; schema?: string; name: string };
    }) => Promise<ImportTableInfo>;
    preview: (request: {
        token: string;
        options: ImportSourceOptions;
        databaseType?: DatabaseType;
        columns?: ImportColumn[];
        mapping?: ImportMapping[];
    }) => Promise<ImportPreview>;
    run: (request: {
        jobId: string;
        token: string;
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        guard: { env?: string; readOnly?: boolean; name: string };
        confirm: WriteConfirm;
        table: { database?: string; schema?: string; name: string };
        options: ImportSourceOptions;
        mapping: ImportMapping[];
        mode: 'all' | 'skip';
    }) => Promise<ImportResult>;
    cancel: (request: { jobId: string }) => Promise<{ status: string }>;
    reveal: (request: { jobId: string }) => Promise<boolean>;
    onProgress: (
        listener: (progress: {
            jobId: string;
            read: number;
            imported: number;
            skipped: number;
        }) => void
    ) => () => void;
}

export interface SqlFileInfo {
    path: string;
    name: string;
}

export interface SqlFilesBridge {
    /** 用户取消时为 null */
    open: () => Promise<
        (SqlFileInfo & { content: string; bom: boolean }) | null
    >;
    /** 没有 path、另存为或文件所在目录已不存在时先弹出保存对话框；用户取消时为 null */
    save: (request: {
        path?: string;
        content: string;
        bom?: boolean;
        saveAs?: boolean;
        suggestedName?: string;
    }) => Promise<(SqlFileInfo & { bom: boolean; savedAt: string }) | null>;
}

export interface DesktopBridge {
    fetchMetadata: (request: {
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        query: string;
    }) => Promise<string>;
    /** Picks a SQLite database file; null when cancelled */
    chooseSqliteFile?: () => Promise<string | null>;
    ssh?: SshBridge;
    write?: WriteBridge;
    tableEdit?: TableEditBridge;
    execLog?: ExecLogBridge;
    connections?: ConnectionSecretsBridge;
    query?: QueryBridge;
    catalog?: CatalogBridge;
    aiQuery?: AiQueryBridge;
    exports?: ExportBridge;
    imports?: ImportBridge;
    projects?: ProjectFilesBridge;
    sqlFiles?: SqlFilesBridge;
    ai?: AiBridge;
    cliInstall?: CliInstallBridge;
    agentInstall?: AgentInstallBridge;
}

export interface AgentSkillState {
    id: 'agents' | 'claude';
    label: string;
    /** 会读这个位置的工具 */
    readers: string;
    path: string;
    installed: boolean;
    /** 已装的 Skill 是哪个版本生成的 */
    version: string | null;
    /** 与当前版本生成的内容相同 */
    current: boolean;
}

export interface AgentToolState {
    id: string;
    label: string;
    /** 本机有这个工具的配置目录 */
    detected: boolean;
    path: string;
    installed: boolean;
    /** 命令与当前安装位置一致 */
    current: boolean;
    /** cli：用工具自己的命令修改（Claude Code）；file：直接改配置文件 */
    via: 'cli' | 'file';
    /** 不能自动修改的原因（格式判断不了、文件有注释等） */
    problem?: string;
}

export interface AgentInstallStatus {
    version: string;
    supported: boolean;
    reason?: string;
    skills: AgentSkillState[];
    /** 3.0.0-beta.4 装在 ~/.cursor/skills 的那份，安装通用位置时迁走 */
    legacySkill: { path: string; installed: boolean };
    tools: AgentToolState[];
}

export interface AgentInstallSelection {
    skills: string[];
    tools: string[];
}

export interface AgentInstallPreviewFile {
    target: string;
    path: string;
    action:
        | 'create'
        | 'update'
        | 'add'
        | 'unchanged'
        | 'delete'
        | 'remove'
        | 'command'
        | 'manual';
    content: string;
    note?: string;
}

/** 把 Skill 和 MCP 配置装到 Agent 工具 */
export interface AgentInstallBridge {
    status: () => Promise<AgentInstallStatus>;
    preview: (
        options: AgentInstallSelection & { remove?: boolean }
    ) => Promise<{ files: AgentInstallPreviewFile[] }>;
    install: (options: AgentInstallSelection) => Promise<AgentInstallStatus>;
    remove: (options: AgentInstallSelection) => Promise<AgentInstallStatus>;
}

export interface CliInstallStatus {
    platform: string;
    /** 启动脚本（Windows 是 dbdraft.cmd） */
    target: string;
    /** 写进 Agent MCP 配置的命令（完整路径，不依赖 PATH），后面再接 mcp --project ... */
    mcp: { command: string; args: string[] };
    supported: boolean;
    /** 不能安装的原因（开发模式、便携版、AppImage 等） */
    reason?: string;
    installed: boolean;
    /** Windows 为“当前用户的 PATH”，其他平台为链接路径 */
    location?: string;
    /** 同名链接或文件已存在时的说明 */
    conflict?: string;
    note?: string;
}

/** 把 dbdraft 命令加入 PATH 或移除 */
export interface CliInstallBridge {
    status: () => Promise<CliInstallStatus>;
    install: () => Promise<CliInstallStatus>;
    remove: () => Promise<CliInstallStatus>;
}

export interface RecentProject {
    path: string;
    name?: string;
    databaseType?: DatabaseType;
    tableCount?: number;
    openedAt?: string;
    exists?: boolean;
}

export interface ProjectFilesBridge {
    /** Shows a save dialog; resolves to the chosen .chartdb path or null */
    chooseNewPath: (suggestedName: string) => Promise<string | null>;
    chooseOpen: () => Promise<string | null>;
    read: (path: string) => Promise<string>;
    write: (
        path: string,
        content: string
    ) => Promise<{ path: string; savedAt: string }>;
    recent: () => Promise<RecentProject[]>;
    removeRecent: (path: string) => Promise<boolean>;
    reveal: (path: string) => Promise<boolean>;
    /** A .chartdb path the app was launched with, consumed once */
    takePendingOpen: () => Promise<string | null>;
    /** 告诉主进程这个窗口打开、关闭了哪个项目；打开期间命令行不改写它 */
    opened?: (path: string) => Promise<boolean>;
    closed?: (path: string) => Promise<boolean>;
    onOpenRequest: (listener: (path: string) => void) => () => void;
    /** Main asks the renderer to flush pending saves before closing */
    setFlushHandler: (handler: (() => Promise<void>) | null) => void;
}

export const desktopBridge: DesktopBridge | undefined =
    typeof window !== 'undefined' ? window.chartdbDesktop : undefined;

export const directConnectDefaults: Partial<
    Record<DatabaseType, { port: number; user: string; database: string }>
> = {
    [DatabaseType.POSTGRESQL]: {
        port: 5432,
        user: 'postgres',
        database: 'postgres',
    },
    [DatabaseType.COCKROACHDB]: {
        port: 26257,
        user: 'root',
        database: 'defaultdb',
    },
    [DatabaseType.MYSQL]: { port: 3306, user: 'root', database: '' },
    [DatabaseType.MARIADB]: { port: 3306, user: 'root', database: '' },
    [DatabaseType.CLICKHOUSE]: {
        port: 8123,
        user: 'default',
        database: 'default',
    },
    // The file path goes in host; there is no port, user or password.
    [DatabaseType.SQLITE]: { port: 0, user: '', database: '' },
    [DatabaseType.SQL_SERVER]: { port: 1433, user: 'sa', database: 'master' },
    // database is the service name.
    [DatabaseType.ORACLE]: { port: 1521, user: 'system', database: 'FREEPDB1' },
};

export const supportsDirectConnect = (databaseType: DatabaseType): boolean =>
    !!desktopBridge && databaseType in directConnectDefaults;

/** Databases opened from a local file: the connection's host is the file path. */
export const isFileDatabase = (databaseType: DatabaseType): boolean =>
    databaseType === DatabaseType.SQLITE;
