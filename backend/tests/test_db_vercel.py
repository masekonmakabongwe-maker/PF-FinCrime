"""On Vercel the app must leave the Supabase session pooler's 15 clients to the digital experts."""
from app.services import db


def test_vercel_uses_the_transaction_pooler(monkeypatch):
    monkeypatch.delenv("DB_SESSION_POOLER", raising=False)
    out = db._transaction_pooler_dsn("postgresql://u.ref:p%23w@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres")
    assert "port=6543" in out and "pooler.supabase.com" in out and "p#w" in out
    # no port given means 5432
    assert "port=6543" in db._transaction_pooler_dsn("postgresql://u:p@x.pooler.supabase.com/postgres")


def test_other_addresses_are_left_alone(monkeypatch):
    monkeypatch.delenv("DB_SESSION_POOLER", raising=False)
    direct = "postgresql://u:p@db.ref.supabase.co:5432/postgres"
    assert db._transaction_pooler_dsn(direct) == direct
    already = "postgresql://u:p@x.pooler.supabase.com:6543/postgres"
    assert db._transaction_pooler_dsn(already) == already
    monkeypatch.setenv("DB_SESSION_POOLER", "true")
    kept = "postgresql://u:p@x.pooler.supabase.com:5432/postgres"
    assert db._transaction_pooler_dsn(kept) == kept
