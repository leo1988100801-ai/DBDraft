export const clickhouseQuery = `WITH
cols AS (
    SELECT arrayStringConcat(groupArray(
        concat('{"schema":', toJSONString(col.database),
               ',"table":', toJSONString(col.table),
               ',"name":', toJSONString(col.name),
               ',"ordinal_position":', toString(col.position),
               ',"type":', toJSONString(col.type),
               ',"nullable":', if(startsWith(col.type, 'Nullable('), 'true', 'false'),
               ',"default":', multiIf(
                   col.default_kind IN ('MATERIALIZED', 'ALIAS', 'EPHEMERAL'),
                   toJSONString(trim(concat(col.default_kind, ' ', col.default_expression))),
                   col.default_expression = '', 'null',
                   toJSONString(col.default_expression)),
               ',"comment":', toJSONString(col.comment), '}')
    ), ',') AS cols_metadata
    FROM system.columns AS col
    JOIN system.tables AS tbl
        ON col.database = tbl.database AND col.table = tbl.name
    WHERE lower(col.database) NOT IN ('system', 'information_schema')
            AND lower(col.table) NOT LIKE '.inner_id.%'
            AND tbl.is_temporary = 0  -- Exclude temporary tables if desired
),
tbl_sizes AS (
    SELECT database, table, sum(bytes_on_disk) AS size
    FROM system.parts
    WHERE active
    GROUP BY database, table
),
tbls AS (
    SELECT arrayStringConcat(groupArray(
        concat('{"schema":', toJSONString(tbl.database),
               ',"table":', toJSONString(tbl.name),
               ',"rows":', toString(tbl.total_rows),
               ',"type":', toJSONString(tbl.type),
               ',"engine":', toJSONString(tbl.engine),
               ',"engine_full":', toJSONString(tbl.engine_full),
               ',"collation":""',
               ',"size":', toString(coalesce(ts.size, 0)),
               ',"comment":', toJSONString(tbl.comment), '}')
    ), ',') AS tbls_metadata
    FROM (
        SELECT
            tbl.database,
            tbl.name,
            coalesce(tbl.total_rows, 0) as total_rows,
            -- Determine the type based on the engine
            if(tbl.engine = 'View', 'VIEW',
                if(tbl.engine = 'MaterializedView', 'MATERIALIZED VIEW', 'TABLE')) AS type,
            tbl.engine,
            tbl.engine_full,
            tbl.comment
        FROM system.tables AS tbl
        WHERE lower(tbl.database) NOT IN ('system', 'information_schema')
            AND lower(tbl.name) NOT LIKE '.inner_id.%'
            AND tbl.is_temporary = 0
    ) AS tbl
    LEFT JOIN tbl_sizes AS ts
        ON tbl.database = ts.database AND tbl.name = ts.table
    -- GROUP BY tbl.database, tbl.name, tbl.total_rows, tbl.type, tbl.engine, tbl.comment, ts.size
),
indexes AS (
    SELECT arrayStringConcat(groupArray(
        concat('{"schema":', toJSONString(idx.database),
               ',"table":', toJSONString(idx.table),
               ',"name":', toJSONString(idx.name),
               ',"column":', toJSONString(idx.expr),
               ',"index_type":""',
               ',"cardinality":null',
               ',"size":null',
               ',"unique":false',
               ',"direction":"asc"',
               ',"column_position":1}')
    ), ',') AS indexes_metadata
    FROM system.data_skipping_indices AS idx
    WHERE lower(idx.database) NOT IN ('system', 'information_schema')
            AND lower(idx.table) NOT LIKE '.inner_id.%'
            AND (idx.database, idx.table, idx.expr) IN (
                SELECT database, table, name FROM system.columns
            )
),
views AS (
    SELECT arrayStringConcat(arrayMap((db, name, definition) ->
        concat('{"schema":"', db, '"',
               ',"view_name":"', name, '"',
               ',"view_definition":"',
               base64Encode(replaceAll(replaceAll(definition, '\\\\', '\\\\\\\\'), '"', '\\\\"')), '"}'),
        groupArray((vw.database, vw.name, vw.create_table_query))
    ), ',') AS views_metadata
    FROM system.tables AS vw
    WHERE vw.engine in ('View', 'MaterializedView')
      AND lower(vw.database) NOT IN ('system', 'information_schema')
),
pks AS (
    SELECT
        col.database AS schema_name,
        col.table AS table_name,
        groupArray(col.name) AS pk_columns,
        concat('PRIMARY KEY(', arrayStringConcat(groupArray(col.name), ', '), ')') AS pk_def
    FROM system.columns AS col
    WHERE col.is_in_primary_key = 1
        AND lower(col.database) NOT IN ('system', 'information_schema')
        AND lower(col.table) NOT LIKE '.inner_id.%'
    GROUP BY col.database, col.table
),
pks_metadata AS (
    SELECT arrayStringConcat(groupArray(
        concat('{"schema":', toJSONString(schema_name),
                ',"table":', toJSONString(table_name),
                ',"column":', toJSONString(pk_column),
                ',"pk_def":', toJSONString(pk_def), '}')
    ), ',') AS pk_metadata
    FROM pks
    ARRAY JOIN pk_columns AS pk_column
)
SELECT
    concat('{
        "fk_info": [],',
        '"pk_info": [', COALESCE((SELECT pk_metadata FROM pks_metadata), ''), '],',
        '"columns": [', COALESCE((SELECT cols_metadata FROM cols), ''),
        '], "indexes": [', COALESCE((SELECT indexes_metadata FROM indexes), ''),
        '], "tables":[', COALESCE((SELECT tbls_metadata FROM tbls), ''),
        '], "views":[', COALESCE((SELECT views_metadata FROM views), ''),
        '], "database_name": ', toJSONString(currentDatabase()), ', "version": ', toJSONString(version()), '}'
) AS metadata_json_to_import;`;
