import type {
    WriteConfirm,
    WriteDanger,
    WriteOutcome,
    WritePlan,
} from './desktop-bridge';

export const rowsText = (n: number) => n.toLocaleString('zh-CN');

export const dangerText = (danger: WriteDanger, rows?: number) => {
    const all = rows !== undefined ? `全表 ${rowsText(rows)} 行` : '全表';
    switch (danger) {
        case 'delete-all':
            return `没有 WHERE 条件，将删除${all}`;
        case 'update-all':
            return `没有 WHERE 条件，将更新${all}`;
        case 'drop':
            return '删除表、对象或列，数据不能恢复';
        case 'truncate':
            return '清空整张表，数据不能恢复';
    }
};

/** 生产连接要输入连接名；有危险语句要勾选。 */
export const writeConfirmReady = (
    plan: WritePlan | undefined,
    value: WriteConfirm,
    prod: { name: string } | undefined
) =>
    !!plan &&
    (!plan.dangers.length || value.dangers === true) &&
    (!prod || (value.name ?? '').trim() === prod.name.trim());

/** 执行完的总结：提交了没有，出错或取消时哪些已经生效、哪些回滚了。 */
export const writeOutcomeText = (outcome: WriteOutcome) => {
    const { results, effective } = outcome;
    if (!outcome.failed) {
        return outcome.plan.rollbackable && outcome.plan.groups.length === 1
            ? `已提交，共 ${results.length} 条`
            : `全部执行完成，共 ${results.length} 条`;
    }
    const failedAt = results.findIndex((r) => r.status === 'error');
    const head = outcome.disconnected
        ? '与数据库的连接已断开，没有自动重试'
        : outcome.cancelled
          ? '已取消'
          : `第 ${failedAt + 1} 条语句出错`;
    const rolled = outcome.rolledBack
        ? effective
            ? '所在的事务已回滚'
            : '已全部回滚，数据库没有改动'
        : '';
    const kept = effective
        ? `前面 ${effective} 条已经生效${outcome.rolledBack ? '（在不能回滚的步骤或已提交的事务里）' : ''}`
        : '';
    const skipped = results.some((r) => r.status === 'skipped')
        ? '后面的没有执行'
        : '';
    return [head, rolled, kept, skipped].filter(Boolean).join('，');
};
