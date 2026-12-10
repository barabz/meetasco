"""Vercel entry point: serves the FastAPI app in backend/ as a Python function.
vercel.json routes /api/* and /uploads/* here; everything else is the built React app."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from main import app  # noqa: E402,F401
