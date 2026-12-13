import os
from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, DeclarativeBase

load_dotenv()

DATABASE_URL = os.environ["DATABASE_URL"]

if os.getenv("VERCEL"):
    # Vercel reuses a warm function instance for many requests, so keep a few connections open and
    # reuse them (opening a new one costs several round trips). pool_pre_ping replaces any connection
    # that went stale while the instance was idle; pool_recycle retires them before the pooler would.
    # prepare_threshold=None keeps psycopg compatible with Supabase's transaction pooler (port 6543).
    engine = create_engine(DATABASE_URL, pool_size=3, max_overflow=4, pool_recycle=240, pool_timeout=10,
                           pool_pre_ping=True, connect_args={"prepare_threshold": None})
else:
    engine = create_engine(
        DATABASE_URL,
        pool_pre_ping=True,
        pool_size=5,
        max_overflow=10,
    )
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
