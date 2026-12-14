import React, { useMemo, useState } from 'react';
import {
    ChevronDown,
    ChevronRight,
    Pencil,
    RefreshCw,
    RotateCcw,
} from 'lucide-react';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Checkbox } from '@/components/checkbox/checkbox';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import { useChartDB } from '@/hooks/use-chartdb';
import { useProject } from '@/lib/desktop/project/project-store';
import {
    MAX_MAP_DOMAIN,
    MAX_MAP_SUMMARY,
    type ProjectSchemaMapEntry,
} from '@/lib/desktop/project/project-file';
import { resolveProjectModel, useAiSettings } from '@/lib/ai/ai-settings-store';
import { buildStructureMap } from '@/lib/ai/schema-map';
import {
    editMapEntry,
    mapDomains,
    resetMapEntry,
    setMapAuto,
    updateSchemaMap,
    useSchemaMapStatus,
} from '@/lib/ai/schema-map-semantic';
import {
    checkDatabases,
    getCheckHours,
    isDbCheckRunning,
    loadDbState,
    setCheckHours,
    useDbCheckVersion,
} from '@/lib/ai/schema-map-db';
import { localMinute, schemaSearchTerms } from '@/lib/ai/schema-search';

const CHECK_OPTIONS: [string, string][] = [
    ['0', '不检查'],
    ['6', '每 6 小时'],
    ['12', '每 12 小时'],
    ['24', '每天'],
    ['72', '每 3 天'],
    ['168', '每周'],
];

const UNGENERATED = '（未生成）';
/** 每个业务域展开时最多渲染的行数，表很多时避免一次生成几万个节点。 */
const MAX_GROUP_ROWS = 200;

