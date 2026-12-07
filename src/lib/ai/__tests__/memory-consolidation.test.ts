import { describe, expect, it } from 'vitest';
import {
    applyConsolidationTo,
    buildConsolidationInput,
    buildTranscript,
    describeEditsAfterApply,
    parseConsolidation,
} from '../memory-consolidation';
import {
    projectMemoryText,
    searchMemory,
    textSimilarity,
} from '../project-memory';
import type { ChatState } from '../ai-chat-store';
import type { ProjectAiSettings } from '@/lib/desktop/project/project-file';
import type { DBTable } from '@/lib/domain/db-table';
import { DatabaseType } from '@/lib/domain/database-type';
import type { DataType } from '@/lib/data/data-types/data-types';

const NOW = '2026-12-07T08:00:00.000Z';

const baseAi = (): ProjectAiSettings => ({
    enabled: true,
    memories: [
        {
            id: 'u1',
            text: '业务表前缀为 biz_',
            source: 'user',
            createdAt: '2026-11-01T00:00:00Z',
        },
        {
            id: 'a1',
            text: '金额用 decimal(18,2)',
            source: 'ai',
            createdAt: '2026-11-02T00:00:00Z',
        },
        {
            id: 'a2',
            text: '状态字段用 tinyint',
            source: 'auto',
            createdAt: '2026-11-03T00:00:00Z',
        },
    ],
});

const table = (name: string, fields: [string, string][]): DBTable =>
    ({
        id: name,
        name,
        x: 0,
        y: 0,
        isView: false,
        createdAt: 0,
        indexes: [],
        color: '#fff',
        fields: fields.map(([fieldName, type]) => ({
            id: fieldName,
            name: fieldName,
            type: { id: type, name: type } as DataType,
            primaryKey: false,
            unique: false,
            nullable: true,
            createdAt: 0,
        })),
    }) as DBTable;

describe('parseConsolidation', () => {
    it('reads fenced JSON and drops malformed operations', () => {
        const result = parseConsolidation(
            '```json\n' +
                JSON.stringify({
                    archive: {
                        title: '售后退款表',
                        summary: '设计了 biz_refund',
                        decisions: ['退款金额用 decimal(18,2)', ''],
                        tables: ['biz_refund'],
                    },
                    memories: [
                        { op: 'add', text: '新表都要 created_at' },
                        { op: 'update', id: 'a1' },
                        { op: 'remove', id: 'a2', reason: '重复' },
                        { op: 'explode', id: 'x' },
                    ],
                    used: ['u1', 3],
                }) +
                '\n```'
        );
        expect(result.archive).toEqual({
            title: '售后退款表',
            summary: '设计了 biz_refund',
            decisions: ['退款金额用 decimal(18,2)'],
            tables: ['biz_refund'],
        });
        expect(result.ops).toEqual([
            { op: 'add', text: '新表都要 created_at' },
            { op: 'remove', id: 'a2', reason: '重复' },
        ]);
        expect(result.used).toEqual(['u1']);
    });

    it('accepts a null archive and rejects non-JSON', () => {
        expect(
            parseConsolidation('{"archive": null, "memories": []}').archive
        ).toBeNull();
        expect(() => parseConsolidation('没有内容')).toThrow();
    });
});

describe('applyConsolidationTo', () => {
    it('adds, updates, demotes and protects user memories', () => {
        const { ai, changes, archive } = applyConsolidationTo(
            baseAi(),
            {
                archive: {
                    title: '退款表',
                    summary: '连接串 jdbc:mysql://root:pa55@db/x',
                    decisions: [],
                    tables: ['biz_refund'],
                },
                ops: [
                    { op: 'add', text: '新表都要 created_at、updated_at' },
                    { op: 'add', text: '金额用 decimal(18,2)' },
                    { op: 'add', text: '金额统一用 decimal(18,2)。' },
                    { op: 'update', id: 'a1', text: '金额统一 decimal(18,2)' },
                    { op: 'remove', id: 'u1' },
                    { op: 'demote', id: 'a2' },
                    { op: 'update', id: 'missing', text: 'x' },
                ],
                used: ['u1'],
            },
            NOW
        );
        expect(changes.map((c) => c.op)).toEqual(['add', 'update', 'demote']);
        expect(ai.memories?.map((m) => [m.id, m.text])).toEqual([
            ['u1', '业务表前缀为 biz_'],
            ['a1', '金额统一 decimal(18,2)'],
            [expect.any(String), '新表都要 created_at、updated_at'],
        ]);
        expect(ai.memories?.[2].source).toBe('auto');
        expect(ai.memories?.[0]).toMatchObject({
            useCount: 1,
            lastUsedAt: NOW,
        });
        expect(archive?.summary).not.toContain('pa55');
        expect(archive?.decisions).toEqual([
            '（原长期记忆）状态字段用 tinyint',
        ]);
        expect(ai.archives).toHaveLength(1);
    });

    it('creates a digest for demoted memories alone', () => {
        const { archive } = applyConsolidationTo(
            baseAi(),
            { archive: null, ops: [{ op: 'demote', id: 'a1' }], used: [] },
            NOW
        );
        expect(archive?.title).toBe('长期记忆降级');
    });
});

