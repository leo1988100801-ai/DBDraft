/**
 * SQL Server SQL Validator
 * Validates SQL Server (T-SQL) syntax and provides helpful error messages
 */

import type {
    ValidationResult,
    ValidationError,
    ValidationWarning,
} from './postgresql-validator';

/**
 * Validates SQL Server SQL syntax
 * @param sql - The SQL Server SQL to validate
 * @returns ValidationResult with errors, warnings, and optional fixed SQL
 */
export function validateSQLServerDialect(sql: string): ValidationResult {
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

    // TODO: Implement SQL Server-specific validation
    // For now, just do basic checks

    // Check for common SQL Server syntax patterns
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
        if (trimmedLine.match(/^\s*CREATE\s+(OR\s+ALTER\s+)?VIEW/i)) {
            viewCount++;
        }

        // Check for syntax from other databases that won't work in SQL Server
        if (trimmedLine.includes('AUTO_INCREMENT')) {
            warnings.push({
                message: `第 ${index + 1} 行：AUTO_INCREMENT 是 MySQL 语法，SQL Server 请用 IDENTITY。`,
                type: 'compatibility',
            });
        }

        if (trimmedLine.includes('SERIAL')) {
            warnings.push({
                message: `第 ${index + 1} 行：SERIAL 是 PostgreSQL 语法，SQL Server 请用 IDENTITY。`,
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