const splitTerms = (text: string) =>
    text
        .split(/[,，、;；\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);

interface Row {
    key: string;
    comment?: string;
    fingerprint: string;
    entry?: ProjectSchemaMapEntry;
}

const EntryEditor: React.FC<{
    row: Row;
    domains: string[];
    onSave: (patch: {
        summary: string;
        domain: string;
        terms: string[];
    }) => void;
    onCancel: () => void;
}> = ({ row, domains, onSave, onCancel }) => {
    const [summary, setSummary] = useState(row.entry?.summary ?? '');
    const [domain, setDomain] = useState(row.entry?.domain ?? '');
    const [terms, setTerms] = useState(row.entry?.terms.join('、') ?? '');
    return (
        <div className="flex flex-col gap-1.5 rounded-md border p-2">
            <div className="text-xs font-medium">{row.key}</div>
            <Input
                autoFocus
                value={summary}
                maxLength={MAX_MAP_SUMMARY}
                className="h-8 text-sm"
                placeholder="业务说明：这张表存什么、一行代表什么"
                onChange={(e) => setSummary(e.target.value)}
                data-testid="schema-map-edit-summary"
            />
            <div className="flex gap-1.5">
                <Input
                    value={domain}
                    maxLength={MAX_MAP_DOMAIN}
                    list="schema-map-domains"
                    className="h-8 w-36 text-sm"
                    placeholder="业务域"
                    onChange={(e) => setDomain(e.target.value)}
                    data-testid="schema-map-edit-domain"
                />
                <datalist id="schema-map-domains">
                    {domains.map((d) => (
                        <option key={d} value={d} />
                    ))}
                </datalist>
                <Input
                    value={terms}
                    className="h-8 flex-1 text-sm"
                    placeholder="业务词，用顿号或逗号分隔"
                    onChange={(e) => setTerms(e.target.value)}
                    data-testid="schema-map-edit-terms"
                />
            </div>
            <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">
                    保存后标为手工，自动生成不再覆盖
                </span>
                <Button
                    size="sm"
                    className="ml-auto h-7"
                    onClick={() =>
                        onSave({ summary, domain, terms: splitTerms(terms) })
                    }
                    data-testid="schema-map-edit-save"
                >
                    保存
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    className="h-7"
                    onClick={onCancel}
                >
                    取消
                </Button>
            </div>
        </div>
    );
};

/** “项目规范、记忆与文件”里的库表地图：按业务域查看、修改，手动更新和检查真实库。 */
export const SchemaMapTab: React.FC = () => {
    const { currentDiagram } = useChartDB();
    const project = useProject();
    const projectId = project?.project.id ?? '';
    const ai = project?.project.ai;
    const entries = useMemo(() => ai?.schemaMap?.entries ?? [], [ai]);
    const { settings } = useAiSettings();
    const model = resolveProjectModel(settings, ai);
    const status = useSchemaMapStatus(projectId);
    const dbVersion = useDbCheckVersion();
    const dbState = useMemo(
        () => loadDbState(projectId),
        // 检查结果存在本机存储里，只在检查完成后重新读取。
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [projectId, dbVersion]
    );
    const checking = isDbCheckRunning(projectId);
    const [filter, setFilter] = useState('');
    const [expanded, setExpanded] = useState<Set<string>>(new Set());
    const [editing, setEditing] = useState<string>();

    const structure = useMemo(
        () => buildStructureMap(currentDiagram),
        // 只在表变化时重算。
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [currentDiagram.tables, currentDiagram.relationships]
    );
    const byTable = useMemo(
        () => new Map(entries.map((e) => [e.table, e])),
        [entries]
    );
    const domains = useMemo(() => mapDomains(entries), [entries]);
    const check = dbState.checks.find((c) => !c.error);
    const diffTables = new Set([
        ...(check?.diff?.tables.map((t) => t.table) ?? []),
        ...(check?.diff?.designOnlyTables ?? []),
    ]);

    const groups = useMemo(() => {
        const terms = schemaSearchTerms(filter);
        const rows: Row[] = structure
            .map((s) => ({
                key: s.key,
                comment: s.comment,
                fingerprint: s.fingerprint,
                entry: byTable.get(s.key),
            }))
            .filter((row) => {
                if (!terms.length) return true;
                const text = [
                    row.key,
                    row.comment,
                    row.entry?.summary,
                    row.entry?.domain,
                    ...(row.entry?.terms ?? []),
                ]
                    .join(' ')
                    .toLowerCase();
                return terms.some((t) => text.includes(t));
            });
        const map = new Map<string, Row[]>();
        for (const row of rows) {
            const domain = row.entry
                ? row.entry.domain || '未分类'
                : UNGENERATED;
            const list = map.get(domain);
            if (list) list.push(row);
            else map.set(domain, [row]);
        }
        return [...map.entries()].sort((a, b) =>
            a[0] === UNGENERATED
                ? 1
                : b[0] === UNGENERATED
                  ? -1
                  : b[1].length - a[1].length || a[0].localeCompare(b[0])
        );
    }, [structure, byTable, filter]);

    const stale = structure.filter((s) => {
        const e = byTable.get(s.key);
        return !e || (!e.manual && e.fingerprint !== s.fingerprint);
    }).length;

    const refresh = () =>
        void updateSchemaMap({
            projectId,
            diagram: currentDiagram,
            modelId: model?.id,
        });

    const toggle = (domain: string) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(domain)) next.delete(domain);
            else next.add(domain);
            return next;
        });

    return (
        <div className="flex flex-col gap-2">
            <div className="text-xs text-muted-foreground">
                帮助助手按业务说法找到表。结构部分随关系图实时计算；业务说明、业务域和业务词存在项目文件里；真实库的检查结果只存在本机。
            </div>
            <label className="flex items-start gap-2 text-sm">
                <Checkbox
                    className="mt-0.5"
                    checked={ai?.schemaMap?.auto !== false}
                    onCheckedChange={(v) => setMapAuto(v === true)}
                    data-testid="schema-map-auto"
                />
                <span>
                    结构变化后自动生成业务说明
                    <span className="block text-xs text-muted-foreground">
                        只把表名、注释、字段和关系发给当前模型，不发数据；只处理新表和结构变了的表，手工改过的不覆盖。
                    </span>
                </span>
            </label>
            <div className="flex items-center gap-2 text-xs">
                <span
                    className="text-muted-foreground"
                    data-testid="schema-map-status"
                >
                    {status.running
                        ? `正在生成 ${status.done} / ${status.total}`
                        : status.error
                          ? `上次生成出错：${status.error}`
                          : `共 ${structure.length} 张表，已整理 ${entries.length} 张${stale ? `，${stale} 张待更新` : ''}`}
                </span>
                <Button
                    size="sm"
                    variant="outline"
                    className="ml-auto h-7 gap-1"
                    disabled={status.running || !model || !stale}
                    title={model ? undefined : '还没有配置模型'}
                    onClick={refresh}
                    data-testid="schema-map-refresh"
                >
                    <RefreshCw className="size-3.5" />
                    立即更新
                </Button>
            </div>
            <div className="flex items-center gap-2 text-xs">
                <span className="shrink-0 text-muted-foreground">
                    检查真实库
                </span>
                <Select
                    value={String(getCheckHours())}
                    onValueChange={(v) => {
                        // 对话框关闭时下拉框会传来空值，不能当成“不检查”。
                        if (v) setCheckHours(Number(v));
                    }}
                >
                    <SelectTrigger
                        className="h-7 w-28 text-xs"
                        data-testid="schema-map-check-hours"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {CHECK_OPTIONS.map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                                {label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <span
                    className="min-w-0 flex-1 truncate text-muted-foreground"
                    data-testid="schema-map-db-status"
                >
                    {checking
                        ? '正在检查…'
                        : dbState.checks.length
                          ? dbState.checks
                                .map((c) =>
                                    c.error
                                        ? `${c.connection}：${c.error}`
                                        : `${c.connection}：${localMinute(c.checkedAt)}，${diffCount(c)}`
                                )
                                .join('；')
                          : dbState.checkedAt
                            ? '没有允许 AI 使用的连接'
                            : '还没检查过；只检查允许 AI 使用的连接'}
                </span>
                <Button
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1"
                    disabled={checking}
                    onClick={() =>
                        void checkDatabases({
                            projectId,
                            diagram: currentDiagram,
                        })
                    }
                    data-testid="schema-map-check"
                >
                    <RefreshCw className="size-3.5" />
                    立即检查
                </Button>
            </div>
            <Input
                value={filter}
                className="h-8 text-sm"
                placeholder="按表名、说明或业务词筛选"
                onChange={(e) => setFilter(e.target.value)}
                data-testid="schema-map-filter"
            />
            <div
                className="flex max-h-72 flex-col gap-1 overflow-y-auto"
                data-testid="schema-map-list"
            >
                {groups.length === 0 ? (
                    <div className="py-2 text-sm text-muted-foreground">
                        {structure.length ? '没有匹配的表' : '关系图里还没有表'}
                    </div>
                ) : null}
                {groups.map(([domain, rows]) => {
                    const open = !!filter.trim() || expanded.has(domain);
                    return (
                        <div key={domain} className="flex flex-col">
                            <button
                                type="button"
                                className="flex items-center gap-1 rounded px-1 py-0.5 text-left text-sm font-medium hover:bg-accent"
                                onClick={() => toggle(domain)}
                                data-testid="schema-map-domain"
                            >
                                {open ? (
                                    <ChevronDown className="size-3.5" />
                                ) : (
                                    <ChevronRight className="size-3.5" />
                                )}
                                {domain}
                                <span className="text-xs font-normal text-muted-foreground">
                                    {rows.length}
                                </span>
                            </button>
                            {open && rows.length > MAX_GROUP_ROWS ? (
                                <div className="py-1 pl-5 text-xs text-muted-foreground">
                                    只显示前 {MAX_GROUP_ROWS} 张，其余{' '}
                                    {rows.length - MAX_GROUP_ROWS}{' '}
                                    张请用上面的筛选查找
                                </div>
                            ) : null}
                            {open
                                ? rows.slice(0, MAX_GROUP_ROWS).map((row) =>
                                      editing === row.key ? (
                                          <EntryEditor
                                              key={row.key}
                                              row={row}
                                              domains={domains}
                                              onCancel={() =>
                                                  setEditing(undefined)
                                              }
                                              onSave={(patch) => {
                                                  editMapEntry(
                                                      currentDiagram,
                                                      row.key,
                                                      patch
                                                  );
                                                  setEditing(undefined);
                                              }}
                                          />
                                      ) : (
                                          <div
                                              key={row.key}
                                              className="group flex items-start gap-2 rounded py-1 pl-5 pr-1 text-sm hover:bg-accent"
                                              data-testid="schema-map-row"
                                          >
                                              <span className="min-w-0 flex-1 break-words">
                                                  <span className="font-mono text-xs">
                                                      {row.key}
                                                  </span>
                                                  {row.comment ? (
                                                      <span className="ml-1.5 text-xs text-muted-foreground">
                                                          {row.comment}
                                                      </span>
                                                  ) : null}
                                                  {row.entry?.summary ? (
                                                      <span className="block text-xs">
                                                          {row.entry.summary}
                                                      </span>
                                                  ) : null}
                                                  <span className="block text-[11px] text-muted-foreground">
                                                      {rowMeta(
                                                          row,
                                                          check?.tables[row.key]
                                                              ?.rows,
                                                          diffTables.has(
                                                              row.key
                                                          )
                                                      )}
                                                  </span>
                                              </span>
                                              {row.entry?.manual ? (
                                                  <button
                                                      type="button"
                                                      title="恢复自动生成"
                                                      className="text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100"
                                                      onClick={() =>
                                                          resetMapEntry(row.key)
                                                      }
                                                  >
                                                      <RotateCcw className="size-3.5" />
                                                  </button>
                                              ) : null}
                                              <button
                                                  type="button"
                                                  title="修改"
                                                  className="text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100"
                                                  onClick={() =>
                                                      setEditing(row.key)
                                                  }
                                                  data-testid="schema-map-edit"
                                              >
                                                  <Pencil className="size-3.5" />
                                              </button>
                                          </div>
                                      )
                                  )
                                : null}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

const diffCount = (check: ReturnType<typeof loadDbState>['checks'][number]) => {
    const diff = check.diff;
    if (!diff) return '没有差异信息';
    const parts = [
        diff.designOnlyTables.length
            ? `库里缺 ${diff.designOnlyTables.length} 张表`
            : '',
        diff.tables.length ? `${diff.tables.length} 张表字段不同` : '',
        diff.dbOnlyTables.length
            ? `库里另有 ${diff.dbOnlyTables.length} 张表`
            : '',
    ].filter(Boolean);
    return parts.length ? parts.join('、') : '与设计一致';
};

const rowMeta = (row: Row, rows: string | undefined, differs: boolean) =>
    [
        row.entry?.terms.length ? `业务词：${row.entry.terms.join('、')}` : '',
        row.entry?.manual ? '手工' : '',
        row.entry && row.entry.fingerprint !== row.fingerprint
            ? row.entry.manual
                ? '结构已变，说明可能过时'
                : '待更新'
            : '',
        rows ? `行数${rows}` : '',
        differs ? '与真实库不一致' : '',
    ]
        .filter(Boolean)
        .join(' · ');
