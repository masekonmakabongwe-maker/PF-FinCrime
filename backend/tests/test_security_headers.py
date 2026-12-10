"""Security fix F7: the browser security headers stay in step between the backend and Vercel, and the
inline scripts the pages carry are exactly the ones the content policy allows."""
import base64
import hashlib
import json
import re
from pathlib import Path

from fastapi.testclient import TestClient

from app import main

ROOT = Path(__file__).resolve().parents[2]


def _vercel_csp(path, source):
    j = json.loads((ROOT / path).read_text(encoding="utf-8"))
    for rule in j["headers"]:
        if rule["source"] == source:
            for h in rule["headers"]:
                if h["key"] == "Content-Security-Policy":
                    return h["value"]
    return None


def _inline_hashes(html_file):
    html = (ROOT / html_file).read_text(encoding="utf-8")
    return ["'sha256-" + base64.b64encode(hashlib.sha256(m.encode("utf-8")).digest()).decode() + "'"
            for m in re.findall(r"<script>([\s\S]*?)</script>", html)]


def test_vercel_and_backend_use_the_same_policy():
    assert _vercel_csp("vercel.json", "/((?!cdd-app).*)") == main.CSP_PAGES
    assert _vercel_csp("vercel.json", "/cdd-app(.*)") == main.CSP_BASE
    assert _vercel_csp("frontend/landing/vercel.json", "/(.*)") == main.CSP_PAGES


def test_every_inline_script_is_allowed_by_its_hash():
    # if this fails, an inline script was edited: put its new hash in main.CSP_PAGES and both vercel.json files
    for page in ("frontend/index.html", "frontend/landing/shield.html", "frontend/landing/index.html",
                 "frontend/landing/cdd.html", "frontend/landing/fraud-management.html"):
        for h in _inline_hashes(page):
            assert h in main.CSP_PAGES, f"{page}: inline script {h} is not allowed by the content policy"


def test_policy_blocks_the_dangerous_things():
    for rule in ("object-src 'none'", "base-uri 'self'", "frame-ancestors 'self'", "connect-src 'self'"):
        assert rule in main.CSP_PAGES
    assert "'unsafe-inline'" not in main.CSP_PAGES.split("style-src")[0]   # no inline scripts except the hashed ones
    assert "unsafe-eval" not in main.CSP_PAGES


def test_backend_sends_the_headers():
    c = TestClient(main.app)
    api = c.get("/api/health")
    assert api.headers["content-security-policy"] == "default-src 'none'; frame-ancestors 'none'"
    assert api.headers["x-content-type-options"] == "nosniff" and api.headers["x-frame-options"] == "SAMEORIGIN"
    page = c.get("/login")
    assert page.headers.get("content-security-policy") == main.CSP_PAGES
