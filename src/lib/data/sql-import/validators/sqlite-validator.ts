/**
 * SQLite SQL Validator
 * Validates SQLite SQL syntax and provides helpful error messages
 */

import type {
    ValidationResult,
    ValidationError,
    ValidationWarning,
} from './postgresql-validator';

/**
 * Validates SQLite SQL syntax
 * @param sql - The SQLite SQL to validate
 * @returns ValidationResult with errors, warnings, and optional fixed SQL
 */
export function validateSQLiteDialect(sql: string): ValidationResult {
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

    // TODO: Implement SQLite-specific validation
    // For now, just do basic checks

    // Check for common SQLite syntax patterns
    const lines = sql.split('\n');
    let tableCount = 0;

    lines.forEach((line, index) => {
        const trimmedLine = line.trim();

        // Count CREATE TABLE statements
        if (trimmedLine.match(/^\s*CREATE\s+TABLE/i)) {
            tableCount++;
        }

        // Check for syntax from other databases that won't work in SQLite
        if (trimmedLine.match(/CREATE\s+SCHEMA/i)) {
            errors.push({
                line: index + 1,
                message: 'SQLite 不支持 CREATE SCHEMA',
                type: 'unsupported',
                suggestion: '请删掉创建 schema 的语句',
            });
        }

        if (trimmedLine.includes('ENUM(')) {
            warnings.push({
                message: `第 ${index + 1} 行：SQLite 不支持 ENUM 类型，请改用 CHECK 约束。`,
                type: 'compatibility',
            });
        }
    });

    return {
        isValid: errors.length === 0,
        errors,
        warnings,
        tableCount,
    };
}
