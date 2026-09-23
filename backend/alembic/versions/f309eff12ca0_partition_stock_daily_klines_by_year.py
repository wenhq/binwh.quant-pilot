"""stock_daily_klines 按年 RANGE 分区 + 业务主键（2026-09-23 决策: 先分区再导入 14.5M 行）

- 分区键 trade_date。MySQL 分区表要求所有唯一键包含分区列 → 主键改为业务键
  (stock_id, trade_date)（uq_stock_date 同列, 由主键顶替）; 自增代理键 id 移除
  （全仓库无代码引用, 时序行情的天然主键即业务键, 模型已同步）。
- ix_stock_daily_klines_stock_id 被 PK 最左前缀覆盖, 一并删除（14M 行表省一个冗余索引）。
- 分区布局: p_early(2000 前防护, A 股 1990 开市) + p2000..p2099 按年全量预建（存量与
  未来年份一律逐年落位, 无 pmax 兜底——超范围数据报错即设计范围之外的明确信号）。
- 已知取舍（2026-09-23-001 plan 评审记录）: 当前查询全走索引点查, 分区不提速;
  recalc_for_code 拉单股全历史无日期条件, 跨全部分区, 略慢于单表; 全新环境
  create_all 建表不带分区（SQLAlchemy 不建模分区子句）, 以本迁移为准。
- 周/月线表不分: 3M/0.7M 行终生达不到分区有意义的量级。

Revision ID: f309eff12ca0
Revises: 28ee5b91dc68
Create Date: 2026-09-23 13:20:56.756497

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'f309eff12ca0'
down_revision: Union[str, Sequence[str], None] = '28ee5b91dc68'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 按年全量预建 2000-2099（range(2000,2100) → p2000..p2099, p2099 上界 2100-01-01 覆盖 2099 全年）
    parts = ["PARTITION p_early VALUES LESS THAN ('2000-01-01')"]
    parts += [f"PARTITION p{y} VALUES LESS THAN ('{y + 1}-01-01')" for y in range(2000, 2100)]
    op.execute(
        "ALTER TABLE stock_daily_klines\n"
        "  DROP PRIMARY KEY,\n"
        "  DROP KEY uq_stock_date,\n"
        "  DROP KEY ix_stock_daily_klines_stock_id,\n"
        "  DROP COLUMN id,\n"
        "  ADD PRIMARY KEY (stock_id, trade_date),\n"
        "  PARTITION BY RANGE COLUMNS (trade_date) (\n  "
        + ",\n  ".join(parts)
        + "\n)"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE stock_daily_klines REMOVE PARTITIONING")
    op.execute(
        "ALTER TABLE stock_daily_klines\n"
        "  DROP PRIMARY KEY,\n"
        "  ADD COLUMN id INT NOT NULL AUTO_INCREMENT,\n"
        "  ADD PRIMARY KEY (id),\n"
        "  ADD UNIQUE KEY uq_stock_date (stock_id, trade_date),\n"
        "  ADD KEY ix_stock_daily_klines_stock_id (stock_id)"
    )
