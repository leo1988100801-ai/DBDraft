import React from 'react';
import type { DatabaseType } from '@/lib/domain/database-type';
import type { DatabaseEdition } from '@/lib/domain/database-edition';
import { CodeSnippet } from '@/components/code-snippet/code-snippet';
import { setupDBMLLanguage } from '@/components/code-snippet/languages/dbml-language';

export interface DBMLInstructionsProps {
    databaseType: DatabaseType;
    databaseEdition?: DatabaseEdition;
}

export const DBMLInstructions: React.FC<DBMLInstructionsProps> = () => {
    return (
        <>
            <div className="flex flex-col gap-1 text-sm text-primary">
                <div>把 DBML（数据库标记语言）格式的结构定义粘贴到右侧 →</div>
            </div>

            <div className="flex h-64 flex-col gap-1 text-sm text-primary">
                <h4 className="text-xs font-medium">示例：</h4>
                <CodeSnippet
                    className="h-full"
                    allowCopy={false}
                    editorProps={{
                        beforeMount: setupDBMLLanguage,
                    }}
                    code={`Table users {
  id int [pk]
  username varchar
  email varchar
}

Table posts {
  id int [pk]
  user_id int [ref: > users.id]
  title varchar
  content text
}`}
                    language={'dbml'}
                />
            </div>
        </>
    );
};
