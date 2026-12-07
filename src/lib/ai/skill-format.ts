export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const errorText = (e: unknown) =>
    (e instanceof Error ? e.message : String(e)).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
    );

export const SKILL_DATABASES: { id: string; label: string }[] = [
    { id: 'generic', label: '通用' },
    { id: 'mysql', label: 'MySQL' },
    { id: 'mariadb', label: 'MariaDB' },
    { id: 'postgresql', label: 'PostgreSQL' },
    { id: 'sql_server', label: 'SQL Server' },
    { id: 'oracle', label: 'Oracle' },
    { id: 'sqlite', label: 'SQLite' },
    { id: 'clickhouse', label: 'ClickHouse' },
    { id: 'cockroachdb', label: 'CockroachDB' },
];

export interface SkillDraft {
    name: string;
    description: string;
    /** Empty means every database type. */
    databases: string[];
    body: string;
}

const unquote = (value: string) => {
    if (/^".*"$/.test(value)) {
        try {
            return JSON.parse(value) as string;
        } catch {
            return value.slice(1, -1);
        }
    }
    return value.replace(/^'|'$/g, '');
};

export const parseSkillContent = (content: string): SkillDraft => {
    const text = content.replace(/^\uFEFF/, '');
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
    const draft: SkillDraft = {
        name: '',
        description: '',
        databases: [],
        body: match ? text.slice(match[0].length) : text,
    };
    if (!match) return draft;
    for (const line of match[1].split(/\r?\n/)) {
        const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
        if (!m) continue;
        const value = m[2].trim();
        if (m[1] === 'name') draft.name = unquote(value);
        else if (m[1] === 'description') draft.description = unquote(value);
        else if (m[1] === 'databases') {
            draft.databases = value
                .replace(/^\[|\]$/g, '')
                .split(',')
                .map((v) => unquote(v.trim()))
                .filter((v) => SKILL_DATABASES.some((d) => d.id === v));
        }
    }
    return draft;
};

const yamlScalar = (value: string) =>
    /^[\s'"[\]{}>|*&!%@`#,-]|:\s|\s#|\s$/.test(value) || value.includes('\n')
        ? JSON.stringify(value.replace(/\s*\n\s*/g, ' '))
        : value;

export const composeSkillContent = (draft: SkillDraft) =>
    [
        '---',
        `name: ${draft.name.trim()}`,
        `description: ${yamlScalar(draft.description.trim())}`,
        ...(draft.databases.length
            ? [`databases: [${draft.databases.join(', ')}]`]
            : []),
        '---',
        '',
        draft.body.replace(/^\s*\n/, ''),
    ].join('\n');

export const databasesLabel = (databases: string[] | null | undefined) =>
    databases?.length
        ? databases
              .map(
                  (id) => SKILL_DATABASES.find((d) => d.id === id)?.label ?? id
              )
              .join('、')
        : '所有数据库';
