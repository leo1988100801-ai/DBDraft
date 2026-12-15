export const parserOpts = {
    database: 'MySQL', // Set dialect to MySQL
};

// Define interfaces for AST nodes - Fixed no-explicit-any issues
export interface SQLAstNode {
    type: string;
    keyword?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any; // Need to keep any here for compatibility with Parser's AST
}

// Define a minimal interface for table objects used in helper functions
export interface TableLike {
    id: string;
    name: string;
    schema?: string;
    columns: unknown[];
    indexes: unknown[];
}

export interface TableReference {
    table?: string;
    schema?: string;
    db?: string; // Support for PostgreSQL AST compatibility
}

export interface ColumnReference {
    column?:
        | string
        | { value?: string; expr?: { value?: string; type?: string } };
    expr?: { value?: string; type?: string };
    value?: string;
    type?: string;
}

export interface ColumnDefinition {
    resource: string;
    column: string | ColumnReference;
    definition?: {
        dataType?: string;
        constraint?: string;
        length?: number;
        precision?: number;
        scale?: number;
    };
    primary_key?: string;
    nullable?: { type?: string };
    unique?: string;
    default_val?: SQLAstNode;
    auto_increment?: string;
    comment?: { value?: { value?: string } | string };
}

export interface ConstraintDefinition {
    resource: string;
    constraint_type: string;
    constraint_name?: string;
    definition?: Array<ColumnReference> | { columns?: string[] };
    columns?: string[];
    reference_definition?: ReferenceDefinition;
    reference?: ReferenceDefinition;
}

export interface ReferenceDefinition {
    table?: string | TableReference | TableReference[];
    columns?: Array<ColumnReference | string> | string[];
    definition?: Array<ColumnReference>;
    on_update?: string;
    on_delete?: string;
}

export interface CreateTableStatement extends SQLAstNode {
    table: TableReference | TableReference[];
    create_definitions?: Array<ColumnDefinition | ConstraintDefinition>;
    comment?: string;
    table_options?: Array<{ keyword?: string; value?: unknown }>;
}

export interface CreateIndexStatement extends SQLAstNode {
    table: TableReference | TableReference[] | string;
    index?: string;
    index_name?: string;
    index_type?: string;
    unique?: boolean;
    columns?: Array<ColumnReference>;
    index_columns?: Array<{ column?: ColumnReference } | ColumnReference>;
}

export interface AlterTableConstraintDefinition extends ConstraintDefinition {
    constraint?: string;
}

export interface AlterTableExprItem {
    action: string;
    resource?: string;
    type?: string;
    constraint?: { constraint_type?: string };
    create_definitions?:
        | AlterTableConstraintDefinition
        | {
              constraint_type?: string;
              definition?: Array<ColumnReference>;
              constraint?: string;
              reference_definition?: ReferenceDefinition;
              resource?: string;
          };
}

export interface AlterTableStatement extends SQLAstNode {
    table: TableReference[] | TableReference | string;
    expr: AlterTableExprItem[];
}

// Define type for column type arguments
export interface TypeArgs {
    length?: number;
    precision?: number;
    scale?: number;
}

// Helper to extract column name from different AST formats
export function extractColumnName(
    columnObj: string | ColumnReference | undefined
): string {
    if (!columnObj) return '';

    // Handle different formats based on actual AST structure
    if (typeof columnObj === 'string') return columnObj;

    if (typeof columnObj === 'object') {
        // Direct column property
        if (columnObj.column) {
            if (typeof columnObj.column === 'string') return columnObj.column;
            if (typeof columnObj.column === 'object') {
                // Handle nested value property
                if (columnObj.column.value) return columnObj.column.value;
                // Handle expression property with value
                if (columnObj.column.expr?.value)
                    return columnObj.column.expr.value;
                // Handle double_quote_string type which is common in PostgreSQL
                if (columnObj.column.expr?.type === 'double_quote_string')
                    return columnObj.column.expr.value || '';
                // Direct access to expr
                if (columnObj.column.expr?.type === 'default')
                    return columnObj.column.expr.value || '';
            }
        }

        // Direct expr property
        if (columnObj.expr) {
            if (columnObj.expr.type === 'default')
                return columnObj.expr.value || '';
            if (columnObj.expr.type === 'double_quote_string')
                return columnObj.expr.value || '';
            if (columnObj.expr.value) return columnObj.expr.value;
        }

        // Direct value property
        if (columnObj.value) return columnObj.value;
    }

    console.warn('Could not extract column name from:', columnObj);
    return '';
}

const FIXED_POINT_TYPES = /^(decimal|numeric|dec|fixed)$/i;

