/**
 * SQL Validator for pre-import validation
 * Provides user-friendly error messages for common SQL syntax issues
 */

export interface ValidationResult {
    isValid: boolean;
    errors: ValidationError[];
    warnings: ValidationWarning[];
    fixedSQL?: string;
    tableCount?: number;
    viewCount?: number;
    relationshipCount?: number;
}

export interface ValidationError {
    line: number;
    column?: number;
    message: string;
    type: 'syntax' | 'unsupported' | 'parser';
    suggestion?: string;
}

export interface ValidationWarning {
    message: string;
    type: 'compatibility' | 'data_loss' | 'performance';
}

/**
 * Pre-validates SQL before attempting to parse
 * Detects common syntax errors and provides helpful feedback
 */
export function validatePostgreSQLDialect(sql: string): ValidationResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationWarning[] = [];
    let fixedSQL = sql;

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

    // Check if the SQL contains any valid SQL keywords
    const sqlKeywords =
        /\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|SELECT|TABLE|INDEX|VIEW|TRIGGER|FUNCTION|PROCEDURE|GRANT|REVOKE)\b/i;
    if (!sqlKeywords.test(sql)) {
        errors.push({
            line: 1,
            message: '没有找到有效的 SQL 语句',
            type: 'syntax',
            suggestion: '请确认内容里有 CREATE TABLE 等有效语句',
        });
        return {
            isValid: false,
            errors,
            warnings,
            tableCount: 0,
        };
    }

    // Check for common PostgreSQL syntax errors
    const lines = sql.split('\n');

    // Check for statements without proper termination
    // Check if there are non-comment lines that don't end with semicolon
    const nonCommentLines = lines.filter((line) => {
        const trimmed = line.trim();
        return (
            trimmed && !trimmed.startsWith('--') && !trimmed.startsWith('/*')
        );
    });

    if (nonCommentLines.length > 0) {
        // Check if SQL has any complete statements (ending with semicolon)
        const hasCompleteStatements =
            /;\s*($|\n|--)/m.test(sql) || sql.trim().endsWith(';');
        if (!hasCompleteStatements && !sql.match(/^\s*--/)) {
            warnings.push({
                message: 'SQL 语句应以分号（;）结尾',
                type: 'compatibility',
            });
        }
    }

    // 1. Check for malformed cast operators (: : instead of ::)
    const castOperatorRegex = /:\s+:/g;
    lines.forEach((line, index) => {
        const matches = line.matchAll(castOperatorRegex);
        for (const match of matches) {
            errors.push({
                line: index + 1,
                column: match.index,
                message: `类型转换运算符写错了：发现 ": :"，PostgreSQL 的类型转换写作 "::"。`,
                type: 'syntax',
                suggestion: '把 ": :" 改成 "::"',
            });
        }
    });

    // 2. Check for split DECIMAL declarations
    const decimalSplitRegex = /DECIMAL\s*\(\s*\d+\s*,\s*$/i;
    lines.forEach((line, index) => {
        if (decimalSplitRegex.test(line) && index < lines.length - 1) {
            const nextLine = lines[index + 1].trim();
            if (/^\d+\s*\)/.test(nextLine)) {
                errors.push({
                    line: index + 1,
                    message: `DECIMAL 类型声明被拆成了多行，可能导致解析出错。`,
                    type: 'syntax',
                    suggestion: '把 DECIMAL(精度, 小数位) 写在同一行',
                });
            }
        }
    });

    // 3. Check for unsupported PostgreSQL extensions
    const extensionRegex =
        /CREATE\s+EXTENSION\s+.*?(postgis|uuid-ossp|pgcrypto)/i;
    const extensionMatches = sql.match(extensionRegex);
    if (extensionMatches) {
        warnings.push({
            message: `发现 CREATE EXTENSION 语句，导入时会跳过。`,
            type: 'compatibility',
        });
    }

    // 4. Check for functions and triggers
    if (/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION/i.test(sql)) {
        warnings.push({
            message: `发现函数定义，不会导入。`,
            type: 'compatibility',
        });
    }

    if (/CREATE\s+TRIGGER/i.test(sql)) {
        warnings.push({
            message: `发现触发器定义，不会导入。`,
            type: 'compatibility',
        });
    }

    // 5. Views are now supported - we'll add a message with counts later

    // 6. Attempt to auto-fix common issues
    let hasAutoFixes = false;

    // Fix cast operator errors
    if (errors.some((e) => e.message.includes('": :"'))) {
        fixedSQL = fixedSQL.replace(/:\s+:/g, '::');
        hasAutoFixes = true;
        warnings.push({
            message: '已自动修正类型转换运算符的写法（": :" → "::"）。',
            type: 'compatibility',
        });
    }

    // Fix split DECIMAL declarations
    if (
        errors.some((e) => e.message.includes('DECIMAL 类型声明被拆成了多行'))
    ) {
        // Fix DECIMAL(precision,\nscale) pattern
        fixedSQL = fixedSQL.replace(
            /DECIMAL\s*\(\s*(\d+)\s*,\s*\n\s*(\d+)\s*\)/gi,
            'DECIMAL($1,$2)'
        );
        // Also fix other numeric types that might be split
        fixedSQL = fixedSQL.replace(
            /NUMERIC\s*\(\s*(\d+)\s*,\s*\n\s*(\d+)\s*\)/gi,
            'NUMERIC($1,$2)'
        );
        hasAutoFixes = true;
        warnings.push({
            message: '已自动修正拆成多行的 DECIMAL/NUMERIC 类型声明。',
            type: 'compatibility',
        });
    }

    // 7. Check for very large files that might cause performance issues
    const statementCount = (sql.match(/;\s*$/gm) || []).length;
    if (statementCount > 100) {
        warnings.push({
            message: `SQL 文件较大（${statementCount} 条语句），导入可能需要一些时间。`,
            type: 'performance',
        });
    }

    // 8. Check for PostGIS-specific types that might not render properly
    if (/GEOGRAPHY\s*\(/i.test(sql) || /GEOMETRY\s*\(/i.test(sql)) {
        warnings.push({
            message: '发现 PostGIS 地理类型，会照常导入，但不会显示几何数据。',
            type: 'data_loss',
        });
    }

    // 9. Count CREATE TABLE statements
    let tableCount = 0;
    const createTableRegex =
        /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?(?:\s+ONLY)?\s+(?:"?[^"\s.]+?"?\.)?["'`]?[^"'`\s.(]+["'`]?/gi;
    const tableMatches = sql.match(createTableRegex);
    if (tableMatches) {
        tableCount = tableMatches.length;
    }

    // 10. Count CREATE VIEW statements
    let viewCount = 0;
    const createViewRegex =
        /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+(?:"?[^"\s.]+?"?\.)?["'`]?[^"'`\s.(]+["'`]?/gi;
    const viewMatches = sql.match(createViewRegex);
    if (viewMatches) {
        viewCount = viewMatches.length;
    }

    // 11. Add import summary message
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
        fixedSQL: hasAutoFixes && fixedSQL !== sql ? fixedSQL : undefined,
        tableCount,
        viewCount,
    };
}

