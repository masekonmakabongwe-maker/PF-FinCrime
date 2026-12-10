"""Vercel entry point: the FastAPI backend in backend/app as one Python function.

vercel.json rewrites /api/* (and /cdd-app/*) here; the request keeps its original path,
so the app's routes match exactly as they do locally.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))

from app.main import app  # noqa: E402,F401
