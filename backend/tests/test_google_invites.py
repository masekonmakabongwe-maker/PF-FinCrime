"""Google sign-in and invitations: who gets in, what gets linked, what an invite email is."""
from types import SimpleNamespace

from starlette.requests import Request

from app.routers import auth
from app.services import db, invites, outbox


def _request():
    return Request({"type": "http", "method": "GET", "path": "/", "headers": [(b"user-agent", b"pytest")], "client": ("127.0.0.1", 1), "query_string": b""})


class FakeDB:
    """Answers db.one by the first matching SQL fragment; records every execute."""
    def __init__(self, answers):
        self.answers, self.executed = answers, []

    def one(self, sql, params=None):
        for frag, ans in self.answers:
            if frag in sql:
                return ans(params) if callable(ans) else ans
        return None

    def execute(self, sql, params=None):
        self.executed.append((" ".join(sql.split()), params))
        return 1

    def ran(self, frag):
        return [p for s, p in self.executed if frag in s]


def _wire(monkeypatch, fake):
    monkeypatch.setattr(db, "one", fake.one)
    monkeypatch.setattr(db, "execute", fake.execute)
    monkeypatch.setattr(auth, "create_session", lambda uid, req, rem: "session-token")


GOOD = {"email": "Person@Gmail.com", "email_verified": True, "sub": "g-123"}


def test_safe_next_blocks_other_sites():
    assert auth.safe_next("/fraud/home") == "/fraud/home"
    for bad in ("//evil.example", "https://evil.example", "/\\evil", "/a\nb", "", None):
        assert auth.safe_next(bad) == "/"


def test_google_unknown_email_is_refused_and_nothing_created(monkeypatch):
    fake = FakeDB([])
    _wire(monkeypatch, fake)
    res = auth.google_finish(_request(), GOOD, "", "/")
    assert res.status_code == 303 and "/login?error=" in res.headers["location"]
    assert not fake.ran("insert into accounts") and not fake.ran("insert into profiles")


def test_google_unverified_email_is_refused(monkeypatch):
    fake = FakeDB([("from profiles where lower(email)", {"user_id": "u1", "status": "active"})])
    _wire(monkeypatch, fake)
    res = auth.google_finish(_request(), {**GOOD, "email_verified": False}, "", "/")
    assert "/login?error=" in res.headers["location"] and not fake.ran("insert into accounts")


def test_google_known_email_links_sub_clears_temp_password_and_closes_invites(monkeypatch):
    fake = FakeDB([("from profiles where lower(email)", {"user_id": "u1", "status": "active"})])
    _wire(monkeypatch, fake)
    res = auth.google_finish(_request(), GOOD, "", "/fraud/home")
    assert res.status_code == 303 and res.headers["location"].endswith("/fraud/home")
    assert fake.ran("insert into accounts (user_id, provider, provider_id) values (%s, 'google', %s)") == [("u1", "g-123")]
    assert fake.ran("set must_change_password = false") and fake.ran("update password_resets set used_at = now()")
    assert "pf_session=session-token" in res.headers.get("set-cookie", "")


def test_google_linked_sub_wins_over_email(monkeypatch):
    fake = FakeDB([("where a.provider = 'google' and a.provider_id", {"user_id": "u-linked", "status": "active"}),
                   ("from profiles where lower(email)", {"user_id": "u-other", "status": "active"})])
    _wire(monkeypatch, fake)
    auth.google_finish(_request(), GOOD, "", "/")
    assert not fake.ran("insert into accounts")                       # already linked, nothing new
    assert fake.ran("update password_resets")[0] == ("u-linked",)


def test_google_disabled_account_is_refused(monkeypatch):
    fake = FakeDB([("from profiles where lower(email)", {"user_id": "u1", "status": "disabled"})])
    _wire(monkeypatch, fake)
    assert "disabled" in auth.google_finish(_request(), GOOD, "", "/").headers["location"]


def test_google_invite_for_another_email_is_refused(monkeypatch):
    fake = FakeDB([("from profiles where lower(email)", {"user_id": "u1", "status": "active"})])
    _wire(monkeypatch, fake)
    monkeypatch.setattr(invites, "lookup", lambda t: {"email": "someone.else@bank.example", "user_id": "u9"})
    res = auth.google_finish(_request(), GOOD, "tok", "/")
    assert "someone.else%40bank.example" in res.headers["location"] and not fake.ran("insert into accounts")