/**
 * Format validation results for display to user
 */
export function formatValidationMessage(result: ValidationResult): string {
    let message = '';

    if (result.errors.length > 0) {
        message += '❌ SQL Syntax Errors Found:\n\n';

        // Group errors by type
        const syntaxErrors = result.errors.filter((e) => e.type === 'syntax');
        if (syntaxErrors.length > 0) {
            message += 'Syntax Issues:\n';
            syntaxErrors.slice(0, 5).forEach((error) => {
                message += `• Line ${error.line}: ${error.message}\n`;
                if (error.suggestion) {
                    message += `  → ${error.suggestion}\n`;
                }
            });
            if (syntaxErrors.length > 5) {
                message += `  ... and ${syntaxErrors.length - 5} more syntax errors\n`;
            }
        }
    }

    if (result.warnings.length > 0) {
        if (message) message += '\n';
        message += '⚠️  Warnings:\n';
        result.warnings.forEach((warning) => {
            message += `• ${warning.message}\n`;
        });
    }

    if (result.fixedSQL) {
        message +=
            '\n💡 Auto-fix available: The syntax errors can be automatically corrected.';
    }

    return message || '✅ SQL syntax appears valid.';
}

/**
 * Quick validation that can be run as user types
 */
export function quickValidate(sql: string): {
    hasErrors: boolean;
    errorCount: number;
} {
    // Just check for the most common error (cast operators)
    const castOperatorMatches = (sql.match(/:\s+:/g) || []).length;

    return {
        hasErrors: castOperatorMatches > 0,
        errorCount: castOperatorMatches,
    };
}
