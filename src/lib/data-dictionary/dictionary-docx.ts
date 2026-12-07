import type { DictGroup, DictTable } from './dictionary-model';

export interface DocxOptions {
    title: string;
    databaseLabel: string;
    includeIndexes: boolean;
    includeRelations: boolean;
    /** AI or hand-written business descriptions, keyed by table id */
    descriptions?: Record<string, string>;
}

const FONT = 'Microsoft YaHei';
const HEADER_FILL = 'E8EEF7';

export const buildDictionaryDocx = async (
    groups: DictGroup[],
    options: DocxOptions
): Promise<Blob> => {
    const {
        AlignmentType,
        BorderStyle,
        Document,
        HeadingLevel,
        Packer,
        Paragraph,
        ShadingType,
        Table,
        TableCell,
        TableRow,
        TextRun,
        WidthType,
    } = await import('docx');

    const border = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' };
    const borders = {
        top: border,
        bottom: border,
        left: border,
        right: border,
        insideHorizontal: border,
        insideVertical: border,
    };

    const cell = (text: string, header = false, width?: number) =>
        new TableCell({
            ...(width
                ? { width: { size: width, type: WidthType.PERCENTAGE } }
                : {}),
            ...(header
                ? {
                      shading: {
                          type: ShadingType.CLEAR,
                          color: 'auto',
                          fill: HEADER_FILL,
                      },
                  }
                : {}),
            margins: { top: 40, bottom: 40, left: 80, right: 80 },
            children: text.split('\n').map(
                (line) =>
                    new Paragraph({
                        children: [
                            new TextRun({
                                text: line,
                                bold: header,
                                size: 18,
                            }),
                        ],
                    })
            ),
        });

    const grid = (headers: [string, number][], rows: string[][]) =>
        new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            borders,
            rows: [
                new TableRow({
                    tableHeader: true,
                    children: headers.map(([text, width]) =>
                        cell(text, true, width)
                    ),
                }),
                ...rows.map(
                    (row) =>
                        new TableRow({
                            children: row.map((text, i) =>
                                cell(text, false, headers[i][1])
                            ),
                        })
                ),
            ],
        });

    const paragraph = (text: string, options: { muted?: boolean } = {}) =>
        new Paragraph({
            spacing: { after: 120 },
            children: [
                new TextRun({
                    text,
                    size: 20,
                    ...(options.muted ? { color: '666666' } : {}),
                }),
            ],
        });

    const label = (text: string) =>
        new Paragraph({
            spacing: { before: 160, after: 80 },
            children: [new TextRun({ text, bold: true, size: 20 })],
        });

    const tableCount = groups.reduce((sum, g) => sum + g.tables.length, 0);
    const children: (
        | InstanceType<typeof Paragraph>
        | InstanceType<typeof Table>
    )[] = [
        new Paragraph({
            heading: HeadingLevel.TITLE,
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: options.title })],
        }),
        new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 240 },
            children: [
                new TextRun({
                    text: `${options.databaseLabel} · ${tableCount} 张表 · 生成于 ${new Date().toLocaleString()}`,
                    size: 20,
                    color: '666666',
                }),
            ],
        }),
        new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [new TextRun({ text: '表清单' })],
        }),
        grid(
            [
                ['序号', 8],
                ['表名', 30],
                ['分组', 20],
                ['说明', 42],
            ],
            groups
                .flatMap((g) => g.tables.map((t) => ({ g, t })))
                .map(({ g, t }, i) => [
                    String(i + 1),
                    `${t.label}${t.isView ? '（视图）' : ''}`,
                    g.name ?? '未分组',
                    t.comment,
                ])
        ),
    ];

    const tableSection = (table: DictTable, number: string) => {
        children.push(
            new Paragraph({
                heading: HeadingLevel.HEADING_2,
                children: [
                    new TextRun({
                        text: `${number} ${table.label}${table.comment ? `（${table.comment}）` : ''}${table.isView ? ' [视图]' : ''}`,
                    }),
                ],
            })
        );
        const description = options.descriptions?.[table.id]?.trim();
        if (description) {
            description
                .split(/\n+/)
                .forEach((line) => children.push(paragraph(line)));
        }
        children.push(
            grid(
                [
                    ['序号', 6],
                    ['字段名', 18],
                    ['类型', 16],
                    ['可空', 7],
                    ['键', 9],
                    ['默认值', 14],
                    ['说明', 30],
                ],
                table.fields.map((f, i) => [
                    String(i + 1),
                    f.name,
                    f.type,
                    f.nullable ? '是' : '否',
                    [
                        f.primaryKey ? '主键' : '',
                        f.unique && !f.primaryKey ? '唯一' : '',
                        f.increment ? '自增' : '',
                    ]
                        .filter(Boolean)
                        .join('、'),
                    f.default,
                    f.comment,
                ])
            )
        );
        const indexes = table.indexes.filter((index) => !index.primary);
        if (options.includeIndexes && indexes.length) {
            children.push(label('索引'));
            children.push(
                grid(
                    [
                        ['索引名', 35],
                        ['字段', 45],
                        ['唯一', 20],
                    ],
                    indexes.map((index) => [
                        index.name,
                        index.columns.join(', '),
                        index.unique ? '是' : '否',
                    ])
                )
            );
        }
        if (options.includeRelations && table.relations.length) {
            children.push(label('关联关系'));
            table.relations.forEach((line) => children.push(paragraph(line)));
        }
    };

    groups.forEach((group, groupIndex) => {
        children.push(
            new Paragraph({
                heading: HeadingLevel.HEADING_1,
                pageBreakBefore: true,
                children: [
                    new TextRun({
                        text: `${groupIndex + 1} ${group.name ?? '未分组'}`,
                    }),
                ],
            })
        );
        if (group.comment)
            children.push(paragraph(group.comment, { muted: true }));
        group.tables.forEach((table, tableIndex) =>
            tableSection(table, `${groupIndex + 1}.${tableIndex + 1}`)
        );
    });

    const document = new Document({
        creator: 'DBDraft',
        title: options.title,
        styles: {
            default: {
                document: { run: { font: FONT } },
                heading1: { run: { font: FONT, size: 32, bold: true } },
                heading2: { run: { font: FONT, size: 26, bold: true } },
                title: { run: { font: FONT, size: 40, bold: true } },
            },
        },
        sections: [{ children }],
    });
    return Packer.toBlob(document);
};
