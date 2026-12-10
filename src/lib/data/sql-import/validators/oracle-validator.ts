/**
 * Oracle SQL Validator
 * Validates Oracle SQL syntax and provides helpful error messages
 */

import type {
    ValidationResult,
    ValidationError,
    ValidationWarning,
} from './postgresql-validator';

/**
 * Validates Oracle SQL syntax
 * @param sql - The Oracle SQL to validate
 * @returns ValidationResult with errors, warnings, and optional fixed SQL
 */
export function validateOracleDialect(sql: string): ValidationResult {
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

    // Check for common Oracle syntax patterns
    const lines = sql.split('\n');
    let tableCount = 0;

    lines.forEach((line, index) => {
        const trimmedLine = line.trim();

        // Count CREATE TABLE statements
        if (trimmedLine.match(/^\s*CREATE\s+TABLE/i)) {
            tableCount++;
        }

        // Check for syntax from other databases that won't work in Oracle
        if (trimmedLine.includes('AUTO_INCREMENT')) {
            warnings.push({
                message: `第 ${index + 1} 行：AUTO_INCREMENT 是 MySQL 语法，Oracle 请用 GENERATED AS IDENTITY。`,
                type: 'compatibility',
            });
        }

        if (trimmedLine.includes('SERIAL')) {
            warnings.push({
                message: `第 ${index + 1} 行：SERIAL 是 PostgreSQL 语法，Oracle 请用 GENERATED AS IDENTITY。`,
                type: 'compatibility',
            });
        }

        if (trimmedLine.match(/\bIDENTITY\s*\(\s*\d+\s*,\s*\d+\s*\)/i)) {
            warnings.push({
                message: `第 ${index + 1} 行：IDENTITY(seed, increment) 是 SQL Server 语法，Oracle 请用 GENERATED AS IDENTITY。`,
                type: 'compatibility',
            });
        }

        // Check for MySQL-specific types
        if (trimmedLine.match(/\bTINYINT\b/i)) {
            warnings.push({
                message: `第 ${index + 1} 行：TINYINT 不是 Oracle 的类型，可改用 NUMBER(3)。`,
                type: 'compatibility',
            });
        }

        if (trimmedLine.match(/\bMEDIUMINT\b/i)) {
            warnings.push({
                message: `第 ${index + 1} 行：MEDIUMINT 不是 Oracle 的类型，可改用 NUMBER(7)。`,
                type: 'compatibility',
            });
        }

        // Check for SQL Server-specific types
        if (trimmedLine.match(/\bNVARCHAR\s*\(\s*max\s*\)/i)) {
            warnings.push({
                message: `第 ${index + 1} 行：NVARCHAR(max) 是 SQL Server 语法，Oracle 请用 NCLOB。`,
                type: 'compatibility',
            });
        }

        if (trimmedLine.match(/\bVARCHAR\s*\(\s*max\s*\)/i)) {
            warnings.push({
                message: `第 ${index + 1} 行：VARCHAR(max) 是 SQL Server 语法，Oracle 请用 CLOB。`,
                type: 'compatibility',
            });
        }

        if (trimmedLine.match(/\bUNIQUEIDENTIFIER\b/i)) {
            warnings.push({
                message: `第 ${index + 1} 行：UNIQUEIDENTIFIER 是 SQL Server 语法，Oracle 请用 RAW(16) 或 SYS_GUID()。`,
                type: 'compatibility',
            });
        }

        if (trimmedLine.match(/\bDATETIME2\b/i)) {
            warnings.push({
                message: `第 ${index + 1} 行：DATETIME2 是 SQL Server 语法，Oracle 请用 TIMESTAMP。`,
                type: 'compatibility',
            });
        }

        // Check for PostgreSQL-specific syntax
        if (trimmedLine.match(/\bJSONB\b/i)) {
            warnings.push({
                message: `第 ${index + 1} 行：JSONB 是 PostgreSQL 语法，Oracle 21c 及以上请用 JSON，更早的版本用 CLOB。`,
                type: 'compatibility',
            });
        }

        if (trimmedLine.match(/::/)) {
            warnings.push({
                message: `第 ${index + 1} 行：:: 类型转换是 PostgreSQL 专有写法，Oracle 请用 CAST()。`,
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
