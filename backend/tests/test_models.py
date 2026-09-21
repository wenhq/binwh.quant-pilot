"""U1 tests: 四类资产分表 schema + 状态/错误表 schema.

Uses SQLite (in-memory) to validate table creation + unique constraints,
decoupled from the MySQL connectivity required at runtime.
"""
from datetime import date

import pytest
from sqlalchemy import inspect, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base
from app.models import (
    Etf,
    EtfDailyKline,
    Fund,
    FundDailyKline,
    ImportError,
    Index,
    IndexDailyKline,
    Invitation,
    RegimeRun,
    RegimeState,
    Stock,
    StockDailyKline,
    SystemSetting,
    User,
    UserIdentity,
)


@pytest.fixture
async def session():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async_session = async_sessionmaker(engine, expire_on_commit=False)
    async with async_session() as s:
        yield s
    await engine.dispose()


async def test_all_tables_created(session):
    """Happy: init_db 建出全部 8+ 张表."""
    engine = session.bind

    def _names(sync_conn):
        return inspect(sync_conn).get_table_names()

    async with engine.connect() as conn:
        tables = await conn.run_sync(_names)
    for expected in [
        "stocks",
        "indices",
        "etfs",
        "funds",
        "stock_daily_klines",
        "index_daily_klines",
        "etf_daily_klines",
        "fund_daily_klines",
        "regime_runs",
        "regime_states",
        "import_errors",
    ]:
        assert expected in tables, f"missing table: {expected}"


async def test_stock_kline_unique_constraint(session):
    """Edge: (stock_id, trade_date) 唯一约束生效."""
    stock = Stock(code="600519", name="贵州茅台", market="A")
    session.add(stock)
    await session.commit()
    await session.refresh(stock)

    kline = StockDailyKline(
        stock_id=stock.id,
        trade_date=date(2026, 6, 20),
        open=1500.0,
        close=1510.0,
        high=1520.0,
        low=1490.0,
        volume=100000,
    )
    session.add(kline)
    await session.commit()

    dup = StockDailyKline(
        stock_id=stock.id,
        trade_date=date(2026, 6, 20),
        open=1500.0,
        close=1520.0,
        high=1530.0,
        low=1500.0,
        volume=200000,
    )
    session.add(dup)
    with pytest.raises(IntegrityError):
        await session.commit()


async def test_index_and_etf_klines_roundtrip(session):
    """Happy: 指数/ETF 行情表可读写."""
    idx = Index(code="000300", name="沪深300", market="A")
    etf = Etf(code="511260", name="国债ETF", tracks="国债指数")
    session.add_all([idx, etf])
    await session.commit()
    await session.refresh(idx)
    await session.refresh(etf)

    session.add(IndexDailyKline(
        index_id=idx.id, trade_date=date(2026, 6, 20),
        open=4000.0, close=4010.0, high=4020.0, low=3990.0, volume=0,
    ))
    session.add(EtfDailyKline(
        etf_id=etf.id, trade_date=date(2026, 6, 20),
        open=100.0, close=100.5, high=100.8, low=99.9, volume=5000,
    ))
    await session.commit()

    assert (await session.execute(select(IndexDailyKline))).scalars().all().__len__() == 1
    assert (await session.execute(select(EtfDailyKline))).scalars().all().__len__() == 1


async def test_fund_nav_fields(session):
    """Happy: 基金净值表 unit_nav / acc_nav 字段正确."""
    fund = Fund(code="110011", name="易方达中小盘", fund_type="混合型")
    session.add(fund)
    await session.commit()
    await session.refresh(fund)

    session.add(FundDailyKline(
        fund_id=fund.id, trade_date=date(2026, 6, 20), unit_nav=3.521, acc_nav=4.102,
    ))
    await session.commit()
    row = (await session.execute(select(FundDailyKline))).scalar_one()
    assert float(row.unit_nav) == 3.521
    assert float(row.acc_nav) == 4.102


async def test_hk_stock_coexists_with_a_share(session):
    """Edge: 港股与 A 股共存于同一张表,market 字段区分,主键不冲突."""
    a_stock = Stock(code="600519", name="贵州茅台", market="A")
    hk_stock = Stock(code="00700", name="腾讯控股", market="HK")
    session.add_all([a_stock, hk_stock])
    await session.commit()

    stocks = {s.code: s.market for s in (await session.execute(select(Stock))).scalars().all()}
    assert stocks == {"600519": "A", "00700": "HK"}


async def test_regime_tables_schema(session):
    """Happy: RegimeRun / RegimeState 表可创建且写入正确(为后续 ML 留位)."""
    run = RegimeRun(market="A", algorithm="hmm", classifier="logistic",
                    params={"k": 2}, metrics={"ks": 0.97})
    session.add(run)
    await session.commit()
    await session.refresh(run)

    session.add(RegimeState(
        run_id=run.id, trade_date=date(2026, 6, 20), state_label=1, state_prob=0.83,
    ))
    await session.commit()

    state = (await session.execute(select(RegimeState))).scalar_one()
    assert state.state_label == 1
    assert float(state.state_prob) == 0.83


async def test_import_error_table(session):
    """Happy: ImportError 错误表可记录失败标的."""
    session.add(ImportError(asset_type="stock", code="600519", source="akshare",
                            error_msg="timeout"))
    await session.commit()
    row = (await session.execute(select(ImportError))).scalar_one()
    assert row.retried_at is None
    assert row.error_msg == "timeout"


# ---- 用户管理(U1): role / invitations / system_settings ----


async def test_user_role_defaults_to_user(session):
    """Happy: 新建 User 不传 role → 默认 user;显式可设 admin."""
    session.add(User(username="u1", hashed_password="x"))
    session.add(User(username="u2", hashed_password="x", role="admin"))
    await session.commit()

    roles = {u.username: u.role for u in (await session.execute(select(User))).scalars()}
    assert roles == {"u1": "user", "u2": "admin"}


