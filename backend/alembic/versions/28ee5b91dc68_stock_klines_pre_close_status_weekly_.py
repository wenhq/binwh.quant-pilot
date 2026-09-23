"""stock klines: pre_close/status + weekly/monthly tables

Revision ID: 28ee5b91dc68
Revises: 5c4d1caf927b
Create Date: 2026-09-23 11:30:22.569540

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '28ee5b91dc68'
down_revision: Union[str, Sequence[str], None] = '5c4d1caf927b'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    # 周/月线主键 (stock_id, trade_date) 与日线同构（业务键直做主键, 无代理 id,
    # 索引布局亦同: PK 前缀覆盖单股查询, ix_trade_date 支撑截面查询）。
    op.create_table('stock_monthly_klines',
    sa.Column('stock_id', sa.Integer(), nullable=False),
    sa.Column('trade_date', sa.Date(), nullable=False),
    sa.Column('open', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('close', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('high', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('low', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('volume', sa.BigInteger(), nullable=False),
    sa.Column('amount', sa.Numeric(precision=20, scale=3), nullable=True),
    sa.Column('adj_factor', sa.Numeric(precision=12, scale=6), nullable=True),
    sa.ForeignKeyConstraint(['stock_id'], ['stocks.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('stock_id', 'trade_date')
    )
    op.create_index(op.f('ix_stock_monthly_klines_trade_date'), 'stock_monthly_klines', ['trade_date'], unique=False)
    op.create_table('stock_weekly_klines',
    sa.Column('stock_id', sa.Integer(), nullable=False),
    sa.Column('trade_date', sa.Date(), nullable=False),
    sa.Column('open', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('close', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('high', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('low', sa.Numeric(precision=12, scale=3), nullable=False),
    sa.Column('volume', sa.BigInteger(), nullable=False),
    sa.Column('amount', sa.Numeric(precision=20, scale=3), nullable=True),
    sa.Column('adj_factor', sa.Numeric(precision=12, scale=6), nullable=True),
    sa.ForeignKeyConstraint(['stock_id'], ['stocks.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('stock_id', 'trade_date')
    )
    op.create_index(op.f('ix_stock_weekly_klines_trade_date'), 'stock_weekly_klines', ['trade_date'], unique=False)
    op.add_column('stock_daily_klines', sa.Column('pre_close', sa.Numeric(precision=12, scale=3), nullable=True))
    op.add_column('stock_daily_klines', sa.Column('status', sa.String(length=16), nullable=True))
    # ### end Alembic commands ###


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('stock_daily_klines', 'status')
    op.drop_column('stock_daily_klines', 'pre_close')
    op.drop_index(op.f('ix_stock_weekly_klines_trade_date'), table_name='stock_weekly_klines')
    op.drop_table('stock_weekly_klines')
    op.drop_index(op.f('ix_stock_monthly_klines_trade_date'), table_name='stock_monthly_klines')
    op.drop_table('stock_monthly_klines')
    # ### end Alembic commands ###
