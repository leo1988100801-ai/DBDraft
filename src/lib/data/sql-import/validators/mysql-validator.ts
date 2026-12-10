/**
 * MySQL SQL Validator
 * Validates MySQL SQL syntax and provides helpful error messages
 */

import type {
    ValidationResult,
    ValidationError,
    ValidationWarning,
} from './postgresql-validator';

/**
 * Validates MySQL SQL syntax
 * @param sql - The MySQL SQL to validate
 * @returns ValidationResult with errors, warnings, and optional fixed SQL
 */
export function validateMySQLDialect(sql: string): ValidationResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationWarning[] = [];

    // First check if the SQL is empty or just whitespace
    if (!sql || !sql.trim()) {
        errors.push({
            line: 1,
            message: 'SQL 脚本是空的',
            type: 'syntax',
            suggestion: '请粘贴要导入的 CREATE TABLE 语句',
        });
        return {
            isValid: false,
            errors,
            warnings,
            tableCount: 0,
        };
    }

    // TODO: Implement MySQL-specific validation
    // For now, just do basic checks

    // Check for common MySQL syntax patterns
    const lines = sql.split('\n');
    let tableCount = 0;
    let viewCount = 0;

    lines.forEach((line, index) => {
        const trimmedLine = line.trim();

        // Count CREATE TABLE statements
        if (trimmedLine.match(/^\s*CREATE\s+TABLE/i)) {
            tableCount++;
        }

        // Count CREATE VIEW statements
        if (trimmedLine.match(/^\s*CREATE\s+(OR\s+REPLACE\s+)?VIEW/i)) {
            viewCount++;
        }

        // Check for PostgreSQL-specific syntax that won't work in MySQL
        if (trimmedLine.includes('SERIAL')) {
            warnings.push({
                message: `第 ${index + 1} 行：SERIAL 是 PostgreSQL 语法，MySQL 请用 AUTO_INCREMENT。`,
                type: 'compatibility',
            });
        }

        if (trimmedLine.match(/\[\w+\]/)) {
            warnings.push({
                message: `第 ${index + 1} 行：方括号是 SQL Server 语法，MySQL 请用反引号（\`）。`,
                type: 'compatibility',
            });
        }
    });

    // Add import summary message
    if (tableCount > 0 || viewCount > 0) {
        const parts: string[] = [];
        if (tableCount > 0) {
            parts.push(`${tableCount} 张表`);
        }
        if (viewCount > 0) {
            parts.push(`${viewCount} 个视图`);
        }
        warnings.unshift({
            message: `找到 ${parts.join('、')}，可以导入。`,
            type: 'compatibility',
        });
    }

    return {
        isValid: errors.length === 0,
        errors,
        warnings,
        tableCount,
        viewCount,
    };
}