describe('textSimilarity', () => {
    it('flags rewording but keeps related conventions apart', () => {
        expect(
            textSimilarity(
                '退款原因拆两个字段：reason_code tinyint 存结构化枚举（用于统计）',
                '退款原因拆两个字段：reason_code tinyint 存结构化枚举（便于统计）'
            )
        ).toBeGreaterThanOrEqual(0.8);
        expect(
            textSimilarity(
                '索引名统一 idx_表名_字段名',
                '唯一索引名统一 uk_表名_字段名'
            )
        ).toBeLessThan(0.8);
    });
});

describe('describeEditsAfterApply', () => {
    it('reports type changes, added and removed fields', () => {
        const edits = describeEditsAfterApply(
            [
                {
                    name: 'biz_refund',
                    fields: [
                        { name: 'id', type: 'bigint' },
                        { name: 'reason', type: 'varchar' },
                        { name: 'memo', type: 'text' },
                    ],
                },
                { name: 'biz_gone', fields: [] },
            ],
            [
                table('biz_refund', [
                    ['id', 'bigint'],
                    ['reason', 'text'],
                    ['created_at', 'datetime'],
                ]),
            ],
            DatabaseType.MYSQL
        );
        expect(edits).toEqual([
            'biz_refund.reason 类型 varchar 改为 text',
            '删除了 biz_refund.memo',
            '给 biz_refund 新增了 created_at datetime',
            '删除了表 biz_gone',
        ]);
    });
});

describe('buildTranscript', () => {
    it('summarizes messages and proposal outcomes from an offset', () => {
        const chat: ChatState = {
            status: 'idle',
            proposalCount: 1,
            items: [
                { kind: 'user', id: '0', text: '旧消息', images: [] },
                {
                    kind: 'user',
                    id: '1',
                    text: '加退款表',
                    images: [],
                    files: [{ name: 'a.sql', size: 1 }],
                },
                {
                    kind: 'tool',
                    id: '2',
                    callId: 'c',
                    name: 'get_tables',
                    args: '{}',
                },
                { kind: 'proposal', id: '3', proposalId: 'p' },
            ],
            proposals: {
                p: {
                    id: 'p',
                    number: 1,
                    summary: '新增 biz_refund',
                    items: [],
                    status: 'discarded',
                    selected: {},
                    appliedItemIds: [],
                    createdAt: 0,
                },
            },
        };
        expect(buildTranscript(chat, 1, [], DatabaseType.MYSQL)).toBe(
            '用户：加退款表（附件：a.sql）\n提案 #1（已放弃）：新增 biz_refund'
        );
    });

    it('marks the memory budget when exceeded', () => {
        const ai = baseAi();
        ai.memories![0].text = 'x'.repeat(3100);
        expect(buildConsolidationInput(ai, '用户：hi', 'mysql')).toContain(
            '已超出预算'
        );
    });
});

describe('cold memory', () => {
    const ai: ProjectAiSettings = {
        ...baseAi(),
        archives: [
            {
                id: 'r1',
                title: '售后退款表',
                summary: '新增 biz_refund，与订单多对一',
                decisions: ['退款原因用 varchar(500)，因为客服会写长文本'],
                tables: ['biz_refund'],
                createdAt: '2026-12-01T00:00:00Z',
            },
            {
                id: 'r2',
                title: '优惠券',
                summary: '调整 mkt_coupon_template',
                decisions: [],
                tables: ['mkt_coupon_template'],
                createdAt: '2026-12-02T00:00:00Z',
            },
        ],
    };

    it('finds digests by Chinese and table-name keywords', () => {
        const hits = searchMemory(ai, '退款原因 为什么');
        expect(hits[0]).toMatchObject({ kind: 'archive', id: 'r1' });
        expect(searchMemory(ai, 'mkt_coupon_template')[0].id).toBe('r2');
        expect(searchMemory(ai, '库存')).toEqual([]);
    });

    it('lists recent digest titles in the memory block', () => {
        expect(projectMemoryText(ai)).toContain(
            '历史对话摘要：共 2 条，需要时用 search_memory 查询。最近：2026-12-02 优惠券；2026-12-01 售后退款表'
        );
    });
});
