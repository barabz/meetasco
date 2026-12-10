"""
One-off: copy files already in backend/uploads into Supabase Storage, so covers and
attachments uploaded before the Vercel move still open after deploying.

Needs SUPABASE_URL and SUPABASE_SERVICE_KEY in backend/.env, then:
  backend/.venv/Scripts/python.exe backend/upload_existing_files.py
Safe to run twice (files are overwritten with the same content).
"""
import mimetypes
import os
from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))
import storage  # noqa: E402

if not storage.using_supabase():
    raise SystemExit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY in backend/.env first.")

names = [n for n in os.listdir(storage.LOCAL_DIR) if os.path.isfile(os.path.join(storage.LOCAL_DIR, n))] if os.path.isdir(storage.LOCAL_DIR) else []
for n in names:
    with open(os.path.join(storage.LOCAL_DIR, n), "rb") as f:
        storage.save(n, f.read(), mimetypes.guess_type(n)[0] or "application/octet-stream")
    print("uploaded", n)
print(f"done: {len(names)} file(s)")