// Helper function to extract type arguments from column definition
export function getTypeArgs(
    definition: ColumnDefinition['definition'] | undefined
): TypeArgs {
    const typeArgs: TypeArgs = {};

    if (!definition) return typeArgs;

    // The parser reports `decimal(12,2)` as length 12, scale 2.
    const precision =
        definition.precision ??
        (definition.scale !== undefined ||
        FIXED_POINT_TYPES.test(definition.dataType ?? '')
            ? definition.length
            : undefined);

    if (precision !== undefined) {
        typeArgs.precision = precision;
        if (definition.scale !== undefined) typeArgs.scale = definition.scale;
    } else if (definition.length !== undefined) {
        typeArgs.length = definition.length;
    }

    return typeArgs;
}

/** Undo MySQL string escapes: `a''b` or `a\'b` -> `a'b` */
const unescapeMySQLString = (value: string): string =>
    value.replace(/''|\\(.)/g, (_, escaped?: string) =>
        escaped === undefined
            ? "'"
            : ({ n: '\n', r: '\r', t: '\t', '0': '\0' }[escaped] ?? escaped)
    );

/** Contents of a MySQL string literal: `'a''b'` -> `a'b` */
export const unquoteMySQLString = (value: string): string => {
    const quoted = /^'([\s\S]*)'$/.exec(value.trim());
    return quoted ? unescapeMySQLString(quoted[1]) : value;
};

export function getColumnComment(
    columnDef: ColumnDefinition
): string | undefined {
    const value = columnDef.comment?.value;
    // The parser keeps the literal's escapes in `value.value`.
    const text =
        typeof value === 'string'
            ? unquoteMySQLString(value)
            : value?.value !== undefined
              ? unescapeMySQLString(value.value)
              : undefined;
    return text?.trim() ? text : undefined;
}

export function getTableComment(
    statement: CreateTableStatement
): string | undefined {
    const option = statement.table_options?.find(
        (o) => o.keyword?.toLowerCase() === 'comment'
    );
    const value = option?.value;
    const text =
        typeof value === 'string'
            ? unquoteMySQLString(value)
            : typeof (value as { value?: unknown })?.value === 'string'
              ? unescapeMySQLString((value as { value: string }).value)
              : undefined;
    return text?.trim() ? text : undefined;
}

const COMMENT_LITERAL = String.raw`'((?:[^'\\]|\\.|'')*)'`;

/** Regex fallback for column lines the parser could not handle */
export const columnCommentFromSQL = (
    definition: string
): string | undefined => {
    const match = new RegExp(
        String.raw`\bCOMMENT\s+${COMMENT_LITERAL}`,
        'i'
    ).exec(definition);
    return match ? unquoteMySQLString(`'${match[1]}'`) : undefined;
};

/** Regex fallback: `COMMENT='...'` among the options after the column list */
export const tableCommentFromSQL = (statement: string): string | undefined => {
    const options = statement.slice(statement.lastIndexOf(')') + 1);
    const match = new RegExp(
        String.raw`\bCOMMENT\s*=?\s*${COMMENT_LITERAL}`,
        'i'
    ).exec(options);
    return match ? unquoteMySQLString(`'${match[1]}'`) : undefined;
};

// Helper function to find a table with consistent schema handling
export function findTableWithSchemaSupport(
    tables: TableLike[],
    tableName: string,
    schemaName?: string
): TableLike | undefined {
    // Default to public schema if none provided
    const effectiveSchema = schemaName || 'public';

    // First try with exact schema match
    let table = tables.find(
        (t) => t.name === tableName && t.schema === effectiveSchema
    );

    // If not found with schema, try with the legacy schema match
    if (!table && schemaName) {
        table = tables.find(
            (t) => t.name === tableName && t.schema === schemaName
        );
    }

    // If still not found with schema, try any match on the table name
    if (!table) {
        table = tables.find((t) => t.name === tableName);
    }

    return table;
}

// Helper function to find table ID with schema support
export function getTableIdWithSchemaSupport(
    tableMap: Record<string, string>,
    tableName: string,
    schemaName?: string
): string | undefined {
    // Default to public schema if none provided
    const effectiveSchema = schemaName || 'public';

    // First try with schema
    const tableKey = `${effectiveSchema}.${tableName}`;
    let tableId = tableMap[tableKey];

    // If not found with the effective schema, try with the original schema if different
    if (!tableId && schemaName && schemaName !== effectiveSchema) {
        const originalSchemaKey = `${schemaName}.${tableName}`;
        tableId = tableMap[originalSchemaKey];
    }

    // If still not found with schema, try without schema
    if (!tableId) {
        tableId = tableMap[tableName];
    }

    return tableId;
}