async def test_invitation_roundtrip(session):
    """Happy: Invitation 创建后各字段往返正确."""
    admin = User(username="admin", hashed_password="x", role="admin")
    session.add(admin)
    await session.commit()
    await session.refresh(admin)

    inv = Invitation(
        token_hash="a" * 64,
        note="邀请同事",
        created_by=admin.id,
        expires_at=_naive_utc(),
    )
    session.add(inv)
    await session.commit()
    await session.refresh(inv)

    assert inv.token_hash == "a" * 64
    assert inv.note == "邀请同事"
    assert inv.created_by == admin.id
    assert inv.used_by is None and inv.used_at is None and inv.revoked_at is None
    assert inv.created_at is not None and inv.expires_at is not None


async def test_invitation_token_hash_unique(session):
    """Edge: 相同 token_hash 二次插入触发唯一约束."""
    admin = User(username="admin", hashed_password="x")
    session.add(admin)
    await session.commit()
    await session.refresh(admin)

    session.add(Invitation(token_hash="b" * 64, created_by=admin.id, expires_at=_naive_utc()))
    await session.commit()
    session.add(Invitation(token_hash="b" * 64, created_by=admin.id, expires_at=_naive_utc()))
    with pytest.raises(IntegrityError):
        await session.commit()


async def test_system_setting_roundtrip(session):
    """Happy: SystemSetting 键值写入、读取、更新."""
    session.add(SystemSetting(setting_key="registration_open", setting_value="true"))
    await session.commit()

    row = await session.get(SystemSetting, "registration_open")
    assert row.setting_value == "true"
    assert row.updated_at is not None

    row.setting_value = "false"
    await session.commit()
    again = await session.get(SystemSetting, "registration_open")
    assert again.setting_value == "false"


async def test_migrate_script_idempotent():
    """Edge: 迁移脚本连续执行两次——首次 ALTER+回填,二次跳过(幂等)."""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from scripts.migrate_user_management import (
        ensure_users_profile_columns,
        ensure_users_role_column,
    )

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        # 模拟存量库:users 表无 role/email/nickname 列,已有两名用户
        await conn.execute(text(
            "CREATE TABLE users ("
            " id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " username VARCHAR(64) NOT NULL UNIQUE,"
            " hashed_password VARCHAR(128) NOT NULL,"
            " is_active BOOLEAN NOT NULL,"
            " created_at DATETIME DEFAULT CURRENT_TIMESTAMP)"
        ))
        await conn.execute(text(
            "INSERT INTO users (username, hashed_password, is_active) VALUES ('owner','x',1)"
        ))

        assert await ensure_users_role_column(conn) is True
        # 幂等:第二次执行不再 ALTER
        assert (await ensure_users_role_column(conn)) is False

        assert await ensure_users_profile_columns(conn) is True
        assert (await ensure_users_profile_columns(conn)) is False

        rows = (await conn.execute(text("SELECT username, role FROM users"))).all()
        assert rows == [("owner", "admin")]
        cols = (await conn.execute(text("PRAGMA table_info(users)"))).all()
        col_names = [c[1] for c in cols]
        assert "role" in col_names and "email" in col_names and "nickname" in col_names
    await engine.dispose()


# ---- 第二轮(U1): 资料列 + 用户身份表 ----


async def test_user_email_nickname_roundtrip(session):
    """Happy: email / nickname 字段往返."""
    session.add(User(username="u1", hashed_password="x", email="a@example.com", nickname="甲"))
    await session.commit()
    row = (await session.execute(select(User).where(User.username == "u1"))).scalar_one()
    assert row.email == "a@example.com"
    assert row.nickname == "甲"


async def test_user_email_unique_but_multiple_nulls(session):
    """Edge: email 唯一约束生效;多个 NULL 允许共存."""
    session.add(User(username="u1", hashed_password="x", email="a@example.com"))
    session.add(User(username="u2", hashed_password="x"))
    session.add(User(username="u3", hashed_password="x"))
    await session.commit()

    session.add(User(username="u4", hashed_password="x", email="a@example.com"))
    with pytest.raises(IntegrityError):
        await session.commit()


async def test_user_identity_roundtrip(session):
    """Happy: UserIdentity 创建/字段往返."""
    user = User(username="u1", hashed_password="x")
    session.add(user)
    await session.commit()
    await session.refresh(user)

    ident = UserIdentity(
        user_id=user.id, provider="wechat", openid="oX-123",
        unionid="union-1", nickname="微信昵称",
    )
    session.add(ident)
    await session.commit()
    await session.refresh(ident)

    assert ident.provider == "wechat"
    assert ident.openid == "oX-123"
    assert ident.bound_at is not None


async def test_user_identity_provider_openid_unique(session):
    """Edge: 相同 (provider, openid) 触发唯一约束;同 openid 不同 provider 不冲突."""
    user = User(username="u1", hashed_password="x")
    session.add(user)
    await session.commit()
    uid = user.id  # rollback 会过期对象,先捕获 id

    session.add(UserIdentity(user_id=uid, provider="wechat", openid="oX-1"))
    await session.commit()
    session.add(UserIdentity(user_id=uid, provider="wechat", openid="oX-1"))
    with pytest.raises(IntegrityError):
        await session.commit()

    await session.rollback()
    session.add(UserIdentity(user_id=uid, provider="qq", openid="oX-1"))
    await session.commit()
    rows = (await session.execute(select(UserIdentity))).scalars().all()
    assert {r.provider for r in rows} == {"wechat", "qq"}


def _naive_utc():
    from app.models.invitation import utcnow
    return utcnow()
