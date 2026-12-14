import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBField } from '@/lib/domain/db-field';
import type { DBTable } from '@/lib/domain/db-table';
import type {
    ProjectAiSettings,
    ProjectSchemaMapEntry,
} from '@/lib/desktop/project/project-file';

const store = vi.hoisted(() => ({
    id: 'p1',
    ai: undefined as ProjectAiSettings | undefined,
    saveDelays: [] as number[],
}));
const completeJson = vi.hoisted(() =>
    vi.fn(async (req: { user: string }) => {
        const keys = [...req.user.matchAll(/^## (\S+?)（/gm)].map((m) => m[1]);
        return {
            ok: true as const,
            text: JSON.stringify({
                tables: keys.map((k) => ({
                    table: k,
                    summary: `${k} 的说明`,
                    domain: '会员',
                    terms: ['用户', '用户', '客户'],
                })),
            }),
        };
    })
);

vi.mock('@/lib/desktop/desktop-bridge', () => ({
    desktopBridge: { ai: { completeJson } },
}));
vi.mock('@/lib/desktop/project/project-store', () => ({
    getProjectAi: () => store.ai,
    getProjectState: () => ({ project: { id: store.id } }),
    updateProjectAi: (patch: Partial<ProjectAiSettings>, delay = 0) => {
        store.saveDelays.push(delay);
        store.ai = { enabled: false, ...store.ai, ...patch };
    },
}));

const {
    editMapEntry,
    getSchemaMapStatus,
    mergeSemantic,
    parseSemantic,
    resetMapEntry,
    setMapAuto,
    staleTables,
    updateSchemaMap,
} = await import('../schema-map-semantic');
const { buildStructureMap } = await import('../schema-map');
const { parseAiSettings } = await import('@/lib/desktop/project/project-file');

let seq = 0;
const field = (name: string, extra: Partial<DBField> = {}): DBField => ({
    id: `f${++seq}`,
    name,
    type: { id: 'bigint', name: 'bigint' },
    primaryKey: false,
    unique: false,
    nullable: true,
    createdAt: 0,
    ...extra,
});

const table = (name: string, fields: DBField[]): DBTable => ({
    id: `t_${name}`,
    name,
    schema: 'public',
    x: 0,
    y: 0,
    fields,
    indexes: [],
    color: '',
    isView: false,
    createdAt: 0,
});

const diagram = (tables: DBTable[]): Diagram => ({
    id: 'd',
    name: '测试',
    databaseType: DatabaseType.POSTGRESQL,
    tables,
    relationships: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
});

const entry = (
    t: string,
    fingerprint: string,
    extra: Partial<ProjectSchemaMapEntry> = {}
): ProjectSchemaMapEntry => ({
    table: t,
    fingerprint,
    summary: '旧说明',
    domain: '旧域',
    terms: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
});

const users = table('users', [field('id', { primaryKey: true })]);
const orders = table('orders', [
    field('id', { primaryKey: true }),
    field('user_id', { comments: '下单用户' }),
]);

beforeEach(() => {
    store.id = 'p1';
    store.ai = { enabled: true };
    store.saveDelays = [];
    completeJson.mockClear();
});

describe('库表地图语义部分', () => {
    it('只挑出没有条目或结构变了的表，手工改过的保留', () => {
        const structure = buildStructureMap(diagram([users, orders]));
        const fp = new Map(structure.map((t) => [t.key, t.fingerprint]));
        expect(
            staleTables(structure, [
                entry('public.users', fp.get('public.users')!),
            ]).map((t) => t.key)
        ).toEqual(['public.orders']);
        expect(
            staleTables(structure, [
                entry('public.users', 'old'),
                entry('public.orders', 'old', { manual: true }),
            ]).map((t) => t.key)
        ).toEqual(['public.users']);
    });

    it('解析模型输出时忽略多余的表并去重、截断', () => {
        const raw = `下面是结果：\n{"tables":[{"table":"public.users","summary":"${'很'.repeat(300)}","domain":"会员","terms":["用户","用户","会员"]},{"table":"public.x","summary":"多余"}]}`;
        const result = parseSemantic(raw, new Set(['public.users']));
        expect([...result.keys()]).toEqual(['public.users']);
        const users = result.get('public.users')!;
        expect(users.summary.length).toBe(200);
        expect(users.terms).toEqual(['用户', '会员']);
        expect(() => parseSemantic('没有结果', new Set())).toThrow();
    });

    it('合并结果时不覆盖手工条目', () => {
        const merged = mergeSemantic(
            [entry('a', 'x', { manual: true })],
            new Map([
                ['a', { summary: '新', domain: '新', terms: [] }],
                ['b', { summary: '新 b', domain: '订单', terms: ['单'] }],
            ]),
            new Map([
                ['a', 'y'],
                ['b', 'z'],
            ]),
            'now'
        );
        expect(merged).toEqual([
            entry('a', 'x', { manual: true }),
            {
                table: 'b',
                fingerprint: 'z',
                summary: '新 b',
                domain: '订单',
                terms: ['单'],
                updatedAt: 'now',
            },
        ]);
    });

    it('后台更新只发结构，写回结果并清理已删除的表', async () => {
        store.ai = {
            enabled: true,
            schemaMap: {
                entries: [
                    entry('public.gone', 'x'),
                    entry('public.users', 'old', { manual: true }),
                ],
            },
        };
        await updateSchemaMap({
            projectId: 'p1',
            diagram: diagram([users, orders]),
            modelId: 'm1',
        });
        expect(completeJson).toHaveBeenCalledTimes(1);
        const request = completeJson.mock.calls[0][0] as unknown as {
            modelId: string;
            user: string;
        };
        expect(request.modelId).toBe('m1');
        expect(request.user).toContain('## public.orders（表）');
        expect(request.user).toContain('user_id bigint 下单用户');
        expect(request.user).toContain('已有业务域：旧域');
        expect(request.user).not.toContain('public.users（');
        const entries = store.ai.schemaMap!.entries;
        expect(entries.map((e) => e.table)).toEqual([
            'public.orders',
            'public.users',
        ]);
        expect(entries[0].summary).toBe('public.orders 的说明');
        expect(entries[1].manual).toBe(true);
        expect(getSchemaMapStatus('p1')).toMatchObject({
            running: false,
            done: 1,
            total: 1,
        });
    });

    it('没有模型或项目未开 AI 时不调用模型', async () => {
        await updateSchemaMap({
            projectId: 'p1',
            diagram: diagram([users]),
            modelId: undefined,
        });
        store.ai = { enabled: false };
        await updateSchemaMap({
            projectId: 'p1',
            diagram: diagram([users]),
            modelId: 'm1',
        });
        expect(completeJson).not.toHaveBeenCalled();
    });

    it('模型出错时记下错误，已写入的批次保留', async () => {
        const many = Array.from({ length: 30 }, (_, i) =>
            table(`t${i}`, [field('id', { primaryKey: true })])
        );
        completeJson.mockImplementationOnce(async (req) => {
            const keys = [...req.user.matchAll(/^## (\S+?)（/gm)].map(
                (m) => m[1]
            );
            return {
                ok: true as const,
                text: JSON.stringify({
                    tables: keys.map((k) => ({ table: k, summary: 's' })),
                }),
            };
        });
        completeJson.mockImplementationOnce(
            async () => ({ ok: false, error: '额度不足' }) as never
        );
        store.id = 'p2';
        await updateSchemaMap({
            projectId: 'p2',
            diagram: diagram(many),
            modelId: 'm1',
        });
        expect(store.ai!.schemaMap!.entries).toHaveLength(20);
        expect(getSchemaMapStatus('p2')).toMatchObject({
            running: false,
            done: 20,
            total: 30,
            error: '额度不足',
        });
    });

    it('分多批生成时限制写项目文件的次数，结束时立即保存', async () => {
        const many = Array.from({ length: 70 }, (_, i) =>
            table(`m${i}`, [field('id', { primaryKey: true })])
        );
        store.id = 'p3';
        await updateSchemaMap({
            projectId: 'p3',
            diagram: diagram(many),
            modelId: 'm1',
        });
        expect(completeJson).toHaveBeenCalledTimes(4);
        expect(store.ai!.schemaMap!.entries).toHaveLength(70);
        // 第一批立即保存，之后的批次推迟，最后再立即保存一次。
        expect(store.saveDelays[0]).toBe(0);
        expect(store.saveDelays.slice(1, -1).every((d) => d > 0)).toBe(true);
        expect(store.saveDelays.at(-1)).toBe(0);
    });

    it('表和关系没变时复用结构部分', () => {
        const d = diagram([users, orders]);
        const first = buildStructureMap(d);
        expect(buildStructureMap({ ...d, name: '改名' })).toBe(first);
        expect(buildStructureMap({ ...d, tables: [...d.tables!] })).not.toBe(
            first
        );
        expect(buildStructureMap({ ...d, relationships: [] })).not.toBe(first);
    });

    it('手工修改、恢复自动和关闭自动生成', () => {
        const d = diagram([users]);
        editMapEntry(d, 'public.users', {
            summary: ' 注册用户 ',
            domain: '会员',
            terms: ['会员', '会员', '客户'],
        });
        const [saved] = store.ai!.schemaMap!.entries;
        expect(saved).toMatchObject({
            summary: '注册用户',
            terms: ['会员', '客户'],
            manual: true,
            fingerprint: buildStructureMap(d)[0].fingerprint,
        });
        setMapAuto(false);
        expect(store.ai!.schemaMap!.auto).toBe(false);
        resetMapEntry('public.users');
        expect(store.ai!.schemaMap).toEqual({ entries: [], auto: false });
        setMapAuto(true);
        expect(store.ai!.schemaMap).toEqual({ entries: [] });
    });

    it('项目文件只保留合法的地图条目', () => {
        const ai = parseAiSettings({
            enabled: true,
            schemaMap: {
                auto: false,
                entries: [
                    entry('b', 'x', { terms: Array(20).fill('词') }),
                    entry('a', 'y', { manual: true }),
                    entry('a', 'dup'),
                    { table: 'c' },
                    'bad',
                ],
            },
        });
        expect(ai?.schemaMap?.auto).toBe(false);
        expect(ai?.schemaMap?.entries.map((e) => e.table)).toEqual(['a', 'b']);
        expect(ai?.schemaMap?.entries[0].manual).toBe(true);
        expect(ai?.schemaMap?.entries[1].terms).toHaveLength(12);
        expect(parseAiSettings({ enabled: true })?.schemaMap).toBeUndefined();
    });
});
