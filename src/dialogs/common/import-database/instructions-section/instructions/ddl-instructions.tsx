import React from 'react';
import { DatabaseType } from '@/lib/domain/database-type';
import type { DatabaseEdition } from '@/lib/domain/database-edition';
import { DDLInstructionStep } from './ddl-instruction-step';

interface DDLInstruction {
    text: string;
    code?: string;
    example?: string;
}

const DDLInstructionsMap: Record<DatabaseType, DDLInstruction[]> = {
    [DatabaseType.GENERIC]: [],
    [DatabaseType.MYSQL]: [
        {
            text: '安装 mysqldump。',
        },
        {
            text: '在终端中执行以下命令（Linux 上如有需要请加 sudo）：',
            code: `mysqldump -h <host> -u <username>\n-P <port> -p --no-data\n<database_name> > <output_path>`,
            example: `mysqldump -h localhost -u root -P\n3306 -p --no-data my_db >\nschema_export.sql`,
        },
        {
            text: '打开导出的 SQL 文件，复制全部内容并粘贴到这里。',
        },
    ],
    [DatabaseType.POSTGRESQL]: [
        {
            text: '安装 pg_dump。',
        },
        {
            text: '在终端中执行以下命令（Linux 上如有需要请加 sudo）：',
            code: `pg_dump -h <host> -p <port> -d <database_name> \n  -U <username> -s -F p -E UTF-8 \n  -f <output_file_path>`,
            example: `pg_dump -h localhost -p 5432 -d my_db \n  -U postgres -s -F p -E UTF-8 \n  -f schema_export.sql`,
        },
        {
            text: '打开导出的 SQL 文件，复制全部内容并粘贴到这里。',
        },
    ],
    [DatabaseType.SQLITE]: [
        {
            text: '安装 sqlite3。',
        },
        {
            text: '在终端中执行以下命令：',
            code: `sqlite3 <database_file_path>\n".schema" > <output_file_path>`,
            example: `sqlite3 my_db.db\n".schema" > schema_export.sql`,
        },
        {
            text: '打开导出的 SQL 文件，复制全部内容并粘贴到这里。',
        },
    ],
    [DatabaseType.SQL_SERVER]: [
        {
            text: '下载并安装 SQL Server Management Studio（SSMS）。',
        },
        {
            text: '用 SSMS 连接到 SQL Server 实例。',
        },
        {
            text: '右键点击要导出的数据库，选择“编写数据库脚本为 > CREATE 到 > 新查询编辑器窗口”。',
        },
        {
            text: '复制生成的脚本并粘贴到这里。',
        },
    ],
    [DatabaseType.CLICKHOUSE]: [],
    [DatabaseType.COCKROACHDB]: [
        {
            text: '安装 pg_dump。',
        },
        {
            text: '在终端中执行以下命令（Linux 上如有需要请加 sudo）：',
            code: `pg_dump -h <host> -p <port> -d <database_name> \n  -U <username> -s -F p -E UTF-8 \n  -f <output_file_path>`,
            example: `pg_dump -h localhost -p 5432 -d my_db \n  -U postgres -s -F p -E UTF-8 \n  -f schema_export.sql`,
        },
        {
            text: '打开导出的 SQL 文件，复制全部内容并粘贴到这里。',
        },
    ],
    [DatabaseType.MARIADB]: [
        {
            text: '安装 mysqldump。',
        },
        {
            text: '在终端中执行以下命令（Linux 上如有需要请加 sudo）：',
            code: `mysqldump -h <host> -u <username>\n-P <port> -p --no-data\n<database_name> > <output_path>`,
            example: `mysqldump -h localhost -u root -P\n3306 -p --no-data my_db >\nschema_export.sql`,
        },
        {
            text: '打开导出的 SQL 文件，复制全部内容并粘贴到这里。',
        },
    ],
    [DatabaseType.ORACLE]: [],
};

export interface DDLInstructionsProps {
    databaseType: DatabaseType;
    databaseEdition?: DatabaseEdition;
}

export const DDLInstructions: React.FC<DDLInstructionsProps> = ({
    databaseType,
}) => {
    return (
        <>
            {DDLInstructionsMap[databaseType].map((instruction, index) => (
                <DDLInstructionStep
                    key={index}
                    index={index + 1}
                    text={instruction.text}
                    code={instruction.code}
                    example={instruction.example}
                />
            ))}
        </>
    );
};
