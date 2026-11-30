"""Read validated environment configuration when the application starts."""

import logging
import os
import re
from urllib.parse import urlsplit
from pathlib import Path
from zoneinfo import ZoneInfo

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent


def _integer(name: str, default: int, minimum: int = 1, maximum: int = 86400) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError as error:
        raise ValueError(f"{name} must be an integer") from error
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value


def _https_origin(name, default):
    value=os.getenv(name, default).strip().rstrip('/')
    parsed=urlsplit(value)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
            or parsed.path or parsed.query or parsed.fragment or parsed.port not in (None,443)):
        raise ValueError(name + ' must be a canonical HTTPS origin without credentials or a path')
    return value


def load_config(*, read_dotenv: bool = True, env_path: Path | None = None) -> dict:
    """Existing process environment wins over the project-local .env file."""
    if read_dotenv:
        load_dotenv(dotenv_path=env_path or BASE_DIR / ".env", override=False)
    log_level = os.getenv("LOG_LEVEL", "INFO").strip().upper()
    if log_level not in {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}:
        raise ValueError("LOG_LEVEL must be DEBUG, INFO, WARNING, ERROR, or CRITICAL")
    cache_backend = os.getenv("CACHE_BACKEND", "memory").strip().lower()
    if cache_backend != "memory":
        raise ValueError("CACHE_BACKEND currently supports memory only; Redis requires an adapter")
    provider = os.getenv("QUOTE_PROVIDER", "yfinance").strip().lower()
    if provider not in {"yfinance", "fyers"}:
        raise ValueError("QUOTE_PROVIDER must be yfinance or fyers (hybrid)")
    fyers_id, fyers_token = os.getenv("FYERS_CLIENT_ID", ""), os.getenv("FYERS_ACCESS_TOKEN", "")
    if provider == "fyers" and not (fyers_id and fyers_token):
        raise ValueError("FYERS_CLIENT_ID and FYERS_ACCESS_TOKEN are required for FYERS")
    gemini_flag = os.getenv("GEMINI_ENABLED", "false").lower().strip()
    if gemini_flag not in {"true", "false"}:
        raise ValueError("GEMINI_ENABLED must be true or false")
    gemini_key = os.getenv("GEMINI_API_KEY", "")
    model = os.getenv("GEMINI_MODEL", "gemini-3.5-flash").strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", model):
        raise ValueError("GEMINI_MODEL must be a model identifier")
    if gemini_flag == "true" and not gemini_key:
        raise ValueError("GEMINI_API_KEY is required when Gemini is enabled")
    article_ai = os.getenv("ARTICLE_AI_ENABLED", "false").strip().lower()
    if article_ai not in {"true", "false"}:
        raise ValueError("ARTICLE_AI_ENABLED must be true or false")
    if article_ai == "true" and not gemini_key:
        raise ValueError("GEMINI_API_KEY is required for article AI")
    article_model = os.getenv("ARTICLE_AI_MODEL", "gemini-2.5-flash-lite").strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", article_model):
        raise ValueError("ARTICLE_AI_MODEL must be a model identifier")
    refresh_secret = os.getenv("NEWS_REFRESH_SECRET", "").strip()
    if refresh_secret and not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", refresh_secret):
        raise ValueError("NEWS_REFRESH_SECRET must be a 32–128 character URL-safe random token")
    measurement_id = os.getenv("GOOGLE_ANALYTICS_ID", "").strip().upper()
    if measurement_id and not re.fullmatch(r"G-[A-Z0-9]{6,20}", measurement_id):
        raise ValueError("GOOGLE_ANALYTICS_ID must be a GA4 Measurement ID")
    symbols = tuple(dict.fromkeys(s.strip().upper() for s in os.getenv(
        "EARNINGS_SYMBOLS", "AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA").split(",") if s.strip()))
    if len(symbols) > 20 or any(not re.fullmatch(r"[A-Z0-9.^=-]{1,20}", s) for s in symbols):
        raise ValueError("EARNINGS_SYMBOLS must contain at most 20 valid ticker symbols")
    host = os.getenv("HOST", "127.0.0.1").strip()
    if not host:
        raise ValueError("HOST must not be empty")
    # Validate the IANA database at startup, including on Windows via tzdata.
    ZoneInfo("Asia/Kolkata")
    values = {
        "NEWS69_D1_SETTINGS_TOKEN": os.getenv("NEWS69_D1_SETTINGS_TOKEN", ""),
        "NEWS69_CLOUDFLARE_ADMIN": os.getenv("NEWS69_CLOUDFLARE_ADMIN", "").lower() == "true",
        "NEWS69_SHARED_NEWS": os.getenv("NEWS69_SHARED_NEWS", "").lower() == "true",
        "NEWS69_ADMIN_BRIDGE_SECRET": os.getenv("NEWS69_ADMIN_BRIDGE_SECRET", ""),
        "NEWS69_ADMIN_PASSWORD_HASH": os.getenv("NEWS69_ADMIN_PASSWORD_HASH", "").strip(),
        "ADMIN_ORIGIN": _https_origin("ADMIN_ORIGIN", "https://news69.onrender.com"),
        "NEWS69_BOT_ORIGIN": _https_origin("NEWS69_BOT_ORIGIN", "https://telegram-bot-multi-user.onrender.com"),
        "GOOGLE_ANALYTICS_ID": measurement_id,
        "NEWS_REFRESH_SECRET": refresh_secret,
        "HOST": host,
        "PORT": _integer("PORT", 5000, maximum=65535),
        "LOG_LEVEL": logging.getLevelName(log_level),
        "CACHE_BACKEND": cache_backend,
        "CACHE_MAX_ENTRIES": _integer("CACHE_MAX_ENTRIES", 256, maximum=10000),
        "NEWS_CACHE_TTL": _integer("NEWS_CACHE_TTL", 300),
        "QUOTES_CACHE_TTL": _integer("QUOTES_CACHE_TTL", 60),
        "EVENTS_CACHE_TTL": _integer("EVENTS_CACHE_TTL", 3600),
        # Allow shorter timeouts, but never exceed the requested eight seconds.
        "EXTERNAL_TIMEOUT_SECONDS": _integer("EXTERNAL_TIMEOUT_SECONDS", 8, maximum=8),
        "QUOTE_PROVIDER": provider,
        "FYERS_CLIENT_ID": fyers_id,
        "FYERS_ACCESS_TOKEN": fyers_token,
        "ARTICLE_AI_ENABLED": article_ai == "true",
        "ARTICLE_AI_MODEL": article_model,
        "ARTICLE_AI_DAILY_LIMIT": _integer("ARTICLE_AI_DAILY_LIMIT", 10, maximum=1000),
        "GEMINI_ENABLED": gemini_flag == "true",
        "GEMINI_API_KEY": gemini_key,
        "GEMINI_MODEL": model,
        "EARNINGS_SYMBOLS": symbols,
        "INDIA_TIMEZONE": "Asia/Kolkata",
        "MAX_CONTENT_LENGTH": 16 * 1024,
    }
    from services.email_digest import load_email_config
    load_email_config(values, os.environ)
    return values

