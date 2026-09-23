"""stock_daily_klines 按年 RANGE 分区 + 业务主键（2026-09-23 决策: 先分区再导入 14.5M 行）

- 分区键 trade_date。MySQL 分区表要求所有唯一键包含分区列 → 主键改为业务键
  (stock_id, trade_date)（uq_stock_date 同列, 由主键顶替）; 自增代理键 id 移除
  （全仓库无代码引用, 时序行情的天然主键即业务键, 模型已同步）。
- ix_stock_daily_klines_stock_id 被 PK 最左前缀覆盖, 一并删除（14M 行表省一个冗余索引）;
  新增 ix_trade_date 局部索引（分区表不支持全局二级索引, 配合分区裁剪支撑全市场截面查询,
  如选股器/市场状态特征: WHERE trade_date 无 stock_id 时避免分区全扫）。
- **外键约束一并删除**: MySQL(InnoDB) 分区表不支持外键（errno 1506）。
  stock_daily_klines_ibfk_1 的 CASCADE 删除语义改由应用层承担（本系统股票几乎不删除,
  且 indicator_values/instruments/import_errors 早已是逻辑关联无 FK, 见 §4.2）。
  ORM 模型保留 ForeignKey 声明（relationship 依赖它）, 仅 DB 层无约束——
  全新库 create_all 会建 FK, 本迁移再删除, 以 alembic 为权威。
- 分区布局: p_early(1990 开市前守卫) + p1990..p2099 按年全量预建（存量与未来
  年份一律逐年落位）+ p_max(2099 后守卫, 兜住越界脏数据而非报错丢失写入）。
  A 股 1990-12-19 开市, p1990 覆盖首个交易年。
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
    # MySQL 不允许 PARTITION BY 与其他 ALTER 操作(DROP/ADD COLUMN、KEY)同语句,
    # 拆两步: 先改主键/索引/删外键, 再分区。
    op.execute(
        "ALTER TABLE stock_daily_klines\n"
        "  DROP PRIMARY KEY,\n"
        "  DROP KEY uq_stock_date,\n"
        "  DROP KEY ix_stock_daily_klines_stock_id,\n"
        "  DROP COLUMN id,\n"
        "  DROP FOREIGN KEY stock_daily_klines_ibfk_1,\n"
        "  ADD PRIMARY KEY (stock_id, trade_date),\n"
        "  ADD KEY ix_trade_date (trade_date)"
    )
    # 按年全量预建 1990-2099（range(1990,2100) → p1990..p2099, p2099 上界 2100-01-01 覆盖 2099 全年）
    parts = ["PARTITION p_early VALUES LESS THAN ('1990-01-01')"]
    parts += [f"PARTITION p{y} VALUES LESS THAN ('{y + 1}-01-01')" for y in range(1990, 2100)]
    parts.append("PARTITION p_max VALUES LESS THAN (MAXVALUE)")
    op.execute(
        "ALTER TABLE stock_daily_klines\n"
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
        "  ADD KEY ix_stock_daily_klines_stock_id (stock_id),\n"
        "  ADD CONSTRAINT stock_daily_klines_ibfk_1 FOREIGN KEY (stock_id)\n"
        "    REFERENCES stocks (id) ON DELETE CASCADE"
    )
