import os
from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.pool import NullPool
from sqlalchemy.orm import sessionmaker, DeclarativeBase

load_dotenv()

DATABASE_URL = os.environ["DATABASE_URL"]

if os.getenv("VERCEL"):
    # Serverless: every request may run in a fresh instance, so don't keep a pool open.
    # prepare_threshold=None keeps psycopg compatible with Supabase's transaction pooler (port 6543).
    engine = create_engine(DATABASE_URL, poolclass=NullPool, pool_pre_ping=True,
                           connect_args={"prepare_threshold": None})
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