def test_invite_new_person_gets_link_existing_person_gets_notice(monkeypatch):
    sent = []
    monkeypatch.setattr(outbox, "send", lambda cid, to, subject, body, key, tag=True: sent.append((to, subject, body, tag)) or {"delivered": True, "mode": "smtp", "to": to})
    monkeypatch.setattr(invites, "get_settings", lambda: SimpleNamespace(app_url="http://localhost:5173", invite_days=7))
    fake = FakeDB([])                                                   # no sign-in yet
    _wire(monkeypatch, fake)
    r = invites.send(client_id="c", user_id="u1", email="a@b.c", name="Asha Rao", bank="Knowledge Test Bank", role="case_handler", inviter="Milan", created_by="m")
    assert r["kind"] == "invite" and "link" not in r                    # link only shown when mail is off
    to, subject, body, tag = sent[-1]
    assert to == "a@b.c" and tag is False and "Knowledge Test Bank" in subject and "/welcome?token=" in body and "Google" in body
    assert fake.ran("insert into password_resets")

    fake2 = FakeDB([("from accounts where user_id", {"?column?": 1})])  # can already sign in
    _wire(monkeypatch, fake2)
    r = invites.send(client_id="c", user_id="u1", email="a@b.c", name="Asha", bank="Knowledge Test Bank", role="client_admin", inviter="Milan", created_by="m")
    assert r["kind"] == "notice" and "/welcome" not in sent[-1][2] and not fake2.ran("insert into password_resets")


def _demo(monkeypatch, on, email, profile):
    import pytest
    from fastapi import HTTPException, Response
    monkeypatch.setattr(auth, "get_settings", lambda: SimpleNamespace(demo_personas=on, session_remember_days=7, session_absolute_hours=10, secure_cookies=False))
    _wire(monkeypatch, FakeDB([("from profiles where lower(email)", profile)]))
    monkeypatch.setattr(auth, "db_user", lambda uid: SimpleNamespace(id=uid))
    monkeypatch.setattr(auth, "me_payload", lambda user, cid: {"user": user.id})
    try:
        return auth.demo_login(auth.DemoBody(email=email), _request(), Response())
    except HTTPException as exc:
        return exc.status_code


def test_demo_sign_in_only_when_on_and_only_demo_bank_people(monkeypatch):
    person = {"user_id": "u-demo", "status": "active", "platform_admin": False}
    assert _demo(monkeypatch, False, "head@demo-in.test", person) == 404                    # DEMO_PERSONAS off: no such route
    assert _demo(monkeypatch, True, "head@demo-in.test", person) == {"user": "u-demo"}
    assert _demo(monkeypatch, True, "platform@intellect.test", {**person, "platform_admin": True}) == 403   # never the platform admin
    assert _demo(monkeypatch, True, "milanbhai.kalathiya@intellectdesign.com", person) == 403              # never a real person
    assert _demo(monkeypatch, True, "head@demo-in.test", {**person, "platform_admin": True}) == 403


def test_invite_link_returned_when_mail_is_off(monkeypatch):
    monkeypatch.setattr(outbox, "send", lambda *a, **k: {"delivered": False, "mode": "recorded", "to": a[1]})
    monkeypatch.setattr(invites, "get_settings", lambda: SimpleNamespace(app_url="http://x", invite_days=7))
    _wire(monkeypatch, FakeDB([]))
    r = invites.send(client_id="c", user_id="u1", email="a@b.c", name="A", bank="B", role="case_handler", inviter="M", created_by=None)
    assert r["link"].startswith("http://x/welcome?token=")


def test_google_without_next_lands_on_the_persons_start_page(monkeypatch):
    """On Vercel "/" is the landing site: after Google a person goes to their own start page, not there."""
    fake = FakeDB([("from profiles where lower(email)", {"user_id": "u1", "status": "active"})])
    _wire(monkeypatch, fake)
    monkeypatch.setattr(auth, "db_user", lambda uid: SimpleNamespace(must_change_password=False, memberships=[SimpleNamespace(role="case_handler", suites=["fraud"])], platform_admin=False))
    assert auth.google_finish(_request(), GOOD, "", "/").headers["location"].endswith("/fraud/home")
    assert auth.google_finish(_request(), GOOD, "", "/fraud/cases").headers["location"].endswith("/fraud/cases")   # an asked-for page wins
