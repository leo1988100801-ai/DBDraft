import { describe, expect, it } from 'vitest';
import {
    composeSkillContent,
    databasesLabel,
    parseSkillContent,
} from '../skill-format';

describe('skill format', () => {
    it('round-trips frontmatter and body', () => {
        const content = composeSkillContent({
            name: 'team-naming',
            description: '命名约定: 表名前缀',
            databases: ['mysql', 'mariadb'],
            body: '# 约定\n\n- 表名带前缀\n',
        });
        expect(content).toBe(
            '---\nname: team-naming\ndescription: "命名约定: 表名前缀"\ndatabases: [mysql, mariadb]\n---\n\n# 约定\n\n- 表名带前缀\n'
        );
        expect(parseSkillContent(content)).toEqual({
            name: 'team-naming',
            description: '命名约定: 表名前缀',
            databases: ['mysql', 'mariadb'],
            body: '\n# 约定\n\n- 表名带前缀\n',
        });
    });

    it('treats a file without frontmatter as body only', () => {
        expect(parseSkillContent('# 标题')).toEqual({
            name: '',
            description: '',
            databases: [],
            body: '# 标题',
        });
    });

    it('labels databases in Chinese', () => {
        expect(databasesLabel(null)).toBe('所有数据库');
        expect(databasesLabel(['mysql', 'sql_server'])).toBe(
            'MySQL、SQL Server'
        );
    });
});
