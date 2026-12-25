#!/usr/bin/env python3
"""
AKAI LIFT — Lightweight Zero-Dependency Backend Server
Serves static website files and provides a persistent SQLite REST API
for authentication, member profiles, class bookings, workout logs, and inquiries.
"""

import hashlib
import hmac
import io
import json
import mimetypes
import os
import secrets
import smtplib
import socket
import sqlite3
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "gym_data.db"
CONFIG_PATH = BASE_DIR / "config.json"
HOST = os.environ.get("GYM_HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT") or os.environ.get("GYM_PORT") or "8080")


def get_lan_ip() -> str:
    """Return local Wi-Fi/LAN IPv4 address for mobile device testing, falling back to 127.0.0.1."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("10.255.255.255", 1))
            ip = sock.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
        finally:
            sock.close()
    except OSError:
        pass
    return "127.0.0.1"

_LIVE_LOCK = threading.Lock()
LIVE_DATA_VERSION = int(time.time() * 1000)

MEMBER_SESSION_TTL_DAYS = 7
MAX_PASSWORD_LEN = 128
MAX_JSON_BODY_BYTES = 1_000_000
_PAYLOAD_TOO_LARGE = object()


class _SlidingRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter for auth & abuse-prone routes."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[str, list[float]] = {}

    def _prune_unlocked(self, now: float, key: str, window_sec: int) -> list[float]:
        cutoff = now - window_sec
        hits = [ts for ts in self._buckets.get(key, []) if ts > cutoff]
        if hits:
            self._buckets[key] = hits
        else:
            self._buckets.pop(key, None)
        if len(self._buckets) > 4000:
            stale = [k for k, vals in self._buckets.items() if not vals or vals[-1] < now - 3600]
            for k in stale:
                self._buckets.pop(k, None)
        return hits

    def is_limited(self, key: str, max_hits: int, window_sec: int) -> tuple[bool, int]:
        now = time.monotonic()
        with self._lock:
            hits = self._prune_unlocked(now, key, window_sec)
            if len(hits) >= max_hits:
                retry_after = max(1, int(hits[0] + window_sec - now) + 1)
                return True, retry_after
            return False, 0

    def record_hit(self, key: str, window_sec: int) -> None:
        now = time.monotonic()
        with self._lock:
            hits = self._prune_unlocked(now, key, window_sec)
            hits.append(now)
            self._buckets[key] = hits

    def allow_and_record(self, key: str, max_hits: int, window_sec: int) -> tuple[bool, int]:
        now = time.monotonic()
        with self._lock:
            hits = self._prune_unlocked(now, key, window_sec)
            if len(hits) >= max_hits:
                retry_after = max(1, int(hits[0] + window_sec - now) + 1)
                return False, retry_after
            hits.append(now)
            self._buckets[key] = hits
            return True, 0

    def clear(self, key: str) -> None:
        with self._lock:
            self._buckets.pop(key, None)


RATE_LIMITER = _SlidingRateLimiter()


def create_member_session(conn: sqlite3.Connection, user_id: int) -> str:
    """Create a member Bearer session with explicit UTC expiration."""
    token = secrets.token_urlsafe(32)
    now_dt = datetime.now(timezone.utc)
    now = now_dt.isoformat()
    expires_at = (now_dt + timedelta(days=MEMBER_SESSION_TTL_DAYS)).isoformat()
    conn.execute(
        "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        (token, user_id, now, expires_at),
    )
    return token


def bump_live_version() -> int:
    global LIVE_DATA_VERSION
    with _LIVE_LOCK:
        LIVE_DATA_VERSION += 1
        return LIVE_DATA_VERSION

# Single timezone constant for daily streak days (IST, UTC+5:30).
STREAK_TZ = timezone(timedelta(hours=5, minutes=30))
STREAK_MILESTONES = (3, 7, 14, 30, 60, 100)

# --- Static file allowlist (deny by default) -------------------------------
# Only these pages / folders / file types can ever be served to the browser.
# Anything else (server.py, config.json, gym_data.db, __pycache__, .env, .git ...) is blocked.
PUBLIC_PAGES = {"index.html", "auth.html", "profile.html", "checkout.html", "error.html", "admin.html", "admin-manifest.webmanifest"}
PUBLIC_DIRS = {"css", "js", "assets"}
PUBLIC_EXTENSIONS = {
    ".html", ".css", ".js", ".webmanifest",
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg", ".ico",
    ".woff", ".woff2",
}


def parse_bool(value, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def load_config() -> dict:
    cfg = {
        "google_client_id": "",
        "admin_gmail": "",
        "gmail_app_password": "",
        "maintenance_mode": False,
    }
    if CONFIG_PATH.exists():
        try:
            loaded = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                for k, v in loaded.items():
                    if k == "maintenance_mode":
                        cfg["maintenance_mode"] = parse_bool(v, False)
                    elif v is not None:
                        cfg[k] = str(v).strip()
        except Exception as exc:
            sys.stderr.write(f"[config] Failed to parse config.json: {exc}\n")

    cfg["google_client_id"] = os.environ.get("GOOGLE_CLIENT_ID", cfg["google_client_id"]).strip()
    cfg["admin_gmail"] = os.environ.get("ADMIN_GMAIL", cfg["admin_gmail"]).strip()
    cfg["gmail_app_password"] = os.environ.get("GMAIL_APP_PASSWORD", cfg["gmail_app_password"]).replace(" ", "").strip()
    if "MAINTENANCE_MODE" in os.environ:
        cfg["maintenance_mode"] = parse_bool(os.environ.get("MAINTENANCE_MODE"), False)
    return cfg


def save_maintenance_mode_config(enabled: bool) -> bool:
    """Persist maintenance_mode boolean to config.json while preserving existing keys."""
    existing = {}
    if CONFIG_PATH.exists():
        try:
            loaded = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                existing = loaded
        except Exception:
            existing = {}
    existing["maintenance_mode"] = bool(enabled)
    CONFIG_PATH.write_text(json.dumps(existing, indent=2) + "\n", encoding="utf-8")
    return bool(enabled)


def render_error_page_bytes(status_code: int) -> bytes:
    """Load error.html and inject the allowlisted integer status code safely."""
    allowed = {401, 403, 404, 429, 500, 503}
    display_code = str(status_code if status_code in allowed else (500 if status_code >= 500 else 404))
    err_file = BASE_DIR / "error.html"
    if err_file.is_file():
        html = err_file.read_text(encoding="utf-8")
        html = html.replace('data-server-code="404"', f'data-server-code="{display_code}"', 1)
        return html.encode("utf-8")
    fallback = (
        f"<!DOCTYPE html><html><head><meta charset='utf-8'><meta name='robots' content='noindex'>"
        f"<title>{display_code} — AKAI LIFT</title></head>"
        f"<body style='font-family:sans-serif;padding:2rem;text-align:center;'>"
        f"<h1>Error {display_code}</h1><p><a href='/index.html'>Go to home</a></p></body></html>"
    )
    return fallback.encode("utf-8")


def send_gmail_alert_async(event_type: str, auth_method: str, user_info: dict) -> None:
    """Send an activity alert email: via HTTPS Apps Script on Render, or Gmail SMTP locally."""
    subject = f"[AKAI LIFT] {event_type}: {user_info.get('full_name')} ({user_info.get('email')})"
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    body = (
        f"AKAI LIFT — Member Activity Alert\n"
        f"{'=' * 46}\n\n"
        f"Event:       {event_type}\n"
        f"Auth Method: {auth_method}\n"
        f"Member Name: {user_info.get('full_name')}\n"
        f"Member Email:{user_info.get('email')}\n"
        f"Member ID:   {user_info.get('member_code')}\n"
        f"Plan:        {user_info.get('plan_name', user_info.get('plan_id'))} ({user_info.get('billing_cycle')})\n"
        f"Time:        {timestamp}\n"
    )

    if os.environ.get("RENDER"):
        mail_url = os.environ.get("MAIL_SCRIPT_URL", "").strip()
        mail_secret = os.environ.get("MAIL_SCRIPT_SECRET", "").strip()
        if not mail_url or not mail_secret:
            sys.stderr.write(
                f"[notify] {event_type} ({auth_method}) — Render mail alert skipped (MAIL_SCRIPT_URL or MAIL_SCRIPT_SECRET not set).\n"
            )
            return
        if not mail_url.startswith("https://"):
            sys.stderr.write("[notify] Render mail alert skipped (MAIL_SCRIPT_URL must use https://).\n")
            return

        def _render_worker() -> None:
            try:
                payload = json.dumps({
                    "secret": mail_secret,
                    "subject": subject,
                    "body": body,
                    "event_type": event_type,
                    "auth_method": auth_method,
                    "member_email": str(user_info.get("email", "")),
                    "member_name": str(user_info.get("full_name", "")),
                }).encode("utf-8")
                req = urllib.request.Request(
                    mail_url,
                    data=payload,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=12) as resp:
                    resp_raw = resp.read().decode("utf-8", errors="ignore")
                    status_code = getattr(resp, "status", 200)
                    try:
                        resp_json = json.loads(resp_raw) if resp_raw else {}
                    except json.JSONDecodeError:
                        resp_json = {}
                    if status_code >= 400 or resp_json.get("ok") is False:
                        err_msg = resp_json.get("error") or f"HTTP {status_code}"
                        sys.stderr.write(f"[notify] Render mail alert rejected: {err_msg}\n")
                        return
                sys.stderr.write(f"[notify] Render mail alert sent for {user_info.get('email')} ({event_type}).\n")
            except Exception as exc:
                sys.stderr.write(f"[notify] Failed to send Render mail alert: {type(exc).__name__}\n")

        threading.Thread(target=_render_worker, daemon=True).start()
        return

    cfg = load_config()
    admin_gmail = cfg.get("admin_gmail", "")
    app_password = cfg.get("gmail_app_password", "")
    if not admin_gmail or not app_password:
        sys.stderr.write(f"[notify] {event_type} ({auth_method}) for {user_info.get('email')} — Gmail alerts not configured in config.json.\n")
        return

    def _worker() -> None:
        try:
            msg = EmailMessage()
            msg["Subject"] = subject
            msg["From"] = admin_gmail
            msg["To"] = admin_gmail
            msg.set_content(body)
            with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=12) as smtp:
                smtp.login(admin_gmail, app_password)
                smtp.send_message(msg)
            sys.stderr.write(f"[notify] Gmail alert sent to {admin_gmail} for {user_info.get('email')} ({event_type}).\n")
        except Exception as exc:
            sys.stderr.write(f"[notify] Failed to send Gmail alert: {exc}\n")

    threading.Thread(target=_worker, daemon=True).start()


def verify_google_id_token(id_token: str, expected_client_id: str) -> dict:
    """Verify a Google Identity Services ID token against Google's tokeninfo endpoint."""
    url = f"https://oauth2.googleapis.com/tokeninfo?id_token={urllib.parse.quote(id_token)}"
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise ValueError("Google token verification failed.") from exc
    except Exception as exc:
        raise ValueError("Unable to reach Google verification service.") from exc

    if payload.get("aud") != expected_client_id:
        raise ValueError("Google token audience does not match configured Client ID.")
    if payload.get("email_verified") not in ("true", True):
        raise ValueError("Google account email is not verified.")
    if not payload.get("email"):
        raise ValueError("Google token did not include an email address.")
    return payload

PLANS = {
    "essential": {
        "id": "essential",
        "name": "Essential",
        "monthly_price": 1499,
        "annual_price": 1199,
        "perks": [
            "24/7 Main Gym Floor Access",
            "Locker Rooms & Showers",
            "2 Group Classes / Month",
            "Digital Check-In Pass",
        ],
    },
    "performance": {
        "id": "performance",
        "name": "Performance",
        "monthly_price": 2999,
        "annual_price": 2399,
        "perks": [
            "Unlimited Group & HIIT Classes",
            "24/7 All-Zone Floor Access",
            "Monthly InBody & Goal Check-In",
            "Sauna & Recovery Lounge",
        ],
    },
    "elite": {
        "id": "elite",
        "name": "Elite All-Access",
        "monthly_price": 4999,
        "annual_price": 3999,
        "perks": [
            "Everything in Performance",
            "4x 1-on-1 Personal Training / Mo",
            "Cold Plunge & Contrast Therapy",
            "Custom Nutrition & Guest Passes",
        ],
    },
}

SEED_CLASSES = [
    ("cls-mon-1", "Barbell Foundations", "Strength", "Monday", "06:30 AM", "50 min", "Marcus Vance", 16, "Main Lifting Platform"),
    ("cls-mon-2", "Metcon Engine 45", "HIIT", "Monday", "05:30 PM", "45 min", "Elena Rostova", 20, "Turf Conditioning Zone"),
    ("cls-mon-3", "Evening Mobility Flow", "Mobility", "Monday", "07:15 PM", "45 min", "Sora Takahashi", 18, "Studio B"),
    ("cls-tue-1", "Olympic Snatch & C&J", "Strength", "Tuesday", "07:00 AM", "60 min", "Marcus Vance", 12, "Olympic Bay"),
    ("cls-tue-2", "Heavy Bag Boxing", "Combat", "Tuesday", "06:00 PM", "50 min", "Darius Cole", 16, "Combat Ring"),
    ("cls-wed-1", "Hypertrophy Upper/Lower", "Strength", "Wednesday", "06:30 AM", "55 min", "Marcus Vance", 16, "Main Lifting Platform"),
    ("cls-wed-2", "Sled & Kettlebell Burn", "HIIT", "Wednesday", "05:30 PM", "45 min", "Elena Rostova", 18, "Turf Conditioning Zone"),
    ("cls-thu-1", "Athletic Core & Spine", "Mobility", "Thursday", "07:30 AM", "45 min", "Sora Takahashi", 18, "Studio B"),
    ("cls-thu-2", "Muay Thai Conditioning", "Combat", "Thursday", "06:30 PM", "60 min", "Darius Cole", 16, "Combat Ring"),
    ("cls-fri-1", "Deadlift & Posterior Lab", "Strength", "Friday", "06:30 AM", "55 min", "Marcus Vance", 14, "Main Lifting Platform"),
    ("cls-fri-2", "Friday Night Sweat", "HIIT", "Friday", "05:30 PM", "50 min", "Elena Rostova", 22, "Turf Conditioning Zone"),
    ("cls-sat-1", "Weekend Warrior Team WOD", "HIIT", "Saturday", "09:00 AM", "60 min", "Elena Rostova", 24, "Turf Conditioning Zone"),
    ("cls-sat-2", "Sparring & Footwork", "Combat", "Saturday", "11:00 AM", "60 min", "Darius Cole", 14, "Combat Ring"),
    ("cls-sun-1", "Deep Stretch & Breathwork", "Mobility", "Sunday", "10:00 AM", "60 min", "Sora Takahashi", 20, "Recovery Studio"),
]

PRODUCTS = [
    {
        "id": "prod-whey",
        "name": "Akai Lift Whey Isolate (2 kg)",
        "category": "Protein & Supplements",
        "price": 2499.0,
        "hsn_code": "2106",
        "badge": "Best Seller",
        "description": "27g grass-fed whey protein isolate per scoop, cold-filtered with zero added sugar.",
        "variants": ["Double Chocolate", "Vanilla Bean", "Unflavored"],
        "icon": "🥤",
        "image": "assets/products/whey-isolate.jpg",
    },
    {
        "id": "prod-creatine",
        "name": "Micronized Creatine (500 g)",
        "category": "Protein & Supplements",
        "price": 1199.0,
        "hsn_code": "2106",
        "badge": "100 Servings",
        "description": "100% pure micronized creatine monohydrate (5g/scoop) for strength and ATP power.",
        "variants": ["Unflavored", "Citrus"],
        "icon": "⚡",
        "image": "assets/products/creatine-tub.jpg",
    },
    {
        "id": "prod-pre",
        "name": "Ignition Pre-Workout Complex",
        "category": "Protein & Supplements",
        "price": 1599.0,
        "hsn_code": "2106",
        "badge": "High Focus",
        "description": "Clean nitric-oxide pump, 3.2g beta-alanine, and 200mg natural caffeine.",
        "variants": ["Watermelon", "Blueberry Ice"],
        "icon": "🔥",
        "image": "assets/products/preworkout-jar.jpg",
    },
    {
        "id": "prod-eaa",
        "name": "Electrolyte + EAA Hydration",
        "category": "Protein & Supplements",
        "price": 1299.0,
        "hsn_code": "2106",
        "badge": "Intra-Workout",
        "description": "Complete essential amino acid spectrum plus sodium, potassium, and magnesium.",
        "variants": ["Lemon Lime", "Mixed Berry"],
        "icon": "💧",
        "image": "assets/products/hydration-eaa.jpg",
    },
    {
        "id": "prod-belt",
        "name": "Pro Leather Lifting Belt (10mm)",
        "category": "Gym Gear & Essentials",
        "price": 2899.0,
        "hsn_code": "4203",
        "badge": "Competition Spec",
        "description": "Heavy-duty suede-lined 10mm lifting belt engineered for maximal squat and deadlift bracing.",
        "variants": ["Small", "Medium", "Large"],
        "icon": "🏋️",
        "image": "assets/products/lifting-belt.jpg",
    },
    {
        "id": "prod-wraps",
        "name": "Wrist Wraps & Lifting Straps",
        "category": "Gym Gear & Essentials",
        "price": 899.0,
        "hsn_code": "6217",
        "badge": "Bundle",
        "description": "Competition-grade elastic wrist wraps paired with padded heavy-duty lifting straps.",
        "variants": ["Standard Pair"],
        "icon": "🥊",
        "image": "assets/products/wrist-wraps.jpg",
    },
    {
        "id": "prod-shaker",
        "name": "Matte Steel Shaker (750 ml)",
        "category": "Gym Gear & Essentials",
        "price": 799.0,
        "hsn_code": "7323",
        "badge": "Insulated",
        "description": "Double-wall stainless steel shaker bottle with silent internal vortex mixer.",
        "variants": ["Carbon Black", "Platinum"],
        "icon": "🧊",
        "image": "assets/products/steel-shaker.jpg",
    },
    {
        "id": "prod-rope",
        "name": "Speed Jump Rope & Chalk Kit",
        "category": "Gym Gear & Essentials",
        "price": 699.0,
        "hsn_code": "9506",
        "badge": "Conditioning",
        "description": "Ball-bearing coated steel speed cable paired with 2 pure magnesium chalk blocks.",
        "variants": ["Standard Kit"],
        "icon": "🪢",
        "image": "assets/products/jump-rope-chalk.jpg",
    },
]
PRODUCTS_BY_ID = {p["id"]: p for p in PRODUCTS}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def today_streak_date() -> date:
    """Return today's calendar date in STREAK_TZ (IST)."""
    return datetime.now(STREAK_TZ).date()


def canonical_order_status(status: str) -> str:
    """Normalize legacy/display order statuses onto the 4-step pipeline."""
    s = str(status or "").strip().lower()
    if s in ("pending", "confirmed", "order placed", "placed"):
        return "Order Placed"
    if s == "packed":
        return "Packed"
    if s in ("shipped", "dispatched"):
        return "Dispatched"
    if s == "delivered":
        return "Delivered"
    if s == "cancelled":
        return "Cancelled"
    return "Order Placed"


def record_daily_checkin(conn: sqlite3.Connection, user_id: int) -> bool:
    """Record today's check-in idempotently. Returns True only if today was newly inserted."""
    today_str = today_streak_date().isoformat()
    cur = conn.execute(
        "INSERT OR IGNORE INTO checkins (user_id, checkin_date, created_at) VALUES (?, ?, ?)",
        (user_id, today_str, utc_now_iso()),
    )
    return cur.rowcount == 1


def compute_streak(conn: sqlite3.Connection, user_id: int, just_checked_in: bool = False) -> dict:
    """Compute consecutive daily streak metrics strictly on the server from `checkins`."""
    rows = conn.execute(
        "SELECT checkin_date FROM checkins WHERE user_id = ? ORDER BY checkin_date ASC",
        (user_id,),
    ).fetchall()
    parsed_dates: list[date] = []
    date_set: set[date] = set()
    for r in rows:
        try:
            d = date.fromisoformat(r["checkin_date"])
        except ValueError:
            continue
        if d not in date_set:
            date_set.add(d)
            parsed_dates.append(d)

    parsed_dates.sort()
    today = today_streak_date()
    yesterday = today - timedelta(days=1)
    checked_in_today = today in date_set

    # Current streak stays alive if checked in today OR yesterday.
    current = 0
    cursor = today if checked_in_today else (yesterday if yesterday in date_set else None)
    while cursor is not None and cursor in date_set:
        current += 1
        cursor -= timedelta(days=1)

    # Longest streak across all historical check-ins.
    longest = 0
    run = 0
    prev: date | None = None
    for d in parsed_dates:
        if prev is not None and (d - prev).days == 1:
            run += 1
        else:
            run = 1
        if run > longest:
            longest = run
        prev = d

    day_names = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
    last_7_days = []
    for offset in range(6, -1, -1):
        d = today - timedelta(days=offset)
        last_7_days.append({
            "date": d.isoformat(),
            "label": day_names[d.weekday()],
            "done": d in date_set,
        })

    milestone = current if (just_checked_in and current in STREAK_MILESTONES) else None
    return {
        "current": current,
        "longest": longest,
        "checked_in_today": checked_in_today,
        "total_days": len(date_set),
        "last_7_days": last_7_days,
        "just_checked_in": bool(just_checked_in),
        "milestone": milestone,
    }


def hash_password(password: str, salt: str | None = None) -> str:
    if salt is None:
        salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000).hex()
    return f"{salt}${digest}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        salt, expected = stored_hash.split("$", 1)
    except ValueError:
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000).hex()
    return hmac.compare_digest(actual, expected)


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.execute("PRAGMA temp_store = MEMORY")
    return conn


def init_db() -> None:
    with get_db() as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                member_code TEXT UNIQUE NOT NULL,
                full_name TEXT NOT NULL,
                email TEXT UNIQUE NOT NULL,
                phone TEXT DEFAULT '',
                password_hash TEXT NOT NULL,
                avatar_color TEXT DEFAULT '#212529',
                bio TEXT DEFAULT '',
                fitness_goal TEXT DEFAULT 'Muscle Gain',
                experience_level TEXT DEFAULT 'Intermediate',
                age INTEGER DEFAULT 26,
                gender TEXT DEFAULT 'prefer_not',
                height_cm REAL DEFAULT 175,
                weight_kg REAL DEFAULT 75,
                target_weight_kg REAL DEFAULT 72,
                emergency_contact TEXT DEFAULT '',
                plan_id TEXT DEFAULT 'performance',
                billing_cycle TEXT DEFAULT 'monthly',
                auth_provider TEXT DEFAULT 'email',
                member_since TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS auth_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                email TEXT NOT NULL,
                full_name TEXT NOT NULL,
                event_type TEXT NOT NULL,
                auth_method TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS gym_classes (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                day_of_week TEXT NOT NULL,
                time_slot TEXT NOT NULL,
                duration TEXT NOT NULL,
                coach TEXT NOT NULL,
                capacity INTEGER NOT NULL,
                location TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS bookings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                class_id TEXT NOT NULL REFERENCES gym_classes(id) ON DELETE CASCADE,
                booked_at TEXT NOT NULL,
                UNIQUE(user_id, class_id)
            );

            CREATE TABLE IF NOT EXISTS workouts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                duration_min INTEGER NOT NULL,
                calories INTEGER NOT NULL,
                workout_date TEXT NOT NULL,
                notes TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS inquiries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT NOT NULL,
                phone TEXT DEFAULT '',
                interest TEXT DEFAULT 'Free Day Pass',
                message TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS support_tickets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ticket_code TEXT UNIQUE NOT NULL,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                order_code TEXT DEFAULT '',
                name TEXT NOT NULL,
                email TEXT NOT NULL,
                phone TEXT DEFAULT '',
                category TEXT NOT NULL,
                subject TEXT NOT NULL,
                message TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'Open',
                admin_reply TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_code TEXT UNIQUE NOT NULL,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                customer_name TEXT NOT NULL,
                customer_email TEXT NOT NULL,
                customer_phone TEXT DEFAULT '',
                shipping_address TEXT NOT NULL,
                payment_method TEXT NOT NULL,
                payment_summary TEXT NOT NULL,
                promo_code TEXT DEFAULT '',
                subtotal REAL NOT NULL,
                discount REAL NOT NULL,
                shipping REAL NOT NULL,
                total REAL NOT NULL,
                items_json TEXT NOT NULL,
                status TEXT DEFAULT 'Confirmed',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS checkins (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                checkin_date TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(user_id, checkin_date)
            );

            CREATE TABLE IF NOT EXISTS admins (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT UNIQUE NOT NULL,
                full_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'staff',
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS admin_sessions (
                token TEXT PRIMARY KEY,
                admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
                csrf_token TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS admin_activity_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
                admin_email TEXT NOT NULL,
                admin_role TEXT NOT NULL,
                action TEXT NOT NULL,
                target_type TEXT DEFAULT '',
                target_id TEXT DEFAULT '',
                details TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS memberships (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                customer_name TEXT NOT NULL,
                phone TEXT DEFAULT '',
                email TEXT NOT NULL,
                plan_id TEXT NOT NULL,
                billing_cycle TEXT DEFAULT 'monthly',
                amount_paid REAL DEFAULT 0,
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                status TEXT DEFAULT 'active',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS demo_users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                inquiry_id INTEGER REFERENCES inquiries(id) ON DELETE SET NULL,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                name TEXT NOT NULL,
                contact TEXT DEFAULT '',
                email TEXT DEFAULT '',
                phone TEXT DEFAULT '',
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                status TEXT DEFAULT 'active',
                notes TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS products (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                price REAL NOT NULL,
                weight_grams INTEGER DEFAULT 0,
                stock INTEGER DEFAULT 25,
                popularity INTEGER DEFAULT 50,
                badge TEXT DEFAULT '',
                description TEXT DEFAULT '',
                variants_json TEXT DEFAULT '["Standard"]',
                icon TEXT DEFAULT '🏋️',
                image TEXT DEFAULT '',
                is_visible INTEGER DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS site_settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS favorites (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                product_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(user_id, product_id)
            );

            CREATE TABLE IF NOT EXISTS coupons (
                code TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                discount_type TEXT NOT NULL,
                value REAL NOT NULL,
                min_order REAL NOT NULL DEFAULT 0,
                category_filter TEXT DEFAULT '',
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS reviews (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
                title TEXT DEFAULT '',
                comment TEXT NOT NULL,
                verified_buyer INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                UNIQUE(product_id, user_id)
            );
            """
        )

        # Remove expired admin sessions lazily at boot
        conn.execute("DELETE FROM admin_sessions WHERE expires_at < ?", (utc_now_iso(),))

        for cls in SEED_CLASSES:
            conn.execute(
                """
                INSERT OR IGNORE INTO gym_classes
                (id, title, category, day_of_week, time_slot, duration, coach, capacity, location)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                cls,
            )

        user_cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "auth_provider" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN auth_provider TEXT DEFAULT 'email'")
        if "avatar_url" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN avatar_url TEXT DEFAULT ''")
        if "is_blocked" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN is_blocked INTEGER NOT NULL DEFAULT 0")
        if "admin_notes" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN admin_notes TEXT DEFAULT ''")

        order_cols = {r["name"] for r in conn.execute("PRAGMA table_info(orders)").fetchall()}
        if "invoice_number" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN invoice_number TEXT DEFAULT ''")
        if "tax_rate" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN tax_rate REAL DEFAULT 0")
        if "tax_amount" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN tax_amount REAL DEFAULT 0")
        if "payment_status" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN payment_status TEXT DEFAULT 'Paid'")
        if "status_history_json" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN status_history_json TEXT DEFAULT '[]'")
        if "cgst_amount" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN cgst_amount REAL DEFAULT 0")
        if "sgst_amount" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN sgst_amount REAL DEFAULT 0")
        if "bundle_discount" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN bundle_discount REAL DEFAULT 0")
        if "coupon_code" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN coupon_code TEXT DEFAULT ''")
        if "coupon_discount" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN coupon_discount REAL DEFAULT 0")
        if "cancel_reason" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN cancel_reason TEXT DEFAULT ''")
        if "cancelled_from_stage" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN cancelled_from_stage TEXT DEFAULT ''")
        if "cancelled_at" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN cancelled_at TEXT DEFAULT ''")
        if "cancelled_by" not in order_cols:
            conn.execute("ALTER TABLE orders ADD COLUMN cancelled_by TEXT DEFAULT ''")

        prod_cols = {r["name"] for r in conn.execute("PRAGMA table_info(products)").fetchall()}
        if "hsn_code" not in prod_cols:
            conn.execute("ALTER TABLE products ADD COLUMN hsn_code TEXT DEFAULT '2106'")

        inq_cols = {r["name"] for r in conn.execute("PRAGMA table_info(inquiries)").fetchall()}
        if "status" not in inq_cols:
            conn.execute("ALTER TABLE inquiries ADD COLUMN status TEXT DEFAULT 'new'")
        if "admin_note" not in inq_cols:
            conn.execute("ALTER TABLE inquiries ADD COLUMN admin_note TEXT DEFAULT ''")

        rev_cols = {r["name"] for r in conn.execute("PRAGMA table_info(reviews)").fetchall()}
        if "is_hidden" not in rev_cols:
            conn.execute("ALTER TABLE reviews ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0")
        if "admin_reply" not in rev_cols:
            conn.execute("ALTER TABLE reviews ADD COLUMN admin_reply TEXT DEFAULT ''")

        sess_cols = {r["name"] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
        if "expires_at" not in sess_cols:
            conn.execute("ALTER TABLE sessions ADD COLUMN expires_at TEXT DEFAULT ''")
        default_member_exp = (datetime.now(timezone.utc) + timedelta(days=MEMBER_SESSION_TTL_DAYS)).isoformat()
        conn.execute("UPDATE sessions SET expires_at = ? WHERE expires_at IS NULL OR expires_at = ''", (default_member_exp,))
        conn.execute("DELETE FROM sessions WHERE expires_at != '' AND expires_at < ?", (utc_now_iso(),))

        # Backfill invoice numbers, GST split, and status timeline for existing orders safely
        for old_ord in conn.execute("SELECT id, payment_method, invoice_number, tax_amount, cgst_amount, sgst_amount, status, status_history_json, created_at FROM orders").fetchall():
            inv = old_ord["invoice_number"] or f"INV-2026-{old_ord['id']:04d}"
            p_status = "Pending" if old_ord["payment_method"] == "cod" else "Paid"
            tax_amt = float(old_ord["tax_amount"] or 0.0)
            cgst_amt = float(old_ord["cgst_amount"] or 0.0)
            sgst_amt = float(old_ord["sgst_amount"] or 0.0)
            if tax_amt > 0 and cgst_amt == 0 and sgst_amt == 0:
                cgst_amt = round(tax_amt / 2.0, 2)
                sgst_amt = round(tax_amt - cgst_amt, 2)
            raw_hist = (old_ord["status_history_json"] or "").strip()
            if not raw_hist or raw_hist == "[]":
                cur_st = canonical_order_status(old_ord["status"] or "Order Placed")
                c_at = old_ord["created_at"] or utc_now_iso()
                hist = [{"status": "Order Placed", "at": c_at}]
                if cur_st == "Packed":
                    hist.append({"status": "Packed", "at": c_at})
                elif cur_st == "Dispatched":
                    hist.append({"status": "Packed", "at": c_at})
                    hist.append({"status": "Dispatched", "at": c_at})
                elif cur_st == "Delivered":
                    hist.append({"status": "Packed", "at": c_at})
                    hist.append({"status": "Dispatched", "at": c_at})
                    hist.append({"status": "Delivered", "at": c_at})
                elif cur_st == "Cancelled":
                    hist.append({"status": "Cancelled", "at": c_at})
                raw_hist = json.dumps(hist)
            conn.execute(
                """
                UPDATE orders
                SET invoice_number = ?,
                    payment_status = COALESCE(NULLIF(payment_status, ''), ?),
                    cgst_amount = ?,
                    sgst_amount = ?,
                    status_history_json = ?
                WHERE id = ?
                """,
                (inv, p_status, cgst_amt, sgst_amt, raw_hist, old_ord["id"]),
            )

        # Seed products table once from DEFAULT PRODUCTS list
        prod_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM products").fetchone()["cnt"]
        if prod_cnt == 0:
            now = utc_now_iso()
            default_weights = {
                "prod-whey": 2000,
                "prod-creatine": 500,
                "prod-pre": 350,
                "prod-eaa": 400,
                "prod-belt": 1100,
                "prod-wraps": 320,
                "prod-shaker": 380,
                "prod-rope": 450,
            }
            for idx, p in enumerate(PRODUCTS):
                conn.execute(
                    """
                    INSERT OR IGNORE INTO products (
                        id, name, category, price, hsn_code, weight_grams, stock, popularity,
                        badge, description, variants_json, icon, image, is_visible, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                    """,
                    (
                        p["id"],
                        p["name"],
                        p["category"],
                        float(p["price"]),
                        p.get("hsn_code", "2106"),
                        default_weights.get(p["id"], 500),
                        30,
                        max(10, 95 - idx * 5),
                        p.get("badge", ""),
                        p.get("description", ""),
                        json.dumps(p.get("variants", ["Standard"])),
                        p.get("icon", "🏋️"),
                        p.get("image", ""),
                        now,
                        now,
                    ),
                )

        # Seed default business details & signing key inside site_settings once
        now = utc_now_iso()
        conn.execute(
            "INSERT OR IGNORE INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)",
            (
                "business_info",
                json.dumps({
                    "name": "AKAI LIFT",
                    "address": "420 Forge District Blvd, Suite 100",
                    "phone": "(555) 890-4410",
                    "email": "desk@akailift.fit",
                    "gst_number": "27AABCI1234F1Z5",
                    "tax_percent": 18.0,
                }),
                now,
            ),
        )
        conn.execute(
            "INSERT OR IGNORE INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)",
            ("receipt_hmac_secret", json.dumps({"secret": secrets.token_hex(32)}), now),
        )

        # Safe one-time migration to INR pricing, HSN codes & 18% GST for seeded catalog
        inr_migrated = conn.execute("SELECT 1 FROM site_settings WHERE key = 'inr_gst_migration_v1'").fetchone()
        if not inr_migrated:
            for p in PRODUCTS:
                conn.execute(
                    "UPDATE products SET price = ?, hsn_code = ?, updated_at = ? WHERE id = ?",
                    (float(p["price"]), p.get("hsn_code", "2106"), now, p["id"]),
                )
            biz_row = conn.execute("SELECT value_json FROM site_settings WHERE key = 'business_info'").fetchone()
            if biz_row:
                try:
                    biz_obj = json.loads(biz_row["value_json"])
                    if float(biz_obj.get("tax_percent", 0)) in (0.0, 5.0):
                        biz_obj["tax_percent"] = 18.0
                    if not biz_obj.get("gst_number"):
                        biz_obj["gst_number"] = "27AABCI1234F1Z5"
                    conn.execute(
                        "UPDATE site_settings SET value_json = ?, updated_at = ? WHERE key = 'business_info'",
                        (json.dumps(biz_obj), now),
                    )
                except Exception:
                    pass
            conn.execute(
                "INSERT OR REPLACE INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)",
                ("inr_gst_migration_v1", json.dumps({"done": True}), now),
            )

        # Seed promo coupons once if coupons table is empty
        coupon_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM coupons").fetchone()["cnt"]
        if coupon_cnt == 0:
            seed_coupons = [
                ("EVE10", "10% Off Entire Cart", "percent", 10.0, 0.0, "", 1, now),
                ("FIRST200", "₹200 Flat Off Above ₹1,499", "flat", 200.0, 1499.0, "", 1, now),
                ("PRO15", "15% Off Protein & Supplements", "percent", 15.0, 0.0, "Protein & Supplements", 1, now),
                ("FORGE10", "10% Off Member Promo", "percent", 10.0, 0.0, "", 1, now),
            ]
            conn.executemany(
                """
                INSERT OR IGNORE INTO coupons (code, title, discount_type, value, min_order, category_filter, is_active, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                seed_coupons,
            )

        # Seed first Owner admin if no admins exist yet
        admin_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM admins").fetchone()["cnt"]
        if admin_cnt == 0:
            now = utc_now_iso()
            default_email = os.environ.get("IRONFORGE_ADMIN_EMAIL", "admin@akailift.fit").strip().lower()
            env_pw = os.environ.get("IRONFORGE_ADMIN_PASSWORD", "").strip()
            initial_pw = env_pw if env_pw else secrets.token_urlsafe(18)
            conn.execute(
                """
                INSERT INTO admins (email, full_name, password_hash, role, is_active, created_at)
                VALUES (?, ?, ?, 'owner', 1, ?)
                """,
                (default_email, "Club Owner", hash_password(initial_pw), now),
            )
            if env_pw:
                sys.stderr.write(f"[admin] Created initial Owner account -> Email: {default_email}\n")
            else:
                sys.stderr.write(
                    f"[admin] Created initial Owner account -> Email: {default_email} "
                    "(run 'python set_admin_password.py' to set your password)\n"
                )

        # Safely backfill memberships from existing users once if memberships table is empty
        mem_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM memberships").fetchone()["cnt"]
        if mem_cnt == 0:
            now = utc_now_iso()
            today_d = today_streak_date()
            for u in conn.execute("SELECT * FROM users").fetchall():
                plan = PLANS.get(u["plan_id"], PLANS["performance"])
                cycle = "annual" if u["billing_cycle"] == "annual" else "monthly"
                amount = float(plan["annual_price"] * 12 if cycle == "annual" else plan["monthly_price"])
                try:
                    start_d = date.fromisoformat((u["member_since"] or today_d.isoformat())[:10])
                except ValueError:
                    start_d = today_d
                duration_days = 365 if cycle == "annual" else 30
                end_d = start_d + timedelta(days=duration_days)
                conn.execute(
                    """
                    INSERT INTO memberships (
                        user_id, customer_name, phone, email, plan_id, billing_cycle,
                        amount_paid, start_date, end_date, status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
                    """,
                    (
                        u["id"], u["full_name"], u["phone"], u["email"],
                        plan["id"], cycle, amount, start_d.isoformat(), end_d.isoformat(), now, now,
                    ),
                )

        # Safely backfill demo_users from existing trial inquiries once if empty
        demo_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM demo_users").fetchone()["cnt"]
        if demo_cnt == 0:
            now = utc_now_iso()
            for inq in conn.execute("SELECT * FROM inquiries").fetchall():
                try:
                    start_d = date.fromisoformat((inq["created_at"] or now)[:10])
                except ValueError:
                    start_d = today_streak_date()
                end_d = start_d + timedelta(days=3)
                status = "ended" if end_d < today_streak_date() else "active"
                contact = inq["phone"] or inq["email"]
                conn.execute(
                    """
                    INSERT INTO demo_users (
                        inquiry_id, name, contact, email, phone, start_date, end_date,
                        status, notes, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        inq["id"], inq["name"], contact, inq["email"], inq["phone"],
                        start_d.isoformat(), end_d.isoformat(), status, inq["interest"] or "", now,
                    ),
                )

        # Seed realistic sample reviews once if reviews table is empty
        rev_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM reviews").fetchone()["cnt"]
        if rev_cnt == 0:
            now = utc_now_iso()
            sample_reviewers = [
                ("AL-2026-2101", "Aarav Sharma", "aarav@akailift.fit", "Strength & Muscle"),
                ("AL-2026-2102", "Meera Nair", "meera@akailift.fit", "Athletic Endurance"),
            ]
            reviewer_ids = {}
            for mcode, fname, email, goal in sample_reviewers:
                u = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
                if not u:
                    cur_u = conn.execute(
                        """
                        INSERT INTO users (
                            member_code, full_name, email, phone, password_hash,
                            avatar_color, fitness_goal, plan_id, billing_cycle, member_since, created_at
                        ) VALUES (?, ?, ?, ?, ?, '#343a40', ?, 'performance', 'monthly', ?, ?)
                        """,
                        (mcode, fname, email, "+91 98201 11223", hash_password(secrets.token_urlsafe(12)), goal, "2026-02-10", now),
                    )
                    reviewer_ids[email] = cur_u.lastrowid
                else:
                    reviewer_ids[email] = u["id"]

            aarav_id = reviewer_ids["aarav@akailift.fit"]
            meera_id = reviewer_ids["meera@akailift.fit"]
            existing_seed_ord = conn.execute("SELECT id FROM orders WHERE order_code = 'ORD-2026-1001'").fetchone()
            if not existing_seed_ord:
                seed_items = [
                    {"id": "prod-whey", "name": "Akai Lift Whey Isolate (2 kg)", "variant": "Double Chocolate", "price": 2499.0, "qty": 1, "line_total": 2499.0},
                    {"id": "prod-shaker", "name": "Matte Steel Shaker (750 ml)", "variant": "Carbon Black", "price": 799.0, "qty": 1, "line_total": 799.0},
                    {"id": "prod-pre", "name": "Ignition Pre-Workout Complex", "variant": "Watermelon", "price": 1599.0, "qty": 1, "line_total": 1599.0},
                    {"id": "prod-belt", "name": "Pro Leather Lifting Belt (10mm)", "variant": "Medium", "price": 2899.0, "qty": 1, "line_total": 2899.0},
                ]
                seed_hist = json.dumps([
                    {"status": "Order Placed", "at": "2026-11-28T09:00:00+00:00"},
                    {"status": "Packed", "at": "2026-11-28T13:30:00+00:00"},
                    {"status": "Dispatched", "at": "2026-11-29T08:15:00+00:00"},
                    {"status": "Delivered", "at": "2026-12-01T14:20:00+00:00"},
                ])
                conn.execute(
                    """
                    INSERT INTO orders (
                        order_code, invoice_number, user_id, customer_name, customer_email, customer_phone,
                        shipping_address, payment_method, payment_summary, payment_status, promo_code,
                        subtotal, discount, bundle_discount, coupon_code, coupon_discount,
                        tax_rate, tax_amount, cgst_amount, sgst_amount, shipping, total,
                        items_json, status, status_history_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'upi', 'UPI (aarav@okhdfcbank)', 'Paid', '', ?, ?, ?, '', 0, 18.0, ?, ?, ?, 0, ?, ?, 'Delivered', ?, ?)
                    """,
                    (
                        "ORD-2026-1001", "INV-2026-10001", aarav_id, "Aarav Sharma", "aarav@akailift.fit",
                        "+91 98201 11223", "18 Indiranagar 100ft Rd, Bengaluru 560038",
                        7796.0, 329.8, 329.8, 1343.92, 671.96, 671.96, 8810.12,
                        json.dumps(seed_items), seed_hist, "2026-11-28T09:00:00+00:00",
                    ),
                )

            seed_reviews = [
                ("prod-whey", aarav_id, 5, "Clean digestion & smooth mixability", "Zero bloating even post heavy squats, and Double Chocolate mixes effortlessly in cold water.", 1, "2026-12-02T10:15:00+00:00"),
                ("prod-whey", meera_id, 5, "Best isolate macro profile", "Tried a sample at the club desk — 27g protein with clean ingredients and great texture.", 0, "2026-12-04T11:30:00+00:00"),
                ("prod-creatine", meera_id, 5, "Noticeable strength bump in 3 weeks", "Completely unflavored and dissolves fast in pre-workout or electrolyte water.", 0, "2026-12-05T08:40:00+00:00"),
                ("prod-pre", aarav_id, 5, "Steady focus without crash", "Watermelon hits right before morning deadlifts without jittery skin-tingle overload.", 1, "2026-12-03T07:10:00+00:00"),
                ("prod-eaa", meera_id, 4, "Crisp intra-workout hydration", "Lemon Lime keeps cramps away during 60-minute Muay Thai conditioning rounds.", 0, "2026-12-06T16:05:00+00:00"),
                ("prod-belt", aarav_id, 5, "Rock-solid 10mm lumbar support", "Zero break-in pain and holds rigid intra-abdominal pressure on 2x bodyweight pulls.", 1, "2026-12-04T14:50:00+00:00"),
                ("prod-shaker", aarav_id, 5, "Leak-proof & keeps shakes ice cold", "Pairs with the whey combo deal and leaves zero whey clumps behind.", 1, "2026-12-03T18:20:00+00:00"),
            ]
            conn.executemany(
                """
                INSERT OR IGNORE INTO reviews (product_id, user_id, rating, title, comment, verified_buyer, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                seed_reviews,
            )

        # Keep runtime PLANS synced with Website Editor settings across restarts
        sync_runtime_plans_from_content(get_site_content(conn))

        # Performance indexes for fast Admin queries & lookups
        conn.executescript(
            """
            CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
            CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions(admin_id);
            CREATE INDEX IF NOT EXISTS idx_checkins_user_date ON checkins(user_id, checkin_date);
            CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
            CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
            CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);
            CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites(user_id);
            CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id);
            CREATE INDEX IF NOT EXISTS idx_reviews_user ON reviews(user_id);
            """
        )


ADMIN_COOKIE_NAME = "ironforge_admin_session"
ADMIN_SESSION_TTL_HOURS = 12


def log_admin_action(
    conn: sqlite3.Connection,
    admin: dict,
    action: str,
    target_type: str = "",
    target_id: str = "",
    details: str = "",
) -> None:
    conn.execute(
        """
        INSERT INTO admin_activity_log (
            admin_id, admin_email, admin_role, action, target_type, target_id, details, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            admin["id"],
            admin["email"],
            admin["role"],
            action,
            str(target_type)[:60],
            str(target_id)[:80],
            str(details)[:300],
            utc_now_iso(),
        ),
    )


def ist_date_from_iso(iso_str: str) -> date | None:
    if not iso_str:
        return None
    try:
        raw = iso_str.strip()
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            return dt.date()
        return dt.astimezone(STREAK_TZ).date()
    except ValueError:
        try:
            return date.fromisoformat(iso_str[:10])
        except ValueError:
            return None


def last_n_months(count: int = 6) -> list[tuple[str, str]]:
    """Return [(YYYY-MM, 'Dec'), ...] ending at today's IST month."""
    month_abbr = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
    today = today_streak_date()
    year, month = today.year, today.month
    seq = []
    for _ in range(count):
        seq.append((f"{year:04d}-{month:02d}", f"{month_abbr[month - 1]} '{str(year)[2:]}"))
        month -= 1
        if month == 0:
            month = 12
            year -= 1
    seq.reverse()
    return seq


def build_dashboard_payload(conn: sqlite3.Connection) -> dict:
    today = today_streak_date()
    today_iso = today.isoformat()
    in_7_days_iso = (today + timedelta(days=7)).isoformat()
    cur_month = today_iso[:7]

    total_members = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()["cnt"]
    active_memberships = conn.execute(
        "SELECT COUNT(*) AS cnt FROM memberships WHERE status = 'active' AND end_date >= ?",
        (today_iso,),
    ).fetchone()["cnt"]
    expiring_in_7_days = conn.execute(
        "SELECT COUNT(*) AS cnt FROM memberships WHERE status = 'active' AND end_date >= ? AND end_date <= ?",
        (today_iso, in_7_days_iso),
    ).fetchone()["cnt"]
    demo_users_count = conn.execute("SELECT COUNT(*) AS cnt FROM demo_users").fetchone()["cnt"]

    months = last_n_months(6)
    rev_by_month = {ym: 0.0 for ym, _ in months}
    members_by_month = {ym: 0 for ym, _ in months}

    orders_today = 0
    revenue_this_month = 0.0
    for o in conn.execute("SELECT total, status, created_at FROM orders").fetchall():
        d = ist_date_from_iso(o["created_at"] or "")
        if not d:
            continue
        if d == today:
            orders_today += 1
        if str(o["status"] or "").lower() != "cancelled":
            ym = d.isoformat()[:7]
            if ym == cur_month:
                revenue_this_month += float(o["total"] or 0)
            if ym in rev_by_month:
                rev_by_month[ym] += float(o["total"] or 0)

    for m in conn.execute("SELECT amount_paid, status, start_date FROM memberships").fetchall():
        if str(m["status"] or "").lower() == "cancelled":
            continue
        ym = (m["start_date"] or "")[:7]
        if ym == cur_month:
            revenue_this_month += float(m["amount_paid"] or 0)
        if ym in rev_by_month:
            rev_by_month[ym] += float(m["amount_paid"] or 0)

    for u in conn.execute("SELECT member_since, created_at FROM users").fetchall():
        ym = (u["member_since"] or u["created_at"] or "")[:7]
        if ym in members_by_month:
            members_by_month[ym] += 1

    recent_orders = [
        dict(r)
        for r in conn.execute(
            "SELECT order_code, customer_name, total, status, created_at FROM orders ORDER BY id DESC LIMIT 5"
        ).fetchall()
    ]
    recent_activity = [
        dict(r)
        for r in conn.execute(
            "SELECT admin_email, admin_role, action, details, created_at FROM admin_activity_log ORDER BY id DESC LIMIT 6"
        ).fetchall()
    ]

    low_stock_rows = conn.execute(
        "SELECT id, name, stock FROM products WHERE is_visible = 1 AND stock <= 5 ORDER BY stock ASC, name ASC LIMIT 8"
    ).fetchall()
    out_of_stock_count = conn.execute(
        "SELECT COUNT(*) AS cnt FROM products WHERE is_visible = 1 AND stock <= 0"
    ).fetchone()["cnt"]
    new_inquiries = conn.execute(
        "SELECT COUNT(*) AS cnt FROM inquiries WHERE COALESCE(NULLIF(status, ''), 'new') = 'new'"
    ).fetchone()["cnt"]
    pending_orders = conn.execute(
        "SELECT COUNT(*) AS cnt FROM orders WHERE status IN ('Order Placed', 'Packed')"
    ).fetchone()["cnt"]
    today_checkins = conn.execute(
        "SELECT COUNT(*) AS cnt FROM checkins WHERE checkin_date = ?",
        (today_iso,),
    ).fetchone()["cnt"]
    cfg = load_config()

    return {
        "cards": {
            "total_members": total_members,
            "active_memberships": active_memberships,
            "expiring_in_7_days": expiring_in_7_days,
            "demo_users": demo_users_count,
            "orders_today": orders_today,
            "revenue_this_month": round(revenue_this_month, 2),
        },
        "alerts": {
            "low_stock_count": len(low_stock_rows),
            "out_of_stock_count": int(out_of_stock_count),
            "low_stock_items": [dict(r) for r in low_stock_rows],
            "expiring_in_7_days": expiring_in_7_days,
            "new_inquiries": int(new_inquiries),
            "pending_orders": int(pending_orders),
            "today_checkins": int(today_checkins),
            "maintenance_mode": bool(cfg.get("maintenance_mode")),
        },
        "charts": {
            "revenue_per_month": [
                {"month": ym, "label": label, "value": round(rev_by_month[ym], 2)}
                for ym, label in months
            ],
            "new_members_per_month": [
                {"month": ym, "label": label, "value": members_by_month[ym]}
                for ym, label in months
            ],
        },
        "recent_orders": recent_orders,
        "recent_activity": recent_activity,
    }


def get_business_info(conn: sqlite3.Connection) -> dict:
    defaults = {
        "name": "AKAI LIFT",
        "address": "420 Forge District Blvd, Suite 100",
        "phone": "(555) 890-4410",
        "email": "desk@akailift.fit",
        "gst_number": "27AABCI1234F1Z5",
        "tax_percent": 18.0,
    }
    row = conn.execute("SELECT value_json FROM site_settings WHERE key = 'business_info'").fetchone()
    if row:
        try:
            loaded = json.loads(row["value_json"])
            if isinstance(loaded, dict):
                defaults.update(loaded)
        except json.JSONDecodeError:
            pass
    try:
        defaults["tax_percent"] = max(0.0, min(50.0, float(defaults.get("tax_percent", 0))))
    except (TypeError, ValueError):
        defaults["tax_percent"] = 0.0
    return defaults


def get_receipt_secret(conn: sqlite3.Connection) -> str:
    row = conn.execute("SELECT value_json FROM site_settings WHERE key = 'receipt_hmac_secret'").fetchone()
    if row:
        try:
            return json.loads(row["value_json"]).get("secret", "")
        except Exception:
            pass
    sec = secrets.token_hex(32)
    conn.execute(
        "INSERT OR REPLACE INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)",
        ("receipt_hmac_secret", json.dumps({"secret": sec}), utc_now_iso()),
    )
    return sec


def make_receipt_sig(conn: sqlite3.Connection, order_code: str, invoice_number: str) -> str:
    sec = get_receipt_secret(conn)
    msg = f"{order_code}:{invoice_number}".encode("utf-8")
    return hmac.new(sec.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def verify_receipt_sig(conn: sqlite3.Connection, order_code: str, invoice_number: str, sig: str) -> bool:
    if not sig:
        return False
    expected = make_receipt_sig(conn, order_code, invoice_number)
    return hmac.compare_digest(expected, sig.strip())


def row_to_product_dict(row: sqlite3.Row, rating_stats: dict | None = None) -> dict:
    try:
        variants = json.loads(row["variants_json"] or '["Standard"]')
        if not isinstance(variants, list) or not variants:
            variants = ["Standard"]
    except json.JSONDecodeError:
        variants = ["Standard"]
    keys = row.keys()
    stats = (rating_stats or {}).get(row["id"], {})
    return {
        "id": row["id"],
        "name": row["name"],
        "category": row["category"],
        "price": float(row["price"]),
        "hsn_code": (row["hsn_code"] if "hsn_code" in keys else "") or "2106",
        "weight_grams": int(row["weight_grams"] or 0),
        "stock": int(row["stock"] or 0),
        "popularity": int(row["popularity"] or 0),
        "badge": row["badge"] or "",
        "description": row["description"] or "",
        "variants": [str(v) for v in variants],
        "icon": row["icon"] or "🏋️",
        "image": row["image"] or "",
        "is_visible": bool(row["is_visible"]),
        "avg_rating": round(float(stats.get("avg_rating", 0.0)), 1),
        "review_count": int(stats.get("review_count", 0)),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def fetch_product_rating_stats(conn: sqlite3.Connection) -> dict[str, dict]:
    rows = conn.execute(
        """
        SELECT product_id, AVG(rating) AS avg_rating, COUNT(*) AS review_count
        FROM reviews
        WHERE COALESCE(is_hidden, 0) = 0
        GROUP BY product_id
        """
    ).fetchall()
    return {
        r["product_id"]: {
            "avg_rating": round(float(r["avg_rating"] or 0.0), 1),
            "review_count": int(r["review_count"] or 0),
        }
        for r in rows
    }


def fetch_product_reviews(conn: sqlite3.Connection, product_id: str, verified_only: bool = False) -> dict:
    all_rows = conn.execute(
        """
        SELECT r.id, r.product_id, r.user_id, r.rating, r.title, r.comment, r.verified_buyer,
               COALESCE(r.admin_reply, '') AS admin_reply, r.created_at,
               u.full_name AS author_name
        FROM reviews r
        LEFT JOIN users u ON u.id = r.user_id
        WHERE r.product_id = ? AND COALESCE(r.is_hidden, 0) = 0
        ORDER BY r.verified_buyer DESC, r.id DESC
        """,
        (product_id,),
    ).fetchall()
    total_cnt = len(all_rows)
    verified_cnt = sum(1 for r in all_rows if int(r["verified_buyer"] or 0) == 1)
    avg_rating = round(sum(int(r["rating"]) for r in all_rows) / total_cnt, 1) if total_cnt else 0.0
    filtered = [r for r in all_rows if (not verified_only or int(r["verified_buyer"] or 0) == 1)]
    return {
        "product_id": product_id,
        "avg_rating": avg_rating,
        "review_count": total_cnt,
        "verified_count": verified_cnt,
        "reviews": [
            {
                "id": r["id"],
                "product_id": r["product_id"],
                "user_id": r["user_id"],
                "author_name": r["author_name"] or "Akai Lift Member",
                "rating": int(r["rating"]),
                "title": r["title"] or "",
                "comment": r["comment"] or "",
                "verified_buyer": bool(r["verified_buyer"]),
                "admin_reply": r["admin_reply"] or "",
                "created_at": r["created_at"],
            }
            for r in filtered
        ],
    }


def compute_order_pricing(
    conn: sqlite3.Connection,
    raw_items: list,
    promo_code: str = "",
    payment_method: str = "card",
    is_pickup: bool = False,
) -> tuple[dict | None, str | None]:
    """Authoritative server-side calculation for bundles, coupons, GST split (9%+9%), and free shipping."""
    normalized_items = []
    subtotal = 0.0
    stock_updates = []
    cart_qty_by_pid: dict[str, float] = {}
    supplement_subtotal = 0.0

    for entry in raw_items or []:
        if not isinstance(entry, dict):
            continue
        pid = str(entry.get("id", "")).strip()
        p_row = conn.execute("SELECT * FROM products WHERE id = ? AND is_visible = 1", (pid,)).fetchone()
        if not p_row:
            continue
        prod = row_to_product_dict(p_row)
        try:
            qty = max(1, min(25, int(entry.get("qty", 1))))
        except (TypeError, ValueError):
            qty = 1
        variant = str(entry.get("variant", prod["variants"][0])).strip()[:60]
        line_total = round(prod["price"] * qty, 2)
        subtotal = round(subtotal + line_total, 2)
        stock_updates.append((qty, pid))
        cart_qty_by_pid[pid] = round(cart_qty_by_pid.get(pid, 0.0) + line_total, 2)
        if prod["category"] == "Protein & Supplements":
            supplement_subtotal = round(supplement_subtotal + line_total, 2)
        normalized_items.append({
            "id": pid,
            "name": prod["name"],
            "category": prod["category"],
            "hsn_code": prod.get("hsn_code", "2106"),
            "variant": variant,
            "price": prod["price"],
            "qty": qty,
            "line_total": line_total,
        })

    if not normalized_items:
        return None, "No valid products in cart."

    # Automatic Combo Bundle Detection (-10% on combo items)
    combo_pids: set[str] = set()
    bundle_names: list[str] = []
    if "prod-whey" in cart_qty_by_pid and "prod-shaker" in cart_qty_by_pid:
        combo_pids.update({"prod-whey", "prod-shaker"})
        bundle_names.append("Whey Isolate + Steel Shaker")
    if "prod-pre" in cart_qty_by_pid and "prod-eaa" in cart_qty_by_pid:
        combo_pids.update({"prod-pre", "prod-eaa"})
        bundle_names.append("Pre-Workout + Hydration EAA")

    bundle_eligible = round(sum(cart_qty_by_pid[pid] for pid in combo_pids), 2)
    bundle_discount = round(bundle_eligible * 0.10, 2) if bundle_eligible > 0 else 0.0
    bundle_badge = f"Combo Deal Applied: -10% ({' & '.join(bundle_names)})" if bundle_names else ""

    # Coupon validation against coupons SQLite table
    clean_code = str(promo_code or "").strip().upper()
    coupon_discount = 0.0
    coupon_title = ""
    coupon_valid = False
    coupon_message = ""
    if clean_code:
        c_row = conn.execute("SELECT * FROM coupons WHERE UPPER(code) = ? AND is_active = 1", (clean_code,)).fetchone()
        if not c_row:
            coupon_message = f'Coupon "{clean_code}" is invalid or expired. Try EVE10, FIRST200, or PRO15.'
        else:
            min_order = float(c_row["min_order"] or 0.0)
            cat_filter = str(c_row["category_filter"] or "").strip()
            if subtotal < min_order:
                need = round(min_order - subtotal, 2)
                coupon_message = f"{clean_code} requires ₹{min_order:,.0f} minimum subtotal (add ₹{need:,.0f} more)."
            elif cat_filter:
                eligible_cat = 0.0
                for it in normalized_items:
                    if it["category"] == cat_filter:
                        item_bundle = round(it["line_total"] * 0.10, 2) if it["id"] in combo_pids else 0.0
                        eligible_cat += max(0.0, it["line_total"] - item_bundle)
                if eligible_cat <= 0:
                    coupon_message = f"{clean_code} applies only to {cat_filter} products."
                else:
                    coupon_valid = True
                    coupon_title = c_row["title"]
                    if c_row["discount_type"] == "flat":
                        coupon_discount = min(round(eligible_cat, 2), round(float(c_row["value"]), 2))
                    else:
                        coupon_discount = round(eligible_cat * (float(c_row["value"]) / 100.0), 2)
                    coupon_message = f"{clean_code} applied: {coupon_title}!"
            else:
                after_bundle = max(0.0, round(subtotal - bundle_discount, 2))
                coupon_valid = True
                coupon_title = c_row["title"]
                if c_row["discount_type"] == "flat":
                    coupon_discount = min(after_bundle, round(float(c_row["value"]), 2))
                else:
                    coupon_discount = round(after_bundle * (float(c_row["value"]) / 100.0), 2)
                coupon_message = f"{clean_code} applied: {coupon_title}!"

    total_discount = round(min(subtotal, bundle_discount + coupon_discount), 2)
    taxable_amount = round(max(0.0, subtotal - total_discount), 2)
    biz = get_business_info(conn)
    tax_rate = float(biz.get("tax_percent", 18.0))
    tax_amount = round(taxable_amount * (tax_rate / 100.0), 2)
    cgst_amount = round(tax_amount / 2.0, 2)
    sgst_amount = round(tax_amount - cgst_amount, 2)

    free_shipping_threshold = 1999.0
    amount_to_free = max(0.0, round(free_shipping_threshold - taxable_amount, 2))
    shipping = 0.0 if (is_pickup or taxable_amount >= free_shipping_threshold) else 99.0
    total = round(taxable_amount + tax_amount + shipping, 2)

    return {
        "items": normalized_items,
        "stock_updates": stock_updates,
        "subtotal": subtotal,
        "bundle_discount": bundle_discount,
        "bundle_applied": bool(bundle_names),
        "bundle_badge": bundle_badge,
        "coupon_code": clean_code if coupon_valid else "",
        "coupon_title": coupon_title,
        "coupon_discount": coupon_discount,
        "coupon_valid": coupon_valid,
        "coupon_message": coupon_message,
        "discount": total_discount,
        "taxable_amount": taxable_amount,
        "tax_rate": tax_rate,
        "tax_amount": tax_amount,
        "cgst_amount": cgst_amount,
        "sgst_amount": sgst_amount,
        "free_shipping_threshold": free_shipping_threshold,
        "amount_to_free_shipping": amount_to_free,
        "free_shipping_unlocked": taxable_amount >= free_shipping_threshold,
        "shipping": shipping,
        "total": total,
    }, None


def row_to_order_dict(row: sqlite3.Row) -> dict:
    d = dict(row)
    try:
        d["items"] = json.loads(d.pop("items_json", "[]"))
    except json.JSONDecodeError:
        d["items"] = []
    try:
        hist = json.loads(d.pop("status_history_json", "[]") or "[]")
        if not isinstance(hist, list):
            hist = []
    except json.JSONDecodeError:
        hist = []
    d["status_display"] = canonical_order_status(d.get("status", "Order Placed"))
    if not hist:
        hist = [{"status": d["status_display"], "at": d.get("created_at", "")}]
    d["status_history"] = hist
    if not d.get("invoice_number"):
        d["invoice_number"] = f"INV-2026-{d.get('id', 0):04d}"
    d["tax_rate"] = float(d.get("tax_rate") or 0.0)
    d["tax_amount"] = float(d.get("tax_amount") or 0.0)
    cgst = float(d.get("cgst_amount") or 0.0)
    sgst = float(d.get("sgst_amount") or 0.0)
    if d["tax_amount"] > 0 and cgst == 0 and sgst == 0:
        cgst = round(d["tax_amount"] / 2.0, 2)
        sgst = round(d["tax_amount"] - cgst, 2)
    d["cgst_amount"] = cgst
    d["sgst_amount"] = sgst
    d["bundle_discount"] = float(d.get("bundle_discount") or 0.0)
    d["coupon_code"] = d.get("coupon_code") or ""
    d["coupon_discount"] = float(d.get("coupon_discount") or 0.0)
    d["payment_status"] = d.get("payment_status") or "Paid"
    d["cancel_reason"] = d.get("cancel_reason") or ""
    d["cancelled_from_stage"] = d.get("cancelled_from_stage") or ""
    d["cancelled_at"] = d.get("cancelled_at") or ""
    d["cancelled_by"] = d.get("cancelled_by") or ""
    return d


def compute_membership_view(row: sqlite3.Row) -> dict:
    """Calculate days_remaining and green/orange/red color status from today's IST date."""
    today = today_streak_date()
    d = dict(row)
    plan = PLANS.get(d.get("plan_id"), PLANS["performance"])
    d["plan_name"] = plan["name"]
    raw_status = (d.get("status") or "active").lower()

    try:
        end_d = date.fromisoformat(str(d.get("end_date", ""))[:10])
    except ValueError:
        end_d = today

    days_remaining = (end_d - today).days
    d["days_remaining"] = days_remaining
    d["amount_paid"] = round(float(d.get("amount_paid") or 0), 2)

    if raw_status == "cancelled":
        d["color_label"] = "red"
        d["display_status"] = "Cancelled"
        d["filter_bucket"] = "cancelled"
    elif raw_status == "paused":
        d["color_label"] = "grey"
        d["display_status"] = "Paused"
        d["filter_bucket"] = "paused"
    elif days_remaining < 0:
        d["color_label"] = "red"
        d["display_status"] = "Expired"
        d["filter_bucket"] = "expired"
    elif days_remaining <= 7:
        d["color_label"] = "orange"
        d["display_status"] = "Expiring Soon"
        d["filter_bucket"] = "expiring"
    else:
        d["color_label"] = "green"
        d["display_status"] = "Active"
        d["filter_bucket"] = "active"
    return d


def compute_demo_view(row: sqlite3.Row) -> dict:
    today = today_streak_date()
    d = dict(row)
    raw_status = (d.get("status") or "active").lower()
    try:
        end_d = date.fromisoformat(str(d.get("end_date", ""))[:10])
    except ValueError:
        end_d = today
    days_left = (end_d - today).days

    if raw_status == "converted":
        d["effective_status"] = "converted"
        d["display_status"] = "Converted to member"
        d["days_left"] = 0
    elif raw_status == "ended" or days_left < 0:
        d["effective_status"] = "ended"
        d["display_status"] = "Ended"
        d["days_left"] = max(0, days_left)
    else:
        d["effective_status"] = "active"
        d["display_status"] = "Active"
        d["days_left"] = days_left
    return d


def compute_membership_pricing(
    conn: sqlite3.Connection,
    plan_id: str,
    billing_cycle: str = "monthly",
    promo_code: str = "",
) -> tuple[dict | None, str | None]:
    """Server-authoritative pricing, promo code validation, and GST calculation for gym memberships."""
    clean_pid = str(plan_id or "").strip().lower()
    content = get_site_content(conn)
    live_plans = content.get("plans") or {}
    plan_src = live_plans.get(clean_pid) or PLANS.get(clean_pid)
    if not plan_src:
        return None, "Invalid membership plan."

    cycle = "annual" if str(billing_cycle or "").strip().lower() == "annual" else "monthly"
    monthly_rate = float(plan_src.get("monthly_price", PLANS[clean_pid]["monthly_price"]))
    annual_rate = float(plan_src.get("annual_price", PLANS[clean_pid]["annual_price"]))
    subtotal = round(annual_rate * 12.0 if cycle == "annual" else monthly_rate, 2)
    duration_days = 365 if cycle == "annual" else 30

    clean_code = str(promo_code or "").strip().upper()
    coupon_discount = 0.0
    coupon_valid = False
    coupon_message = ""
    if clean_code:
        c_row = conn.execute("SELECT * FROM coupons WHERE UPPER(code) = ? AND is_active = 1", (clean_code,)).fetchone()
        if not c_row:
            coupon_message = f'Coupon "{clean_code}" is invalid or expired. Try EVE10 or FIRST200.'
        else:
            min_order = float(c_row["min_order"] or 0.0)
            cat_filter = str(c_row["category_filter"] or "").strip()
            if cat_filter:
                coupon_message = f"{clean_code} applies only to {cat_filter} shop products."
            elif subtotal < min_order:
                need = round(min_order - subtotal, 2)
                coupon_message = f"{clean_code} requires ₹{min_order:,.0f} minimum subtotal (add ₹{need:,.0f} more)."
            else:
                coupon_valid = True
                if c_row["discount_type"] == "flat":
                    coupon_discount = min(subtotal, round(float(c_row["value"]), 2))
                else:
                    coupon_discount = round(subtotal * (float(c_row["value"]) / 100.0), 2)
                coupon_message = f"{clean_code} applied: {c_row['title']}!"

    taxable_amount = round(max(0.0, subtotal - coupon_discount), 2)
    biz = get_business_info(conn)
    tax_rate = float(biz.get("tax_percent", 18.0))
    tax_amount = round(taxable_amount * (tax_rate / 100.0), 2)
    cgst_amount = round(tax_amount / 2.0, 2)
    sgst_amount = round(tax_amount - cgst_amount, 2)
    total = round(taxable_amount + tax_amount, 2)

    variant_label = "Annual Billing (365 Days)" if cycle == "annual" else "Monthly Billing (30 Days)"
    item = {
        "id": f"plan-{clean_pid}",
        "name": f"AKAI LIFT {plan_src.get('name', clean_pid.title())} Membership",
        "category": "Membership Plan",
        "hsn_code": "999729",
        "variant": variant_label,
        "price": subtotal,
        "qty": 1,
        "line_total": subtotal,
    }

    return {
        "plan": {
            "id": clean_pid,
            "name": plan_src.get("name", clean_pid.title()),
            "tagline": plan_src.get("tagline", ""),
            "monthly_price": monthly_rate,
            "annual_price": annual_rate,
            "perks": plan_src.get("perks", PLANS[clean_pid].get("perks", [])),
            "billing_cycle": cycle,
            "duration_days": duration_days,
        },
        "items": [item],
        "subtotal": subtotal,
        "discount": coupon_discount,
        "bundle_discount": 0.0,
        "bundle_badge": "",
        "coupon_code": clean_code if coupon_valid else "",
        "coupon_valid": coupon_valid,
        "coupon_discount": coupon_discount,
        "coupon_message": coupon_message,
        "tax_rate": tax_rate,
        "tax_amount": tax_amount,
        "cgst_amount": cgst_amount,
        "sgst_amount": sgst_amount,
        "shipping": 0.0,
        "total": total,
    }, None


def upsert_membership_for_user(
    conn: sqlite3.Connection,
    user_id: int,
    is_switch: bool = False,
    status: str = "active",
    amount_override: float | None = None,
) -> None:
    u = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if not u:
        return
    plan = PLANS.get(u["plan_id"], PLANS["performance"])
    cycle = "annual" if u["billing_cycle"] == "annual" else "monthly"
    default_amount = float(plan["annual_price"] * 12 if cycle == "annual" else plan["monthly_price"])
    amount = round(float(amount_override), 2) if amount_override is not None else default_amount
    clean_status = status if status in ("active", "paused", "cancelled") else "active"
    today_d = today_streak_date()
    duration_days = 365 if cycle == "annual" else 30
    end_d = today_d + timedelta(days=duration_days)
    now = utc_now_iso()

    existing = conn.execute(
        "SELECT id FROM memberships WHERE user_id = ? ORDER BY id DESC LIMIT 1",
        (user_id,),
    ).fetchone()
    if existing and is_switch:
        conn.execute(
            """
            UPDATE memberships
            SET customer_name = ?, phone = ?, email = ?, plan_id = ?, billing_cycle = ?,
                amount_paid = ?, start_date = ?, end_date = ?, status = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                u["full_name"], u["phone"], u["email"], plan["id"], cycle,
                amount, today_d.isoformat(), end_d.isoformat(), clean_status, now, existing["id"],
            ),
        )
    elif not existing:
        conn.execute(
            """
            INSERT INTO memberships (
                user_id, customer_name, phone, email, plan_id, billing_cycle,
                amount_paid, start_date, end_date, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                u["id"], u["full_name"], u["phone"], u["email"], plan["id"], cycle,
                amount, today_d.isoformat(), end_d.isoformat(), clean_status, now, now,
            ),
        )


DEFAULT_SITE_CONTENT = {
    "announcement_enabled": False,
    "announcement_text": "New Winter Strength Block is live — Claim your complimentary Free Day Pass below!",
    "hero_eyebrow": "24/7 Performance & Strength Club",
    "hero_title": "Build Raw Strength.",
    "hero_subtext": "Calibrated Olympic lifting platforms, turf conditioning lanes, coach-led small-group classes, and contrast recovery — all tracked in your personal member portal.",
    "hero_cta_text": "Start Membership",
    "hero_image": "assets/hero-gym.jpg",
    "sections": {
        "programs": True,
        "shop": True,
        "membership": True,
        "contact": True,
    },
    "programs": [
        {
            "key": "strength",
            "tag": "Strength",
            "title": "Strength & Hypertrophy",
            "description": "Progressive overload barbell cycles, squat/bench/deadlift technique labs, and calibrated dumbbell hypertrophy blocks.",
        },
        {
            "key": "hiit",
            "tag": "Conditioning",
            "title": "HIIT & Metcon Engine",
            "description": "High-output metabolic conditioning using turf sleds, SkiErgs, assault bikes, and kettlebell complexes to torch fat and boost VO2 max.",
        },
        {
            "key": "olympic",
            "tag": "Power",
            "title": "Olympic Weightlifting",
            "description": "Technical snatch and clean & jerk coaching on competition Eleiko platforms with video bar-path feedback.",
        },
        {
            "key": "combat",
            "tag": "Combat",
            "title": "Boxing & Muay Thai",
            "description": "Heavy-bag power rounds, pad work, defensive footwork, and rotational core conditioning led by pro combat coaches.",
        },
        {
            "key": "mobility",
            "tag": "Mobility",
            "title": "Athletic Mobility & Spine",
            "description": "Joint-capsule resilience, hip and shoulder end-range control, and guided breathwork to keep you lifting pain-free.",
        },
        {
            "key": "recovery",
            "tag": "Recovery",
            "title": "Contrast & Recovery Lab",
            "description": "Finnish cedar sauna, 4°C cold plunge tubs, compression boots, and percussion tools to accelerate tissue recovery.",
        },
    ],
    "plans": {
        "essential": {
            "name": "Essential",
            "monthly_price": 1499,
            "annual_price": 1199,
            "tagline": "Everything you need for independent strength and cardio training.",
            "perks": [
                "24/7 Main Gym Floor Access",
                "Luxury Locker Rooms & Showers",
                "2 Group Classes / Month",
                "Digital Check-In Pass & Workout Log",
            ],
        },
        "performance": {
            "name": "Performance",
            "monthly_price": 2999,
            "annual_price": 2399,
            "tagline": "Unlimited classes plus sauna recovery for dedicated weekly athletes.",
            "perks": [
                "Unlimited Strength, HIIT & Combat Classes",
                "24/7 All-Zone Floor Access",
                "Monthly InBody & Goal Check-In",
                "Sauna & Recovery Lounge Access",
            ],
        },
        "elite": {
            "name": "Elite All-Access",
            "monthly_price": 4999,
            "annual_price": 3999,
            "tagline": "Private 1-on-1 coaching, contrast therapy, and tailored nutrition.",
            "perks": [
                "Everything in Performance Tier",
                "4x 1-on-1 Personal Training / Month",
                "Cold Plunge & Contrast Suite",
                "Custom Macro Plan & 2 Guest Passes",
            ],
        },
    },
    "contact": {
        "address": "420 Forge District Blvd, Suite 100",
        "phone": "(555) 890-4410",
        "email": "desk@akailift.fit",
        "hours": "Mon-Sat 6:00 AM - 9:00 PM | Sun 8:00 AM - 6:00 PM",
    },
    "socials": {
        "instagram": "",
        "youtube": "",
        "facebook": "",
    },
    "footer_tagline": "Strength, conditioning, and contrast recovery designed for people who take consistency seriously.",
    "footer_copyright": "© 2026 AKAI LIFT. All rights reserved.",
    "theme": {
        "accent_color": "#ba181b",
        "bg_color": "#f5f3f4",
        "font_choice": "oswald",
    },
}


def _safe_hex_color(val: str, fallback: str) -> str:
    s = str(val or "").strip()
    if len(s) in (4, 7) and s.startswith("#") and all(c in "0123456789abcdefABCDEF" for c in s[1:]):
        return s
    return fallback


def _safe_url_str(val: str, fallback: str = "") -> str:
    s = str(val or "").strip()[:300]
    if not s:
        return fallback
    low = s.lower()
    if low.startswith("javascript:") or low.startswith("data:") or low.startswith("vbscript:"):
        return fallback
    if low.startswith("http://") or low.startswith("https://") or low.startswith("assets/"):
        return s
    if "." in s and not s.startswith("/"):
        return f"https://{s}"
    return fallback


def sanitize_site_content(raw: dict | None) -> dict:
    base = json.loads(json.dumps(DEFAULT_SITE_CONTENT))
    if not isinstance(raw, dict):
        return base

    base["announcement_enabled"] = bool(raw.get("announcement_enabled", base["announcement_enabled"]))
    base["announcement_text"] = str(raw.get("announcement_text", base["announcement_text"])).strip()[:240]
    base["hero_eyebrow"] = str(raw.get("hero_eyebrow", base["hero_eyebrow"])).strip()[:90] or base["hero_eyebrow"]
    base["hero_title"] = str(raw.get("hero_title", base["hero_title"])).strip()[:90] or base["hero_title"]
    base["hero_subtext"] = str(raw.get("hero_subtext", base["hero_subtext"])).strip()[:400] or base["hero_subtext"]
    base["hero_cta_text"] = str(raw.get("hero_cta_text", base["hero_cta_text"])).strip()[:50] or base["hero_cta_text"]
    base["hero_image"] = _safe_url_str(raw.get("hero_image"), base["hero_image"]) or base["hero_image"]

    raw_sec = raw.get("sections") or {}
    if isinstance(raw_sec, dict):
        for k in ("programs", "shop", "membership", "contact"):
            if k in raw_sec:
                base["sections"][k] = bool(raw_sec[k])

    raw_progs = raw.get("programs")
    if isinstance(raw_progs, list):
        for idx, def_p in enumerate(base["programs"]):
            if idx < len(raw_progs) and isinstance(raw_progs[idx], dict):
                src = raw_progs[idx]
                def_p["tag"] = str(src.get("tag", def_p["tag"])).strip()[:40] or def_p["tag"]
                def_p["title"] = str(src.get("title", def_p["title"])).strip()[:80] or def_p["title"]
                def_p["description"] = str(src.get("description", def_p["description"])).strip()[:260] or def_p["description"]

    raw_plans = raw.get("plans") or {}
    if isinstance(raw_plans, dict):
        for pid, def_pl in base["plans"].items():
            src = raw_plans.get(pid)
            if isinstance(src, dict):
                def_pl["name"] = str(src.get("name", def_pl["name"])).strip()[:50] or def_pl["name"]
                def_pl["tagline"] = str(src.get("tagline", def_pl["tagline"])).strip()[:180] or def_pl["tagline"]
                try:
                    def_pl["monthly_price"] = max(1, min(99999, int(round(float(src.get("monthly_price", def_pl["monthly_price"]))))))
                except (TypeError, ValueError):
                    pass
                try:
                    def_pl["annual_price"] = max(1, min(99999, int(round(float(src.get("annual_price", def_pl["annual_price"]))))))
                except (TypeError, ValueError):
                    pass
                perks = src.get("perks")
                if isinstance(perks, list):
                    cleaned = [str(p).strip()[:100] for p in perks if str(p).strip()]
                    if cleaned:
                        def_pl["perks"] = cleaned[:6]

    raw_contact = raw.get("contact") or {}
    if isinstance(raw_contact, dict):
        for k in ("address", "phone", "email", "hours"):
            if k in raw_contact:
                base["contact"][k] = str(raw_contact[k]).strip()[:160] or base["contact"][k]

    raw_soc = raw.get("socials") or {}
    if isinstance(raw_soc, dict):
        for k in ("instagram", "youtube", "facebook"):
            if k in raw_soc:
                base["socials"][k] = _safe_url_str(raw_soc[k], "")

    if "footer_tagline" in raw:
        base["footer_tagline"] = str(raw["footer_tagline"]).strip()[:240] or base["footer_tagline"]
    if "footer_copyright" in raw:
        base["footer_copyright"] = str(raw["footer_copyright"]).strip()[:160] or base["footer_copyright"]

    raw_theme = raw.get("theme") or {}
    if isinstance(raw_theme, dict):
        base["theme"]["accent_color"] = _safe_hex_color(raw_theme.get("accent_color"), base["theme"]["accent_color"])
        base["theme"]["bg_color"] = _safe_hex_color(raw_theme.get("bg_color"), base["theme"]["bg_color"])
        fc = str(raw_theme.get("font_choice", base["theme"]["font_choice"])).strip().lower()
        base["theme"]["font_choice"] = fc if fc in ("oswald", "modern", "bold", "classic") else "oswald"

    return base


def get_site_content(conn: sqlite3.Connection) -> dict:
    row = conn.execute("SELECT value_json FROM site_settings WHERE key = 'website_content'").fetchone()
    if not row:
        return json.loads(json.dumps(DEFAULT_SITE_CONTENT))
    try:
        return sanitize_site_content(json.loads(row["value_json"]))
    except json.JSONDecodeError:
        return json.loads(json.dumps(DEFAULT_SITE_CONTENT))


def sync_runtime_plans_from_content(content: dict) -> None:
    """Keep runtime PLANS names and prices synced with Website Editor saves."""
    c_plans = content.get("plans") or {}
    for pid, p_info in PLANS.items():
        src = c_plans.get(pid)
        if isinstance(src, dict):
            p_info["name"] = src.get("name", p_info["name"])
            p_info["monthly_price"] = src.get("monthly_price", p_info["monthly_price"])
            p_info["annual_price"] = src.get("annual_price", p_info["annual_price"])
            if src.get("perks"):
                p_info["perks"] = src["perks"]


def restore_order_stock(conn: sqlite3.Connection, order_row: sqlite3.Row, now: str) -> None:
    """Restore product inventory when an order transitions to Cancelled."""
    try:
        items = json.loads(order_row["items_json"] or "[]")
    except Exception:
        items = []
    for it in items:
        pid = str(it.get("id", "")).strip()
        try:
            qty = max(0, int(it.get("qty", 0)))
        except (TypeError, ValueError):
            qty = 0
        if pid and qty > 0:
            conn.execute(
                "UPDATE products SET stock = stock + ?, updated_at = ? WHERE id = ?",
                (qty, now, pid),
            )


def fetch_user_support_tickets(conn: sqlite3.Connection, user_id: int) -> list[dict]:
    rows = conn.execute(
        """
        SELECT id, ticket_code, user_id, order_code, name, email, phone, category,
               subject, message, status, admin_reply, created_at, updated_at
        FROM support_tickets
        WHERE user_id = ?
        ORDER BY id DESC
        """,
        (user_id,),
    ).fetchall()
    return [dict(r) for r in rows]


def fetch_admin_support_tickets(conn: sqlite3.Connection, qs: dict | None = None) -> dict:
    qs = qs or {}
    q = (qs.get("q", [""])[0] or "").strip().lower()
    st_filter = (qs.get("status", ["all"])[0] or "all").strip()
    rows = conn.execute(
        """
        SELECT t.*, u.member_code
        FROM support_tickets t
        LEFT JOIN users u ON u.id = t.user_id
        ORDER BY
          CASE t.status
            WHEN 'Open' THEN 0
            WHEN 'In Progress' THEN 1
            WHEN 'Resolved' THEN 2
            ELSE 3
          END,
          t.id DESC
        """
    ).fetchall()
    all_items = [dict(r) for r in rows]
    counts = {
        "Open": sum(1 for t in all_items if t.get("status") == "Open"),
        "In Progress": sum(1 for t in all_items if t.get("status") == "In Progress"),
        "Resolved": sum(1 for t in all_items if t.get("status") == "Resolved"),
        "Closed": sum(1 for t in all_items if t.get("status") == "Closed"),
    }
    filtered = []
    for t in all_items:
        if st_filter.lower() != "all" and (t.get("status") or "").lower() != st_filter.lower():
            continue
        if q:
            hay = f"{t.get('ticket_code','')} {t.get('name','')} {t.get('email','')} {t.get('order_code','')} {t.get('category','')} {t.get('subject','')} {t.get('message','')}".lower()
            if q not in hay:
                continue
        filtered.append(t)
    return {"tickets": filtered, "counts": counts}


def generate_invoice_pdf_bytes(conn: sqlite3.Connection, order_dict: dict) -> bytes:
    """Build a Graphite & Ember branded AKAI LIFT GST PDF bill using reportlab."""
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.utils import simpleSplit
    from reportlab.pdfgen import canvas as pdf_canvas

    biz = get_business_info(conn)
    buf = io.BytesIO()
    c = pdf_canvas.Canvas(buf, pagesize=A4)
    w, h = A4
    m = 36
    cw = w - 2 * m

    graphite = colors.HexColor("#0B090A")
    ember = colors.HexColor("#BA181B")
    ember_bright = colors.HexColor("#E5383B")
    ember_soft = colors.HexColor("#F5F3F4")
    ember_ink = colors.HexColor("#660708")
    ink_dark = colors.HexColor("#161A1D")
    ink_muted = colors.HexColor("#575253")
    bg_soft = colors.HexColor("#F5F3F4")
    border_col = colors.HexColor("#D3D3D3")
    emerald = colors.HexColor("#1F6F50")
    emerald_soft = colors.HexColor("#EDF7F0")
    red_ink = colors.HexColor("#A4161A")
    red_soft = colors.HexColor("#FDECEF")

    inv_no = str(order_dict.get("invoice_number", "INV-2026-0001"))
    ord_code = str(order_dict.get("order_code", ""))
    status_disp = canonical_order_status(order_dict.get("status_display") or order_dict.get("status") or "Order Placed")
    pay_status = str(order_dict.get("payment_status", "Paid"))
    is_cancelled = status_disp == "Cancelled"

    def draw_header(compact: bool = False) -> float:
        hh = 64 if compact else 114
        c.setFillColor(graphite)
        c.rect(0, h - hh, w, hh, fill=1, stroke=0)
        c.setFillColor(ember)
        c.rect(0, h - hh - 4, w, 4, fill=1, stroke=0)

        if compact:
            c.setFillColor(colors.white)
            c.setFont("Helvetica-Bold", 13)
            c.drawString(m, h - 38, f"{biz.get('name', 'AKAI LIFT')}  —  TAX INVOICE (CONT.)")
            c.setFillColor(ember_bright)
            c.setFont("Helvetica-Bold", 9.5)
            c.drawRightString(w - m, h - 38, f"Invoice {inv_no}  |  {ord_code}")
            return h - hh - 20

        # Monogram mark
        c.setFillColor(ember)
        c.roundRect(m, h - 78, 44, 44, 8, fill=1, stroke=0)
        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 17)
        c.drawCentredString(m + 22, h - 62, "IF")

        # Left Brand & Address
        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 16.5)
        c.drawString(m + 56, h - 48, str(biz.get("name", "AKAI LIFT"))[:34])

        c.setFont("Helvetica", 8.8)
        c.setFillColor(colors.HexColor("#D4D4D8"))
        addr_lines = simpleSplit(str(biz.get("address", "420 Forge District Blvd, Suite 100")), "Helvetica", 8.8, 250)[:2]
        ay = h - 64
        for line in addr_lines:
            c.drawString(m + 56, ay, line)
            ay -= 11

        gst = biz.get("gst_number", "")
        contact_line = f"GSTIN: {gst or '27AABCI1234F1Z5'}  |  {biz.get('phone', '')}  |  {biz.get('email', '')}"
        c.setFillColor(ember_bright)
        c.setFont("Helvetica-Bold", 8.2)
        c.drawString(m + 56, ay - 2, contact_line[:68])

        # Right Invoice Badge & IDs
        badge_w = 138
        badge_x = w - m - badge_w
        c.setFillColor(red_soft if is_cancelled else ember_soft)
        c.roundRect(badge_x, h - 50, badge_w, 20, 5, fill=1, stroke=0)
        c.setFillColor(red_ink if is_cancelled else ember_ink)
        c.setFont("Helvetica-Bold", 8.5)
        c.drawCentredString(badge_x + badge_w / 2, h - 43, "CANCELLED INVOICE" if is_cancelled else "GST TAX INVOICE")

        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 10.5)
        c.drawRightString(w - m, h - 69, f"Invoice #: {inv_no}")
        c.setFillColor(ember_bright)
        c.setFont("Helvetica-Bold", 9)
        c.drawRightString(w - m, h - 84, f"Order ID: {ord_code}")
        bill_dt = ist_date_from_iso(order_dict.get("created_at", ""))
        bill_date_str = bill_dt.isoformat() if bill_dt else today_streak_date().isoformat()
        c.setFillColor(colors.HexColor("#D4D4D8"))
        c.setFont("Helvetica", 8.5)
        c.drawRightString(w - m, h - 98, f"Issued: {bill_date_str}")
        return h - 138

    def draw_table_header(top_y: float) -> float:
        c.setFillColor(graphite)
        c.rect(m, top_y - 24, cw, 24, fill=1, stroke=0)
        c.setFillColor(ember)
        c.rect(m, top_y - 25.5, cw, 1.5, fill=1, stroke=0)
        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 8.2)
        c.drawString(m + 10, top_y - 15.5, "ITEM DESCRIPTION & HSN")
        c.drawString(m + 236, top_y - 15.5, "VARIANT")
        c.drawRightString(m + 394, top_y - 15.5, "UNIT RATE")
        c.drawCentredString(m + 428, top_y - 15.5, "QTY")
        c.drawRightString(w - m - 10, top_y - 15.5, "AMOUNT")
        return top_y - 26

    def draw_footer() -> None:
        c.setStrokeColor(ember)
        c.setLineWidth(1)
        c.line(m, 52, w - m, 52)
        c.setFillColor(ink_muted)
        c.setFont("Helvetica", 8)
        c.drawString(m, 36, f"Thank you for training with {biz.get('name', 'AKAI LIFT')}. Authorized computer-generated GST invoice.")
        c.setFillColor(graphite)
        c.setFont("Helvetica-Bold", 8)
        c.drawRightString(w - m, 36, f"{inv_no}  |  {ord_code}")

    y = draw_header(compact=False)

    # Two balanced customer + order metadata cards
    gap = 14
    card_w = (cw - gap) / 2.0
    card_h = 108
    c1_x = m
    c2_x = m + card_w + gap

    for cx, title in ((c1_x, "BILLED TO & SHIPPING ADDRESS"), (c2_x, "ORDER & PAYMENT DETAILS")):
        c.setFillColor(colors.white)
        c.setStrokeColor(border_col)
        c.setLineWidth(0.8)
        c.roundRect(cx, y - card_h, card_w, card_h, 6, fill=1, stroke=1)
        c.setFillColor(bg_soft)
        c.rect(cx + 0.5, y - 22, card_w - 1, 21.5, fill=1, stroke=0)
        c.setFillColor(ember)
        c.rect(cx, y - 22, 3, 22, fill=1, stroke=0)
        c.setFillColor(graphite)
        c.setFont("Helvetica-Bold", 8)
        c.drawString(cx + 10, y - 14.5, title)

    # Card 1 Body
    c.setFillColor(graphite)
    c.setFont("Helvetica-Bold", 10)
    c.drawString(c1_x + 11, y - 38, str(order_dict.get("customer_name", "Customer"))[:38])
    c.setFillColor(ink_muted)
    c.setFont("Helvetica", 8.5)
    c.drawString(c1_x + 11, y - 51, str(order_dict.get("customer_email", ""))[:44])
    c.drawString(c1_x + 11, y - 63, f"Phone: {order_dict.get('customer_phone') or '—'}"[:44])

    c.setFillColor(ink_dark)
    c.setFont("Helvetica", 8.3)
    ship_lines = simpleSplit(str(order_dict.get("shipping_address", "Club Desk Pickup")), "Helvetica", 8.3, card_w - 22)[:2]
    sy = y - 78
    for sl in ship_lines:
        c.drawString(c1_x + 11, sy, sl)
        sy -= 11

    # Card 2 Body (aligned key-value rows)
    bill_dt = ist_date_from_iso(order_dict.get("created_at", ""))
    bill_date_str = bill_dt.isoformat() if bill_dt else today_streak_date().isoformat()
    meta_rows = [
        ("Invoice Date", bill_date_str, ink_dark),
        ("Order Stage", status_disp, red_ink if is_cancelled else emerald if status_disp == "Delivered" else ember_ink),
        ("Payment Status", pay_status, red_ink if "Cancel" in pay_status or "Refund" in pay_status else emerald if pay_status == "Paid" else ink_dark),
        ("Payment Mode", str(order_dict.get("payment_summary") or order_dict.get("payment_method") or "Card")[:24], ink_dark),
    ]
    my = y - 40
    for k_lbl, v_val, v_col in meta_rows:
        c.setFillColor(ink_muted)
        c.setFont("Helvetica", 8.5)
        c.drawString(c2_x + 11, my, k_lbl)
        c.setFillColor(v_col)
        c.setFont("Helvetica-Bold", 8.7)
        c.drawRightString(c2_x + card_w - 11, my, str(v_val))
        my -= 17

    y = y - card_h - 20
    y = draw_table_header(y)

    # Line items with alternating rows & wrapped descriptions
    items = order_dict.get("items", []) or []
    for idx, item in enumerate(items):
        name_txt = str(item.get("name", "Product"))
        name_lines = simpleSplit(name_txt, "Helvetica-Bold", 9, 214)[:2]
        row_h = 32 if len(name_lines) == 1 else 42
        if y - row_h < 188:
            draw_footer()
            c.showPage()
            y = draw_header(compact=True)
            y = draw_table_header(y)

        c.setFillColor(bg_soft if idx % 2 == 1 else colors.white)
        c.rect(m, y - row_h, cw, row_h, fill=1, stroke=0)
        c.setStrokeColor(border_col)
        c.setLineWidth(0.6)
        c.line(m, y - row_h, w - m, y - row_h)

        c.setFillColor(graphite)
        c.setFont("Helvetica-Bold", 9)
        ty = y - 13
        for nl in name_lines:
            c.drawString(m + 10, ty, nl)
            ty -= 11
        c.setFillColor(ink_muted)
        c.setFont("Helvetica", 7.6)
        c.drawString(m + 10, ty, f"HSN Code: {item.get('hsn_code', '2106')}")

        c.setFillColor(ink_dark)
        c.setFont("Helvetica", 8.5)
        variant_lines = simpleSplit(str(item.get("variant", "Standard")), "Helvetica", 8.5, 92)[:2]
        vy = y - 15
        for vl in variant_lines:
            c.drawString(m + 236, vy, vl)
            vy -= 10

        c.setFont("Helvetica", 8.8)
        c.drawRightString(m + 394, y - 16, f"Rs.{float(item.get('price', 0)):,.2f}")
        c.setFont("Helvetica-Bold", 8.8)
        c.drawCentredString(m + 428, y - 16, str(int(item.get("qty", 1))))
        c.setFillColor(graphite)
        c.drawRightString(w - m - 10, y - 16, f"Rs.{float(item.get('line_total', 0)):,.2f}")
        y -= row_h

    # Ensure summary section has enough height
    if y < 205:
        draw_footer()
        c.showPage()
        y = draw_header(compact=True)

    y -= 18

    # Totals rows computation
    totals_rows = [("Taxable Subtotal", f"Rs.{float(order_dict.get('subtotal', 0)):,.2f}", ink_dark)]
    b_disc = float(order_dict.get("bundle_discount", 0) or 0)
    c_disc = float(order_dict.get("coupon_discount", 0) or 0)
    disc_total = float(order_dict.get("discount", 0) or 0)
    if b_disc > 0:
        totals_rows.append(("Combo Bundle (-10%)", f"-Rs.{b_disc:,.2f}", emerald))
    if c_disc > 0:
        c_lbl = f"Coupon ({order_dict.get('coupon_code') or 'PROMO'})"
        totals_rows.append((c_lbl, f"-Rs.{c_disc:,.2f}", emerald))
    if disc_total > 0 and b_disc == 0 and c_disc == 0:
        totals_rows.append(("Discount", f"-Rs.{disc_total:,.2f}", emerald))
    tax_r = float(order_dict.get("tax_rate", 18) or 18)
    tax_amt = float(order_dict.get("tax_amount", 0) or 0)
    cgst = float(order_dict.get("cgst_amount", round(tax_amt / 2.0, 2)))
    sgst = float(order_dict.get("sgst_amount", round(tax_amt - cgst, 2)))
    half_r = tax_r / 2.0
    totals_rows.append((f"CGST ({half_r:.1f}%)", f"Rs.{cgst:,.2f}", ink_dark))
    totals_rows.append((f"SGST ({half_r:.1f}%)", f"Rs.{sgst:,.2f}", ink_dark))
    ship = float(order_dict.get("shipping", 0) or 0)
    totals_rows.append(("Delivery Fee", "FREE" if ship == 0 else f"Rs.{ship:,.2f}", emerald if ship == 0 else ink_dark))

    rw = 232
    rx = w - m - rw
    row_step = 18
    totals_box_h = len(totals_rows) * row_step + 44

    lw = cw - rw - 16
    lx = m

    # Left card: GST declaration, cancellation details (if any), and Customer Support info
    c.setFillColor(bg_soft)
    c.setStrokeColor(border_col)
    c.setLineWidth(0.8)
    c.roundRect(lx, y - totals_box_h, lw, totals_box_h, 6, fill=1, stroke=1)
    c.setFillColor(red_ink if is_cancelled else graphite)
    c.rect(lx, y - totals_box_h, 3, totals_box_h, fill=1, stroke=0)

    ny = y - 16
    c.setFillColor(graphite)
    c.setFont("Helvetica-Bold", 8.2)
    c.drawString(lx + 12, ny, "TAX & ORDER NOTES")
    ny -= 13
    c.setFillColor(ink_muted)
    c.setFont("Helvetica", 7.8)
    tax_note = "Intra-state GST is split equally into CGST (9%) and SGST (9%) on taxable value after discounts."
    for nl in simpleSplit(tax_note, "Helvetica", 7.8, lw - 24)[:3]:
        c.drawString(lx + 12, ny, nl)
        ny -= 10

    if is_cancelled:
        c.setFillColor(red_ink)
        c.setFont("Helvetica-Bold", 8)
        from_st = order_dict.get("cancelled_from_stage") or "Order"
        reason_s = order_dict.get("cancel_reason") or "Cancelled on request"
        c.drawString(lx + 12, ny - 3, f"Cancelled from {from_st}")
        ny -= 13
        c.setFont("Helvetica", 7.8)
        for rl in simpleSplit(f"Reason: {reason_s} | Payment: {pay_status}", "Helvetica", 7.8, lw - 24)[:2]:
            c.drawString(lx + 12, ny, rl)
            ny -= 10
    else:
        c.setFillColor(graphite)
        c.setFont("Helvetica-Bold", 7.8)
        c.drawString(lx + 12, ny - 5, "CUSTOMER SUPPORT")
        ny -= 15
        c.setFillColor(ink_muted)
        c.setFont("Helvetica", 7.8)
        sup_txt = f"Need help with delivery or returns? Open Help & Support in your Member Portal or email {biz.get('email', 'desk@akailift.fit')}."
        for sl in simpleSplit(sup_txt, "Helvetica", 7.8, lw - 24)[:3]:
            c.drawString(lx + 12, ny, sl)
            ny -= 10

    # Right card: Itemized totals + Ember GRAND TOTAL footer bar
    c.setFillColor(colors.white)
    c.setStrokeColor(border_col)
    c.setLineWidth(0.8)
    c.roundRect(rx, y - totals_box_h, rw, totals_box_h, 6, fill=1, stroke=1)

    ty = y - 16
    for lbl, val, val_col in totals_rows:
        c.setFont("Helvetica", 8.8)
        c.setFillColor(ink_muted)
        c.drawString(rx + 12, ty, lbl)
        c.setFont("Helvetica-Bold", 8.8)
        c.setFillColor(val_col)
        c.drawRightString(rx + rw - 12, ty, val)
        ty -= row_step

    grand_y = y - totals_box_h
    c.setFillColor(red_ink if is_cancelled else ember)
    c.roundRect(rx, grand_y, rw, 28, 5, fill=1, stroke=0)
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 10)
    c.drawString(rx + 12, grand_y + 10, "GRAND TOTAL")
    c.drawRightString(rx + rw - 12, grand_y + 10, f"Rs.{float(order_dict.get('total', 0)):,.2f}")

    draw_footer()
    c.showPage()
    c.save()
    return buf.getvalue()


def sanitize_user(row: sqlite3.Row) -> dict:
    plan = PLANS.get(row["plan_id"], PLANS["essential"])
    keys = row.keys()
    return {
        "id": row["id"],
        "member_code": row["member_code"],
        "full_name": row["full_name"],
        "email": row["email"],
        "phone": row["phone"],
        "avatar_color": row["avatar_color"],
        "avatar_url": row["avatar_url"] if "avatar_url" in keys else "",
        "bio": row["bio"],
        "fitness_goal": row["fitness_goal"],
        "experience_level": row["experience_level"],
        "age": row["age"],
        "gender": row["gender"],
        "height_cm": row["height_cm"],
        "weight_kg": row["weight_kg"],
        "target_weight_kg": row["target_weight_kg"],
        "emergency_contact": row["emergency_contact"],
        "plan_id": row["plan_id"],
        "plan_name": plan["name"],
        "billing_cycle": row["billing_cycle"],
        "member_since": row["member_since"],
        "is_blocked": bool(row["is_blocked"]) if "is_blocked" in keys else False,
        "admin_notes": row["admin_notes"] if "admin_notes" in keys else "",
    }


def fetch_user_favorites(conn: sqlite3.Connection, user_id: int) -> list[dict]:
    rows = conn.execute(
        """
        SELECT f.id AS fav_id, f.product_id, f.created_at AS saved_at,
               p.name, p.category, p.price, p.stock, p.badge, p.image, p.icon, p.is_visible
        FROM favorites f
        LEFT JOIN products p ON p.id = f.product_id
        WHERE f.user_id = ?
        ORDER BY f.id DESC
        """,
        (user_id,),
    ).fetchall()
    items = []
    for r in rows:
        items.append({
            "id": r["fav_id"],
            "product_id": r["product_id"],
            "name": r["name"] or r["product_id"],
            "category": r["category"] or "Shop Item",
            "price": float(r["price"] or 0.0),
            "stock": int(r["stock"] or 0),
            "badge": r["badge"] or "",
            "image": r["image"] or "",
            "icon": r["icon"] or "🏋️",
            "is_visible": bool(r["is_visible"]) if r["is_visible"] is not None else True,
            "saved_at": r["saved_at"],
        })
    return items


def build_member_admin_summary(conn: sqlite3.Connection, row: sqlite3.Row) -> dict:
    uid = row["id"]
    u = sanitize_user(row)
    streak = compute_streak(conn, uid)
    last_row = conn.execute(
        "SELECT checkin_date FROM checkins WHERE user_id = ? ORDER BY checkin_date DESC LIMIT 1",
        (uid,),
    ).fetchone()
    mem_row = conn.execute(
        "SELECT * FROM memberships WHERE user_id = ? ORDER BY id DESC LIMIT 1",
        (uid,),
    ).fetchone()
    mem_view = compute_membership_view(mem_row) if mem_row else None
    ord_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM orders WHERE user_id = ?", (uid,)).fetchone()["cnt"]
    fav_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM favorites WHERE user_id = ?", (uid,)).fetchone()["cnt"]
    return {
        **u,
        "streak_current": streak["current"],
        "streak_longest": streak["longest"],
        "total_checkins": streak["total_days"],
        "last_checkin": last_row["checkin_date"] if last_row else "",
        "membership_status": mem_view["display_status"] if mem_view else "No Record",
        "membership_color": mem_view["color_label"] if mem_view else "grey",
        "days_remaining": mem_view["days_remaining"] if mem_view else 0,
        "orders_count": ord_cnt,
        "favorites_count": fav_cnt,
    }


def fetch_member_admin_detail(conn: sqlite3.Connection, user_id: int) -> dict | None:
    row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if not row:
        return None
    bundle = fetch_user_bundle(conn, user_id)
    checkins = [
        dict(r)
        for r in conn.execute(
            "SELECT id, checkin_date, created_at FROM checkins WHERE user_id = ? ORDER BY checkin_date DESC",
            (user_id,),
        ).fetchall()
    ]
    mem_row = conn.execute(
        "SELECT * FROM memberships WHERE user_id = ? ORDER BY id DESC LIMIT 1",
        (user_id,),
    ).fetchone()
    return {
        "user": bundle["user"],
        "streak": bundle["streak"],
        "checkins": checkins,
        "membership": compute_membership_view(mem_row) if mem_row else None,
        "bookings": bundle["bookings"],
        "workouts": bundle["workouts"],
        "orders": bundle["orders"],
        "favorites": bundle["favorites"],
    }


def query_filtered_products(conn: sqlite3.Connection, qs: dict) -> list[dict]:
    q = (qs.get("q", [""])[0] or "").strip().lower()
    cat = (qs.get("category", ["All"])[0] or "All").strip()
    vis = (qs.get("visible", ["all"])[0] or "all").strip().lower()
    stats = fetch_product_rating_stats(conn)
    rows = conn.execute("SELECT * FROM products ORDER BY popularity DESC, created_at DESC").fetchall()
    items = []
    for r in rows:
        p = row_to_product_dict(r, stats)
        if cat and cat != "All" and p["category"] != cat:
            continue
        if vis == "visible" and not p["is_visible"]:
            continue
        if vis == "hidden" and p["is_visible"]:
            continue
        if q and q not in f"{p['name']} {p['category']} {p['badge']} {p['description']}".lower():
            continue
        items.append(p)
    return items


def query_filtered_orders(conn: sqlite3.Connection, qs: dict) -> list[dict]:
    q = (qs.get("q", [""])[0] or "").strip().lower()
    status_f = (qs.get("status", ["All"])[0] or "All").strip()
    date_f = (qs.get("date", [""])[0] or "").strip()[:10]
    cust_f = (qs.get("customer", [""])[0] or "").strip().lower()
    user_f = (qs.get("user_id", [""])[0] or "").strip()
    rows = conn.execute("SELECT * FROM orders ORDER BY id DESC").fetchall()
    orders = []
    for r in rows:
        if user_f and str(r["user_id"] or "") != user_f:
            continue
        o = row_to_order_dict(r)
        if status_f and status_f != "All" and o["status"].lower() != status_f.lower():
            continue
        o_date = (ist_date_from_iso(o.get("created_at", "")) or today_streak_date()).isoformat()
        if date_f and o_date != date_f:
            continue
        if cust_f and cust_f not in f"{o['customer_name']} {o['customer_email']} {o['customer_phone']}".lower():
            continue
        if q:
            items_text = " ".join(str(i.get("name", "")) for i in o.get("items", []))
            hay = f"{o['order_code']} {o['invoice_number']} {o['customer_name']} {o['customer_email']} {items_text}".lower()
            if q not in hay:
                continue
        orders.append(o)
    return orders


def query_filtered_memberships(conn: sqlite3.Connection, qs: dict) -> list[dict]:
    q = (qs.get("q", [""])[0] or "").strip().lower()
    status_f = (qs.get("status", ["all"])[0] or "all").strip().lower()
    rows = conn.execute("SELECT * FROM memberships ORDER BY id DESC").fetchall()
    records = []
    for r in rows:
        m = compute_membership_view(r)
        if status_f != "all":
            if status_f == "active" and m["filter_bucket"] not in ("active", "expiring"):
                continue
            elif status_f == "expiring" and m["filter_bucket"] != "expiring":
                continue
            elif status_f == "expired" and m["filter_bucket"] != "expired":
                continue
            elif status_f == "paused" and m["filter_bucket"] != "paused":
                continue
            elif status_f == "cancelled" and m["filter_bucket"] != "cancelled":
                continue
        if q:
            hay = f"{m['customer_name']} {m['phone']} {m['email']} {m['plan_name']} {m['billing_cycle']}".lower()
            if q not in hay:
                continue
        records.append(m)
    return records


def query_filtered_demo_users(conn: sqlite3.Connection, qs: dict) -> list[dict]:
    q = (qs.get("q", [""])[0] or "").strip().lower()
    status_f = (qs.get("status", ["all"])[0] or "all").strip().lower()
    rows = conn.execute("SELECT * FROM demo_users ORDER BY id DESC").fetchall()
    demos = []
    for r in rows:
        dm = compute_demo_view(r)
        if status_f != "all" and dm["effective_status"] != status_f:
            continue
        if q:
            hay = f"{dm['name']} {dm['contact']} {dm['email']} {dm['phone']} {dm['notes']}".lower()
            if q not in hay:
                continue
        demos.append(dm)
    return demos


def query_filtered_members(conn: sqlite3.Connection, qs: dict) -> list[dict]:
    q = (qs.get("q", [""])[0] or "").strip().lower()
    status_f = (qs.get("status", ["all"])[0] or "all").strip().lower()
    rows = conn.execute("SELECT * FROM users ORDER BY id DESC").fetchall()
    members = []
    for r in rows:
        if status_f == "blocked" and not r["is_blocked"]:
            continue
        if status_f == "active" and r["is_blocked"]:
            continue
        m = build_member_admin_summary(conn, r)
        if q:
            hay = f"{m['full_name']} {m['email']} {m['phone']} {m['member_code']} {m['plan_name']}".lower()
            if q not in hay:
                continue
        members.append(m)
    return members


def query_filtered_favorites(conn: sqlite3.Connection, qs: dict) -> list[dict]:
    user_f = (qs.get("user_id", [""])[0] or "").strip()
    sql = """
        SELECT f.id AS fav_id, f.user_id, f.product_id, f.created_at AS saved_at,
               u.full_name AS member_name, u.email AS member_email, u.member_code,
               p.name AS product_name, p.category, p.price, p.stock
        FROM favorites f
        LEFT JOIN users u ON u.id = f.user_id
        LEFT JOIN products p ON p.id = f.product_id
    """
    params: tuple = ()
    if user_f:
        sql += " WHERE CAST(f.user_id AS TEXT) = ?"
        params = (user_f,)
    sql += " ORDER BY f.id DESC"
    return [dict(r) for r in conn.execute(sql, params).fetchall()]


def _parse_excel_date(val: str):
    s = str(val or "").strip()[:10]
    if len(s) == 10 and s[4] == "-" and s[7] == "-":
        try:
            return date.fromisoformat(s)
        except ValueError:
            pass
    return str(val or "")


def build_xlsx_bytes(sheets: list[tuple[str, list[str], list[list], set[int], set[int]]]) -> bytes:
    """Build a formatted .xlsx workbook with styled headers, formatted dates/currency, and auto-fit columns."""
    import openpyxl
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    wb = openpyxl.Workbook()
    wb.remove(wb.active)

    header_fill = PatternFill(start_color="212529", end_color="212529", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    body_font = Font(name="Calibri", size=10, color="111111")
    stripe_fill = PatternFill(start_color="F8F9FA", end_color="F8F9FA", fill_type="solid")
    thin_border = Border(bottom=Side(style="thin", color="DEE2E6"))

    for title, headers, rows, date_cols, money_cols in sheets:
        ws = wb.create_sheet(title=title[:31])
        ws.freeze_panes = "A2"
        ws.append(headers)
        ws.row_dimensions[1].height = 24

        for c_idx in range(1, len(headers) + 1):
            cell = ws.cell(row=1, column=c_idx)
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="left", vertical="center")

        for r_idx, row_vals in enumerate(rows, start=2):
            ws.append(row_vals)
            ws.row_dimensions[r_idx].height = 20
            for c_idx in range(1, len(headers) + 1):
                cell = ws.cell(row=r_idx, column=c_idx)
                cell.font = body_font
                cell.border = thin_border
                if r_idx % 2 == 1:
                    cell.fill = stripe_fill
                if (c_idx - 1) in date_cols and isinstance(cell.value, date):
                    cell.number_format = "yyyy-mm-dd"
                elif (c_idx - 1) in money_cols and isinstance(cell.value, (int, float)):
                    cell.number_format = "₹#,##0.00"
                cell.alignment = Alignment(vertical="center")

        # Auto-fit columns cleanly based on header and cell content length
        for c_idx, hdr in enumerate(headers, start=1):
            max_len = len(str(hdr))
            for r_idx in range(2, len(rows) + 2):
                val = ws.cell(row=r_idx, column=c_idx).value
                s_val = val.isoformat() if isinstance(val, date) else str(val or "")
                if len(s_val) > max_len:
                    max_len = len(s_val)
            ws.column_dimensions[get_column_letter(c_idx)].width = min(46, max(12, max_len + 4))

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def build_export_sheet(conn: sqlite3.Connection, dataset: str, qs: dict) -> tuple[str, list[str], list[list], set[int], set[int]]:
    if dataset == "orders":
        items = query_filtered_orders(conn, qs)
        headers = ["Order Code", "Invoice Number", "Date", "Customer Name", "Email", "Phone", "Address", "Items", "Payment", "Payment Status", "Order Status", "Subtotal", "Discount", "Tax", "Shipping", "Total"]
        rows = []
        for o in items:
            item_txt = ", ".join(f"{i.get('name')} x{i.get('qty')}" for i in (o.get("items") or []))
            o_date = (ist_date_from_iso(o.get("created_at", "")) or today_streak_date()).isoformat()
            rows.append([
                o["order_code"], o.get("invoice_number", ""), _parse_excel_date(o_date),
                o["customer_name"], o["customer_email"], o.get("customer_phone", ""),
                o["shipping_address"], item_txt, o.get("payment_summary", ""),
                o.get("payment_status", "Paid"), o.get("status", "Pending"),
                float(o.get("subtotal", 0)), float(o.get("discount", 0)),
                float(o.get("tax_amount", 0)), float(o.get("shipping", 0)), float(o.get("total", 0)),
            ])
        return ("Orders", headers, rows, {2}, {11, 12, 13, 14, 15})

    if dataset == "memberships":
        items = query_filtered_memberships(conn, qs)
        headers = ["Name", "Phone", "Email", "Plan", "Billing Cycle", "Start Date", "End Date", "Days Remaining", "Status", "Amount Paid"]
        rows = [
            [
                m["customer_name"], m.get("phone", ""), m["email"], m.get("plan_name", m["plan_id"]),
                m.get("billing_cycle", "monthly"), _parse_excel_date(m["start_date"]),
                _parse_excel_date(m["end_date"]), int(m.get("days_remaining", 0)),
                m.get("display_status", ""), float(m.get("amount_paid", 0)),
            ]
            for m in items
        ]
        return ("Memberships", headers, rows, {5, 6}, {9})

    if dataset == "demo-users":
        items = query_filtered_demo_users(conn, qs)
        headers = ["Name", "Contact", "Email", "Phone", "Start Date", "End Date", "Days Left", "Status", "Notes"]
        rows = [
            [
                d["name"], d.get("contact", ""), d.get("email", ""), d.get("phone", ""),
                _parse_excel_date(d["start_date"]), _parse_excel_date(d["end_date"]),
                int(d.get("days_left", 0)), d.get("display_status", ""), d.get("notes", ""),
            ]
            for d in items
        ]
        return ("Demo Users", headers, rows, {4, 5}, set())

    if dataset == "members":
        items = query_filtered_members(conn, qs)
        headers = ["Member ID", "Full Name", "Email", "Phone", "Plan", "Billing Cycle", "Joined Date", "Current Streak", "Longest Streak", "Total Check-Ins", "Last Check-In", "Account Status"]
        rows = [
            [
                m["member_code"], m["full_name"], m["email"], m.get("phone", ""),
                m.get("plan_name", ""), m.get("billing_cycle", ""), _parse_excel_date(m.get("member_since", "")),
                int(m.get("streak_current", 0)), int(m.get("streak_longest", 0)),
                int(m.get("total_checkins", 0)), _parse_excel_date(m.get("last_checkin", "")),
                "Blocked" if m.get("is_blocked") else "Active",
            ]
            for m in items
        ]
        return ("Members", headers, rows, {6, 10}, set())

    if dataset == "products":
        items = query_filtered_products(conn, qs)
        headers = ["Product ID", "Name", "Category", "Price", "Weight (g)", "Stock", "Popularity", "Badge", "Visible"]
        rows = [
            [
                p["id"], p["name"], p["category"], float(p.get("price", 0)),
                int(p.get("weight_grams", 0)), int(p.get("stock", 0)),
                int(p.get("popularity", 0)), p.get("badge", ""), "Yes" if p.get("is_visible") else "No",
            ]
            for p in items
        ]
        return ("Shop Products", headers, rows, set(), {3})

    if dataset == "revenue":
        by_month: dict[str, dict] = {}
        def _slot(ym: str) -> dict:
            if ym not in by_month:
                by_month[ym] = {"ord_cnt": 0, "ord_rev": 0.0, "mem_cnt": 0, "mem_rev": 0.0}
            return by_month[ym]

        for o in conn.execute("SELECT total, status, created_at FROM orders").fetchall():
            if str(o["status"] or "").lower() == "cancelled":
                continue
            d = ist_date_from_iso(o["created_at"] or "")
            if not d:
                continue
            s = _slot(d.isoformat()[:7])
            s["ord_cnt"] += 1
            s["ord_rev"] += float(o["total"] or 0)

        for m in conn.execute("SELECT amount_paid, status, start_date FROM memberships").fetchall():
            if str(m["status"] or "").lower() == "cancelled":
                continue
            ym = str(m["start_date"] or "")[:7]
            if len(ym) == 7:
                s = _slot(ym)
                s["mem_cnt"] += 1
                s["mem_rev"] += float(m["amount_paid"] or 0)

        headers = ["Month", "Shop Orders", "Shop Revenue", "Memberships Sold", "Membership Revenue", "Total Revenue"]
        rows = []
        for ym in sorted(by_month.keys(), reverse=True):
            s = by_month[ym]
            total_rev = round(s["ord_rev"] + s["mem_rev"], 2)
            rows.append([
                ym, int(s["ord_cnt"]), round(s["ord_rev"], 2),
                int(s["mem_cnt"]), round(s["mem_rev"], 2), total_rev,
            ])
        return ("Monthly Revenue", headers, rows, set(), {2, 4, 5})

    if dataset == "activity":
        q = (qs.get("q", [""])[0] or "").strip().lower()
        role_f = (qs.get("role", ["all"])[0] or "all").strip().lower()
        log_rows = conn.execute(
            "SELECT admin_email, admin_role, action, target_type, target_id, details, created_at FROM admin_activity_log ORDER BY id DESC LIMIT 1000"
        ).fetchall()
        headers = ["Date", "Time (UTC)", "Admin Email", "Role", "Action", "Target", "Details"]
        rows = []
        for r in log_rows:
            if role_f in ("owner", "staff") and (r["admin_role"] or "").lower() != role_f:
                continue
            hay = f"{r['admin_email']} {r['admin_role']} {r['action']} {r['target_type']} {r['target_id']} {r['details']}".lower()
            if q and q not in hay:
                continue
            ts = str(r["created_at"] or "")
            rows.append([
                _parse_excel_date(ts[:10]),
                ts[11:19] if len(ts) >= 19 else "",
                r["admin_email"] or "",
                (r["admin_role"] or "").capitalize(),
                r["action"] or "",
                f"{r['target_type']} {r['target_id']}".strip(),
                r["details"] or "",
            ])
        return ("Activity Log", headers, rows, {0}, set())

    # favorites
    items = query_filtered_favorites(conn, qs)
    headers = ["Member ID", "Member Name", "Member Email", "Product ID", "Product Name", "Category", "Price", "Stock", "Saved Date"]
    rows = [
        [
            f.get("member_code", ""), f.get("member_name", ""), f.get("member_email", ""),
            f.get("product_id", ""), f.get("product_name", "") or f.get("product_id", ""),
            f.get("category", "Shop"), float(f.get("price", 0)),
            int(f.get("stock", 0)), _parse_excel_date(f.get("saved_at", "")),
        ]
        for f in items
    ]
    return ("Favorites", headers, rows, {8}, {6})


def fetch_user_bundle(conn: sqlite3.Connection, user_id: int, just_checked_in: bool = False) -> dict:
    user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    bookings = conn.execute(
        """
        SELECT b.id AS booking_id, b.booked_at, c.*
        FROM bookings b
        JOIN gym_classes c ON c.id = b.class_id
        WHERE b.user_id = ?
        ORDER BY b.booked_at DESC
        """,
        (user_id,),
    ).fetchall()
    workouts = conn.execute(
        """
        SELECT id, title, category, duration_min, calories, workout_date, notes, created_at
        FROM workouts
        WHERE user_id = ?
        ORDER BY workout_date DESC, id DESC
        """,
        (user_id,),
    ).fetchall()
    order_rows = conn.execute(
        """
        SELECT id, order_code, invoice_number, customer_name, customer_email, customer_phone,
               shipping_address, payment_method, payment_summary, payment_status, promo_code,
               subtotal, discount, bundle_discount, coupon_code, coupon_discount,
               tax_rate, tax_amount, cgst_amount, sgst_amount, shipping, total,
               items_json, status, status_history_json, cancel_reason, cancelled_from_stage,
               cancelled_at, cancelled_by, created_at
        FROM orders
        WHERE user_id = ?
        ORDER BY id DESC
        """,
        (user_id,),
    ).fetchall()
    orders = [row_to_order_dict(r) for r in order_rows]
    user_dict = sanitize_user(user_row)
    mem_row = conn.execute(
        "SELECT status, end_date, amount_paid FROM memberships WHERE user_id = ? ORDER BY id DESC LIMIT 1",
        (user_id,),
    ).fetchone()
    user_dict["membership_status"] = (mem_row["status"] if mem_row else "active") or "active"
    user_dict["membership_end_date"] = mem_row["end_date"] if mem_row else ""
    return {
        "user": user_dict,
        "bookings": [dict(r) for r in bookings],
        "workouts": [dict(r) for r in workouts],
        "orders": orders,
        "favorites": fetch_user_favorites(conn, user_id),
        "support_tickets": fetch_user_support_tickets(conn, user_id),
        "streak": compute_streak(conn, user_id, just_checked_in=just_checked_in),
        "business": get_business_info(conn),
    }


def fetch_admin_checkin_candidates(conn: sqlite3.Connection, q: str) -> list[dict]:
    """Search members for front-desk check-in by name, email, phone, user ID, or member code."""
    today_iso = today_streak_date().isoformat()
    q_clean = (q or "").strip().lower()
    rows = conn.execute(
        """
        SELECT id, full_name, email, phone, plan_id, member_since, is_blocked, avatar_color, avatar_url
        FROM users
        ORDER BY id DESC
        """
    ).fetchall()
    results = []
    for r in rows:
        uid = int(r["id"])
        member_code = f"AL-2026-{uid:04d}"
        short_code = f"IF-{uid:04d}"
        if q_clean:
            hay = f"{uid} {member_code} {short_code} {r['full_name']} {r['email']} {r['phone'] or ''}".lower()
            if q_clean not in hay:
                continue
        mem_row = conn.execute(
            "SELECT plan_id, end_date, status FROM memberships WHERE user_id = ? OR LOWER(email) = ? ORDER BY id DESC LIMIT 1",
            (uid, (r["email"] or "").lower()),
        ).fetchone()
        days_left = None
        mem_status = "none"
        if mem_row:
            mem_status = (mem_row["status"] or "active").lower()
            try:
                days_left = (date.fromisoformat(mem_row["end_date"]) - today_streak_date()).days
                if mem_status == "active" and days_left < 0:
                    mem_status = "expired"
                elif mem_status == "active" and days_left <= 7:
                    mem_status = "expiring"
            except ValueError:
                days_left = None
        streak_info = compute_streak(conn, uid)
        results.append(
            {
                "id": uid,
                "member_code": member_code,
                "full_name": r["full_name"],
                "email": r["email"],
                "phone": r["phone"] or "",
                "plan_id": (mem_row["plan_id"] if mem_row else r["plan_id"]) or "essential",
                "is_blocked": bool(r["is_blocked"]),
                "membership_status": mem_status,
                "days_remaining": days_left,
                "current_streak": streak_info["current"],
                "checked_in_today": streak_info["checked_in_today"],
            }
        )
        if len(results) >= 15:
            break
    return results


def fetch_today_checkins(conn: sqlite3.Connection) -> dict:
    """Return today's IST check-in log for the front-desk monitor."""
    today_iso = today_streak_date().isoformat()
    rows = conn.execute(
        """
        SELECT c.id, c.user_id, c.checkin_date, c.created_at,
               u.full_name, u.email, u.plan_id, u.is_blocked
        FROM checkins c
        JOIN users u ON u.id = c.user_id
        WHERE c.checkin_date = ?
        ORDER BY c.id DESC
        LIMIT 80
        """,
        (today_iso,),
    ).fetchall()
    items = []
    for r in rows:
        uid = int(r["user_id"])
        streak_info = compute_streak(conn, uid)
        items.append(
            {
                "id": r["id"],
                "user_id": uid,
                "member_code": f"AL-2026-{uid:04d}",
                "full_name": r["full_name"],
                "email": r["email"],
                "plan_id": r["plan_id"],
                "is_blocked": bool(r["is_blocked"]),
                "current_streak": streak_info["current"],
                "checkin_date": r["checkin_date"],
                "created_at": r["created_at"],
            }
        )
    return {"today_date": today_iso, "count": len(items), "checkins": items}


def fetch_admin_classes(conn: sqlite3.Connection) -> list[dict]:
    """Return all gym classes with live booking counts and attendee roster."""
    cls_rows = conn.execute(
        "SELECT id, title, category, day_of_week, time_slot, duration, coach, capacity, location FROM gym_classes ORDER BY id ASC"
    ).fetchall()
    book_rows = conn.execute(
        """
        SELECT b.id AS booking_id, b.class_id, b.user_id, b.booked_at,
               u.full_name, u.email
        FROM bookings b
        JOIN users u ON u.id = b.user_id
        ORDER BY b.id DESC
        """
    ).fetchall()
    by_class: dict[str, list[dict]] = {}
    for b in book_rows:
        by_class.setdefault(b["class_id"], []).append(
            {
                "booking_id": int(b["booking_id"]),
                "user_id": int(b["user_id"]),
                "member_code": f"AL-2026-{int(b['user_id']):04d}",
                "full_name": b["full_name"],
                "email": b["email"],
                "booked_at": b["booked_at"],
            }
        )
    out = []
    for c in cls_rows:
        d = dict(c)
        roster = by_class.get(c["id"], [])
        d["booked_count"] = len(roster)
        d["spots_left"] = max(0, int(c["capacity"]) - len(roster))
        d["attendees"] = roster
        out.append(d)
    return out


def fetch_admin_coupons(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        "SELECT code, title, discount_type, value, min_order, category_filter, is_active, created_at FROM coupons ORDER BY created_at DESC, code ASC"
    ).fetchall()
    out = []
    for r in rows:
        item = dict(r)
        item["value"] = float(item["value"] or 0)
        item["min_order"] = float(item["min_order"] or 0)
        item["is_active"] = bool(item["is_active"])
        out.append(item)
    return out


def fetch_admin_inquiries(conn: sqlite3.Connection, qs: dict | None = None) -> list[dict]:
    qs = qs or {}
    q = (qs.get("q", [""])[0] or "").strip().lower()
    st_f = (qs.get("status", ["all"])[0] or "all").strip().lower()
    rows = conn.execute(
        """
        SELECT i.id, i.name, i.email, i.phone, i.interest, i.message,
               COALESCE(NULLIF(i.status, ''), 'new') AS status,
               COALESCE(i.admin_note, '') AS admin_note,
               i.created_at,
               (SELECT COUNT(*) FROM demo_users d WHERE d.inquiry_id = i.id) AS demo_cnt
        FROM inquiries i
        ORDER BY i.id DESC
        """
    ).fetchall()
    out = []
    for r in rows:
        item = dict(r)
        item["status"] = (item["status"] or "new").lower()
        item["has_demo"] = int(item.pop("demo_cnt", 0) or 0) > 0
        if st_f != "all" and item["status"] != st_f:
            continue
        if q:
            hay = f"{item['name']} {item['email']} {item['phone']} {item['interest']} {item['message']} {item['admin_note']}".lower()
            if q not in hay:
                continue
        out.append(item)
    return out


def fetch_admin_reviews(conn: sqlite3.Connection, qs: dict | None = None) -> list[dict]:
    qs = qs or {}
    q = (qs.get("q", [""])[0] or "").strip().lower()
    vis_f = (qs.get("filter", ["all"])[0] or "all").strip().lower()
    rows = conn.execute(
        """
        SELECT r.id, r.product_id, r.user_id, r.rating, r.title, r.comment, r.verified_buyer,
               COALESCE(r.is_hidden, 0) AS is_hidden,
               COALESCE(r.admin_reply, '') AS admin_reply,
               r.created_at,
               COALESCE(p.name, r.product_id) AS product_name,
               COALESCE(u.full_name, 'Member') AS author_name,
               COALESCE(u.email, '') AS author_email
        FROM reviews r
        LEFT JOIN products p ON p.id = r.product_id
        LEFT JOIN users u ON u.id = r.user_id
        ORDER BY r.id DESC
        """
    ).fetchall()
    out = []
    for r in rows:
        item = dict(r)
        item["rating"] = int(item["rating"])
        item["verified_buyer"] = bool(item["verified_buyer"])
        item["is_hidden"] = bool(item["is_hidden"])
        if vis_f == "visible" and item["is_hidden"]:
            continue
        if vis_f == "hidden" and not item["is_hidden"]:
            continue
        if vis_f == "verified" and not item["verified_buyer"]:
            continue
        if q:
            hay = f"{item['product_name']} {item['author_name']} {item['author_email']} {item['title']} {item['comment']}".lower()
            if q not in hay:
                continue
        out.append(item)
    return out


def make_class_slug(title: str) -> str:
    clean = "".join(ch.lower() if ch.isalnum() else "-" for ch in (title or "class"))
    parts = [p for p in clean.split("-") if p]
    base = "-".join(parts)[:32] or "class"
    return f"cls-{base}-{secrets.token_hex(2)}"


class GymHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "AkaiLiftHTTP/1.1"
    timeout = 15

    def log_message(self, format: str, *args) -> None:
        sys.stderr.write(f"[{self.log_date_time_string()}] {format % args}\n")

    def send_security_headers(self, is_html: bool = False) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin-allow-popups")
        if (self.headers.get("X-Forwarded-Proto") or "").strip().lower() == "https":
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        if is_html:
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; "
                "script-src 'self' 'unsafe-inline' https://accounts.google.com; "
                "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; "
                "font-src 'self' https://fonts.gstatic.com data:; "
                "img-src 'self' data: blob: https:; "
                "connect-src 'self' https://accounts.google.com https://oauth2.googleapis.com; "
                "frame-src https://accounts.google.com; "
                "manifest-src 'self'; "
                "object-src 'none'; "
                "base-uri 'self'; "
                "form-action 'self'; "
                "frame-ancestors 'none'",
            )

    def client_ip(self) -> str:
        peer = (self.client_address[0] if getattr(self, "client_address", None) else "") or "unknown"
        if os.environ.get("RENDER"):
            forwarded = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
            if forwarded:
                return forwarded[:64]
        if peer in ("127.0.0.1", "::1"):
            forwarded = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
            if forwarded:
                return forwarded[:64]
        return peer

    def send_pdf(self, pdf_bytes: bytes, filename: str) -> None:
        safe_name = "".join(ch for ch in filename if ch.isalnum() or ch in ("-", "_", ".")) or "invoice.pdf"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Content-Disposition", f'attachment; filename="{safe_name}"')
        self.send_security_headers(is_html=False)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(pdf_bytes)))
        self.end_headers()
        self.wfile.write(pdf_bytes)

    def send_xlsx(self, xlsx_bytes: bytes, filename: str) -> None:
        safe_name = "".join(ch for ch in filename if ch.isalnum() or ch in ("-", "_", ".")) or "export.xlsx"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.send_header("Content-Disposition", f'attachment; filename="{safe_name}"')
        self.send_security_headers(is_html=False)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(xlsx_bytes)))
        self.end_headers()
        self.wfile.write(xlsx_bytes)

    def send_json(
        self,
        status: int,
        payload: dict,
        retry_after: int | None = None,
        set_cookie: str | None = None,
    ) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_security_headers(is_html=False)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if retry_after is not None:
            self.send_header("Retry-After", str(retry_after))
        if set_cookie is not None:
            self.send_header("Set-Cookie", set_cookie)
        self.end_headers()
        self.wfile.write(body)

    def get_cookie_value(self, name: str) -> str:
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return ""
        # Parse cookies segment-by-segment so third-party JSON cookies (e.g. Google GIS g_state) never break parsing
        for segment in raw_cookie.split(";"):
            key, sep, val = segment.strip().partition("=")
            if sep and key.strip() == name:
                return val.strip().strip('"')
        return ""

    def build_admin_cookie(self, token: str, max_age: int = ADMIN_SESSION_TTL_HOURS * 3600) -> str:
        parts = [
            f"{ADMIN_COOKIE_NAME}={token}",
            "Path=/",
            "HttpOnly",
            "SameSite=Lax",
            f"Max-Age={max_age}",
        ]
        if self.headers.get("X-Forwarded-Proto", "").lower() == "https":
            parts.append("Secure")
        return "; ".join(parts)

    def require_admin(
        self,
        conn: sqlite3.Connection,
        owner_only: bool = False,
        check_csrf: bool = False,
    ) -> dict | None:
        token = self.get_cookie_value(ADMIN_COOKIE_NAME).strip()
        if not token:
            self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Admin login required."})
            return None

        row = conn.execute(
            """
            SELECT s.token, s.csrf_token, s.expires_at,
                   a.id AS admin_id, a.email, a.full_name, a.role, a.is_active
            FROM admin_sessions s
            JOIN admins a ON a.id = s.admin_id
            WHERE s.token = ?
            """,
            (token,),
        ).fetchone()
        if not row or not row["is_active"] or row["expires_at"] < utc_now_iso():
            if row:
                conn.execute("DELETE FROM admin_sessions WHERE token = ?", (token,))
            self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Admin session expired. Please log in again."})
            return None

        if check_csrf:
            sent_csrf = (self.headers.get("X-CSRF-Token") or "").strip()
            if not sent_csrf or not hmac.compare_digest(sent_csrf, row["csrf_token"]):
                self.send_json(HTTPStatus.FORBIDDEN, {"error": "Invalid or missing security token (CSRF)."})
                return None

        if owner_only and row["role"] != "owner":
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "Only the Owner admin can do this action."})
            return None

        return {
            "id": row["admin_id"],
            "email": row["email"],
            "full_name": row["full_name"],
            "role": row["role"],
            "token": row["token"],
            "csrf_token": row["csrf_token"],
        }

    def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
        status_int = int(code)
        raw_path = getattr(self, "path", "/") or "/"
        path = urlparse(raw_path).path

        if path.startswith("/api/"):
            safe_msgs = {
                400: "Bad request.",
                401: "Authentication required.",
                403: "Access denied.",
                404: "Endpoint not found.",
                405: "Method not allowed.",
                429: "Too many requests.",
                500: "Internal server error.",
                503: "Service temporarily unavailable for maintenance.",
            }
            err_msg = safe_msgs.get(status_int, "Request error.")
            self.send_json(status_int, {"error": err_msg}, retry_after=300 if status_int == 503 else None)
            return

        body = render_error_page_bytes(status_int)
        self.send_response(status_int)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_security_headers(is_html=True)
        self.send_header("Cache-Control", "no-store")
        if status_int == 503:
            self.send_header("Retry-After", "300")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if getattr(self, "command", "GET") != "HEAD":
            self.wfile.write(body)

    def read_json(self) -> dict | object | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if length < 0:
            return None
        if length == 0:
            return {}
        if length > MAX_JSON_BODY_BYTES:
            return _PAYLOAD_TOO_LARGE
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
            return parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            return None

    def get_auth_user_id(self, conn: sqlite3.Connection) -> int | None:
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return None
        token = auth[7:].strip()
        if not token:
            return None
        row = conn.execute(
            """
            SELECT s.user_id, s.expires_at, u.is_blocked
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ?
            """,
            (token,),
        ).fetchone()
        if not row:
            return None
        if row["is_blocked"] or (row["expires_at"] and row["expires_at"] < utc_now_iso()):
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            return None
        return row["user_id"]

    def _run_guarded(self, handler_fn) -> None:
        try:
            cfg = load_config()
            if cfg.get("maintenance_mode"):
                path = urlparse(self.path).path
                allowed_during_maint = (
                    path.startswith("/api/admin/")
                    or (
                        self.command == "GET"
                        and (
                            path == "/api/health"
                            or path in ("/admin", "/admin/", "/admin.html", "/admin-manifest.webmanifest")
                            or path == "/js/admin.js"
                            or path == "/js/api.js"
                            or path == "/js/error.js"
                            or path.startswith("/css/")
                            or path.startswith("/assets/")
                        )
                    )
                )
                if not allowed_during_maint:
                    self.send_error(HTTPStatus.SERVICE_UNAVAILABLE)
                    return
            handler_fn()
        except Exception:
            traceback.print_exc(file=sys.stderr)
            try:
                self.send_error(HTTPStatus.INTERNAL_SERVER_ERROR)
            except Exception:
                pass

    def do_GET(self) -> None:
        self._run_guarded(self._handle_get)

    def _handle_get(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self.send_json(HTTPStatus.OK, {"ok": True, "service": "ironforge-gym"})
            return

        if path == "/api/products":
            with get_db() as conn:
                stats = fetch_product_rating_stats(conn)
                rows = conn.execute(
                    "SELECT * FROM products WHERE is_visible = 1 ORDER BY popularity DESC, created_at ASC"
                ).fetchall()
                self.send_json(HTTPStatus.OK, {"products": [row_to_product_dict(r, stats) for r in rows]})
            return

        if path.startswith("/api/products/") and path.endswith("/reviews"):
            pid = path[len("/api/products/") : -len("/reviews")].strip("/")
            qs = urllib.parse.parse_qs(parsed.query)
            verified_only = (qs.get("verified_only", ["0"])[0] or "0").strip().lower() in ("1", "true", "yes")
            with get_db() as conn:
                p_row = conn.execute("SELECT id FROM products WHERE id = ?", (pid,)).fetchone()
                if not p_row:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Product not found."})
                    return
                self.send_json(HTTPStatus.OK, fetch_product_reviews(conn, pid, verified_only=verified_only))
            return

        if path == "/api/orders":
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Authentication required."})
                    return
                rows = conn.execute("SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC", (uid,)).fetchall()
                self.send_json(
                    HTTPStatus.OK,
                    {"orders": [row_to_order_dict(r) for r in rows], "business": get_business_info(conn)},
                )
            return

        if path == "/api/support":
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Authentication required."})
                    return
                self.send_json(HTTPStatus.OK, {"tickets": fetch_user_support_tickets(conn, uid)})
            return

        if path == "/api/config":
            cfg = load_config()
            with get_db() as conn:
                biz = get_business_info(conn)
            self.send_json(
                HTTPStatus.OK,
                {
                    "google_enabled": bool(cfg.get("google_client_id")),
                    "google_client_id": cfg.get("google_client_id", ""),
                    "gmail_alerts_enabled": bool(cfg.get("admin_gmail") and cfg.get("gmail_app_password")),
                    "tax_percent": biz.get("tax_percent", 0.0),
                },
            )
            return

        if path == "/api/site-content":
            with get_db() as conn:
                content = get_site_content(conn)
                sync_runtime_plans_from_content(content)
                self.send_json(HTTPStatus.OK, {"content": content, "live_version": LIVE_DATA_VERSION})
            return

        if path == "/api/live-version":
            self.send_json(HTTPStatus.OK, {"version": LIVE_DATA_VERSION})
            return

        if path == "/api/classes":
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                rows = conn.execute(
                    """
                    SELECT c.*,
                           (SELECT COUNT(*) FROM bookings b WHERE b.class_id = c.id) AS booked_count
                    FROM gym_classes c
                    """
                ).fetchall()
                user_booked = set()
                if uid:
                    user_booked = {
                        r["class_id"]
                        for r in conn.execute("SELECT class_id FROM bookings WHERE user_id = ?", (uid,)).fetchall()
                    }
                classes = []
                for r in rows:
                    item = dict(r)
                    item["spots_left"] = max(0, item["capacity"] - item["booked_count"])
                    item["is_booked"] = item["id"] in user_booked
                    classes.append(item)
                self.send_json(HTTPStatus.OK, {"classes": classes, "plans": PLANS})
            return

        if path == "/api/profile":
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Authentication required."})
                    return
                self.send_json(HTTPStatus.OK, fetch_user_bundle(conn, uid))
            return

        if path == "/api/admin/me":
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "admin": {
                            "id": admin["id"],
                            "email": admin["email"],
                            "full_name": admin["full_name"],
                            "role": admin["role"],
                        },
                        "csrf_token": admin["csrf_token"],
                    },
                )
            return

        if path == "/api/admin/dashboard":
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, build_dashboard_payload(conn))
            return

        if path == "/api/admin/products":
            qs = urllib.parse.parse_qs(parsed.query)
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"products": query_filtered_products(conn, qs)})
            return

        if path == "/api/admin/orders":
            qs = urllib.parse.parse_qs(parsed.query)
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"orders": query_filtered_orders(conn, qs)})
            return

        if path.startswith("/api/admin/orders/") and path.endswith("/bill.pdf"):
            order_code = path[len("/api/admin/orders/") : -len("/bill.pdf")].strip("/")
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                row = conn.execute("SELECT * FROM orders WHERE order_code = ?", (order_code,)).fetchone()
                if not row:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Order not found."})
                    return
                order_dict = row_to_order_dict(row)
                pdf_bytes = generate_invoice_pdf_bytes(conn, order_dict)
                self.send_pdf(pdf_bytes, f"ironforge_bill_{order_dict['invoice_number']}.pdf")
            return

        if path.startswith("/api/admin/orders/") and path.endswith("/bill"):
            order_code = path[len("/api/admin/orders/") : -len("/bill")].strip("/")
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                row = conn.execute("SELECT * FROM orders WHERE order_code = ?", (order_code,)).fetchone()
                if not row:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Order not found."})
                    return
                self.send_json(HTTPStatus.OK, {"bill": row_to_order_dict(row), "business": get_business_info(conn)})
            return

        if path == "/api/admin/memberships":
            qs = urllib.parse.parse_qs(parsed.query)
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"memberships": query_filtered_memberships(conn, qs), "plans": PLANS})
            return

        if path == "/api/admin/demo-users":
            qs = urllib.parse.parse_qs(parsed.query)
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"demo_users": query_filtered_demo_users(conn, qs), "plans": PLANS})
            return

        if path == "/api/admin/members":
            qs = urllib.parse.parse_qs(parsed.query)
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"members": query_filtered_members(conn, qs), "plans": PLANS})
            return

        if path.startswith("/api/admin/members/"):
            rest = path[len("/api/admin/members/") :].strip("/")
            parts = [p for p in rest.split("/") if p]
            if not parts:
                self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found."})
                return
            member_id = parts[0]
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                try:
                    uid = int(member_id)
                except ValueError:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid member ID."})
                    return
                detail = fetch_member_admin_detail(conn, uid)
                if not detail:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Member not found."})
                    return
                prod_rows = conn.execute("SELECT * FROM products ORDER BY popularity DESC, name ASC").fetchall()
                all_products = [row_to_product_dict(p) for p in prod_rows]
                if len(parts) == 2 and parts[1] == "export.json":
                    export_payload = {
                        "exported_at": utc_now_iso(),
                        "exported_by": admin["email"],
                        "user": detail["user"],
                        "membership": detail.get("membership"),
                        "streak": detail.get("streak"),
                        "checkins": detail.get("checkins", []),
                        "workouts": detail.get("workouts", []),
                        "bookings": detail.get("bookings", []),
                        "orders": detail.get("orders", []),
                        "favorites": detail.get("favorites", []),
                    }
                    log_admin_action(conn, admin, "Export Member JSON", "user", str(uid), f"Exported JSON for {detail['user']['email']}")
                    conn.commit()
                    body = json.dumps(export_payload, indent=2).encode("utf-8")
                    mcode = "".join(ch for ch in (detail["user"].get("member_code") or f"member_{uid}") if ch.isalnum() or ch in ("-", "_"))
                    fname = f"{mcode}_data.json"
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                elif len(parts) == 2 and parts[1] == "orders-favorites":
                    self.send_json(
                        HTTPStatus.OK,
                        {
                            "user": detail["user"],
                            "orders": detail["orders"],
                            "favorites": detail["favorites"],
                            "products": all_products,
                        },
                    )
                else:
                    self.send_json(HTTPStatus.OK, {**detail, "plans": PLANS, "products": all_products})
            return

        if path == "/api/admin/website":
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"content": get_site_content(conn), "defaults": DEFAULT_SITE_CONTENT})
            return

        if path == "/api/admin/activity":
            qs = urllib.parse.parse_qs(parsed.query)
            q = (qs.get("q", [""])[0] or "").strip().lower()
            role_f = (qs.get("role", ["all"])[0] or "all").strip().lower()
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                rows = conn.execute(
                    "SELECT id, admin_email, admin_role, action, target_type, target_id, details, created_at FROM admin_activity_log ORDER BY id DESC LIMIT 250"
                ).fetchall()
                logs = []
                for r in rows:
                    if role_f in ("owner", "staff") and (r["admin_role"] or "").lower() != role_f:
                        continue
                    item = dict(r)
                    if q:
                        hay = f"{item['admin_email']} {item['admin_role']} {item['action']} {item['target_type']} {item['target_id']} {item['details']}".lower()
                        if q not in hay:
                            continue
                    logs.append(item)
                self.send_json(HTTPStatus.OK, {"activity": logs})
            return

        if path == "/api/admin/network-info":
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                lan_ip = get_lan_ip()
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "lan_ip": lan_ip,
                        "port": PORT,
                        "local_url": f"http://127.0.0.1:{PORT}/admin",
                        "phone_url": f"http://{lan_ip}:{PORT}/admin",
                        "bound_all": HOST in ("0.0.0.0", "::"),
                    },
                )
            return

        if path == "/api/admin/settings":
            with get_db() as conn:
                admin = self.require_admin(conn, owner_only=True)
                if not admin:
                    return
                admins = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT id, email, full_name, role, is_active, created_at FROM admins ORDER BY id ASC"
                    ).fetchall()
                ]
                for a in admins:
                    a["is_active"] = bool(a["is_active"])
                cfg = load_config()
                stats = {
                    "products": int(conn.execute("SELECT COUNT(*) FROM products").fetchone()[0]),
                    "orders": int(conn.execute("SELECT COUNT(*) FROM orders").fetchone()[0]),
                    "members": int(conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]),
                    "reviews": int(conn.execute("SELECT COUNT(*) FROM reviews").fetchone()[0]),
                    "coupons": int(conn.execute("SELECT COUNT(*) FROM coupons").fetchone()[0]),
                    "inquiries": int(conn.execute("SELECT COUNT(*) FROM inquiries").fetchone()[0]),
                    "classes": int(conn.execute("SELECT COUNT(*) FROM gym_classes").fetchone()[0]),
                }
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "business": get_business_info(conn),
                        "admins": admins,
                        "maintenance_mode": bool(cfg.get("maintenance_mode")),
                        "system_stats": stats,
                    },
                )
            return

        if path == "/api/admin/checkin/search":
            qs = urllib.parse.parse_qs(parsed.query)
            q = (qs.get("q", [""])[0] or "").strip()
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"members": fetch_admin_checkin_candidates(conn, q)})
            return

        if path == "/api/admin/checkin/today":
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, fetch_today_checkins(conn))
            return

        if path == "/api/admin/classes":
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"classes": fetch_admin_classes(conn)})
            return

        if path == "/api/admin/coupons":
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"coupons": fetch_admin_coupons(conn)})
            return

        if path == "/api/admin/inquiries":
            qs = urllib.parse.parse_qs(parsed.query)
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"inquiries": fetch_admin_inquiries(conn, qs)})
            return

        if path == "/api/admin/reviews":
            qs = urllib.parse.parse_qs(parsed.query)
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, {"reviews": fetch_admin_reviews(conn, qs)})
            return

        if path == "/api/admin/support":
            qs = urllib.parse.parse_qs(parsed.query)
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                self.send_json(HTTPStatus.OK, fetch_admin_support_tickets(conn, qs))
            return

        if path == "/api/admin/backup":
            with get_db() as conn:
                admin = self.require_admin(conn, owner_only=True)
                if not admin:
                    return
                fd, tmp_name = tempfile.mkstemp(suffix=".db")
                os.close(fd)
                try:
                    dst = sqlite3.connect(tmp_name)
                    try:
                        conn.backup(dst)
                    finally:
                        dst.close()
                    db_bytes = Path(tmp_name).read_bytes()
                finally:
                    try:
                        os.unlink(tmp_name)
                    except OSError:
                        pass
                log_admin_action(conn, admin, "Download Database Backup", "database", "gym_data.db", f"Size {len(db_bytes)} bytes")
                conn.commit()
                fname = f"ironforge_backup_{today_streak_date().isoformat()}.db"
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(db_bytes)))
                self.end_headers()
                self.wfile.write(db_bytes)
            return

        if path.startswith("/api/admin/export/") and path.endswith(".xlsx"):
            dataset = path[len("/api/admin/export/") : -len(".xlsx")].strip("/").lower()
            valid = {"orders", "memberships", "demo-users", "members", "products", "favorites", "revenue", "activity", "all"}
            if dataset not in valid:
                self.send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown export dataset."})
                return
            qs = urllib.parse.parse_qs(parsed.query)
            today_str = today_streak_date().isoformat()
            with get_db() as conn:
                admin = self.require_admin(conn)
                if not admin:
                    return
                if dataset == "all":
                    sheets = [
                        build_export_sheet(conn, key, {})
                        for key in ("orders", "memberships", "demo-users", "members", "products", "favorites")
                    ]
                    xlsx_bytes = build_xlsx_bytes(sheets)
                    fname = f"ironforge_all_data_{today_str}.xlsx"
                else:
                    sheet = build_export_sheet(conn, dataset, qs)
                    xlsx_bytes = build_xlsx_bytes([sheet])
                    slug = dataset.replace("-", "_")
                    fname = f"ironforge_{slug}_{today_str}.xlsx"
                log_admin_action(conn, admin, "Export Excel", "export", dataset, f"Downloaded {fname}")
                conn.commit()
                self.send_xlsx(xlsx_bytes, fname)
            return

        if path.startswith("/api/orders/") and (path.endswith("/bill.pdf") or path.endswith("/bill")):
            is_pdf = path.endswith("/bill.pdf")
            suffix = "/bill.pdf" if is_pdf else "/bill"
            order_code = path[len("/api/orders/") : -len(suffix)].strip("/")
            qs = urllib.parse.parse_qs(parsed.query)
            q_token = (qs.get("token", [""])[0] or "").strip()
            sig = (qs.get("receipt_sig", [""])[0] or "").strip()

            with get_db() as conn:
                row = conn.execute("SELECT * FROM orders WHERE order_code = ?", (order_code,)).fetchone()
                if not row:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Order not found."})
                    return
                order_dict = row_to_order_dict(row)
                uid = self.get_auth_user_id(conn)
                if not uid and q_token:
                    s_row = conn.execute("SELECT user_id FROM sessions WHERE token = ?", (q_token,)).fetchone()
                    uid = s_row["user_id"] if s_row else None

                authorized = bool(uid and row["user_id"] == uid) or verify_receipt_sig(
                    conn, order_dict["order_code"], order_dict["invoice_number"], sig
                )
                if not authorized:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Not allowed to view this bill."})
                    return

                if is_pdf:
                    pdf_bytes = generate_invoice_pdf_bytes(conn, order_dict)
                    self.send_pdf(pdf_bytes, f"ironforge_bill_{order_dict['invoice_number']}.pdf")
                else:
                    self.send_json(HTTPStatus.OK, {"bill": order_dict, "business": get_business_info(conn)})
            return

        if path.startswith("/api/"):
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found."})
            return

        self.serve_static(path)

    def do_POST(self) -> None:
        self._run_guarded(self._handle_post)

    def _handle_post(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if not path.startswith("/api/"):
            self.send_error(HTTPStatus.METHOD_NOT_ALLOWED)
            return
        data = self.read_json()
        if data is _PAYLOAD_TOO_LARGE:
            self.close_connection = True
            self.send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Request body is too large (max 1 MB)."})
            return
        if data is None:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body."})
            return

        if path == "/api/admin/login":
            ip = self.client_ip()
            rl_key = f"admin_login:{ip}"
            limited, retry_after = RATE_LIMITER.is_limited(rl_key, max_hits=6, window_sec=300)
            if limited:
                self.send_json(
                    HTTPStatus.TOO_MANY_REQUESTS,
                    {"error": f"Too many login attempts. Please wait {retry_after} seconds and try again."},
                    retry_after=retry_after,
                )
                return
            email = str(data.get("email", "")).strip().lower()
            password = str(data.get("password", ""))
            if not email or not password or len(password) > MAX_PASSWORD_LEN:
                RATE_LIMITER.record_hit(rl_key, window_sec=300)
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid admin email or password."})
                return
            with get_db() as conn:
                row = conn.execute("SELECT * FROM admins WHERE email = ? AND is_active = 1", (email,)).fetchone()
                if not row or not verify_password(password, row["password_hash"]):
                    RATE_LIMITER.record_hit(rl_key, window_sec=300)
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid admin email or password."})
                    return
                RATE_LIMITER.clear(rl_key)
                token = secrets.token_hex(32)
                csrf_token = secrets.token_hex(24)
                now_dt = datetime.now(timezone.utc)
                now = now_dt.isoformat()
                expires_at = (now_dt + timedelta(hours=ADMIN_SESSION_TTL_HOURS)).isoformat()
                conn.execute(
                    "INSERT INTO admin_sessions (token, admin_id, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
                    (token, row["id"], csrf_token, expires_at, now),
                )
                admin_obj = {
                    "id": row["id"],
                    "email": row["email"],
                    "full_name": row["full_name"],
                    "role": row["role"],
                }
                log_admin_action(conn, admin_obj, "Admin Login", "admin", str(row["id"]), f"Signed in as {row['role']}")
                conn.commit()
                self.send_json(
                    HTTPStatus.OK,
                    {"admin": admin_obj, "csrf_token": csrf_token},
                    set_cookie=self.build_admin_cookie(token),
                )
            return

        if path == "/api/admin/logout":
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                conn.execute("DELETE FROM admin_sessions WHERE token = ?", (admin["token"],))
                log_admin_action(conn, admin, "Admin Logout", "admin", str(admin["id"]), "Signed out cleanly")
                conn.commit()
                self.send_json(
                    HTTPStatus.OK,
                    {"ok": True},
                    set_cookie=self.build_admin_cookie("", max_age=0),
                )
            return

        if path == "/api/admin/products":
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                name = str(data.get("name", "")).strip()
                category = str(data.get("category", "Protein & Supplements")).strip() or "Protein & Supplements"
                try:
                    price = round(max(0.0, float(data.get("price", 0))), 2)
                    weight_grams = max(0, int(data.get("weight_grams", 0) or 0))
                    stock = max(0, int(data.get("stock", 0) or 0))
                    popularity = max(0, min(100, int(data.get("popularity", 50) or 50)))
                except (TypeError, ValueError):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Price, weight, stock, and popularity must be numbers."})
                    return
                if len(name) < 2:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter a product name."})
                    return
                badge = str(data.get("badge", "")).strip()[:40]
                description = str(data.get("description", "")).strip()[:400]
                image = str(data.get("image", "")).strip()[:200]
                icon = str(data.get("icon", "🏋️")).strip()[:12] or "🏋️"
                is_visible = 1 if parse_bool(data.get("is_visible", True), True) else 0
                raw_vars = data.get("variants", ["Standard"])
                if isinstance(raw_vars, str):
                    variants = [v.strip() for v in raw_vars.split(",") if v.strip()]
                elif isinstance(raw_vars, list):
                    variants = [str(v).strip() for v in raw_vars if str(v).strip()]
                else:
                    variants = ["Standard"]
                if not variants:
                    variants = ["Standard"]

                pid = f"prod-{secrets.token_hex(4)}"
                now = utc_now_iso()
                conn.execute(
                    """
                    INSERT INTO products (
                        id, name, category, price, weight_grams, stock, popularity,
                        badge, description, variants_json, icon, image, is_visible, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        pid, name, category, price, weight_grams, stock, popularity,
                        badge, description, json.dumps(variants), icon, image, is_visible, now, now,
                    ),
                )
                log_admin_action(conn, admin, "Add Product", "product", pid, f"Added {name} (${price:.2f})")
                conn.commit()
                bump_live_version()
                created = conn.execute("SELECT * FROM products WHERE id = ?", (pid,)).fetchone()
                self.send_json(HTTPStatus.CREATED, {"product": row_to_product_dict(created), "live_version": LIVE_DATA_VERSION})
            return

        if path == "/api/admin/memberships":
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                customer_name = str(data.get("customer_name", "")).strip()
                email = str(data.get("email", "")).strip().lower()
                phone = str(data.get("phone", "")).strip()
                plan_id = str(data.get("plan_id", "performance")).strip()
                if plan_id not in PLANS:
                    plan_id = "performance"
                billing_cycle = "annual" if data.get("billing_cycle") == "annual" else "monthly"
                if len(customer_name) < 2 or "@" not in email:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter member name and valid email."})
                    return
                plan = PLANS[plan_id]
                default_amt = float(plan["annual_price"] * 12 if billing_cycle == "annual" else plan["monthly_price"])
                try:
                    amount_paid = round(max(0.0, float(data.get("amount_paid", default_amt))), 2)
                except (TypeError, ValueError):
                    amount_paid = default_amt
                today_d = today_streak_date()
                start_str = str(data.get("start_date", today_d.isoformat())).strip()[:10]
                try:
                    start_d = date.fromisoformat(start_str)
                except ValueError:
                    start_d = today_d
                default_end = (start_d + timedelta(days=365 if billing_cycle == "annual" else 30)).isoformat()
                end_str = str(data.get("end_date", default_end)).strip()[:10]
                try:
                    end_d = date.fromisoformat(end_str)
                except ValueError:
                    end_d = date.fromisoformat(default_end)

                u_match = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
                uid = u_match["id"] if u_match else None
                if uid:
                    conn.execute(
                        "UPDATE users SET plan_id = ?, billing_cycle = ? WHERE id = ?",
                        (plan_id, billing_cycle, uid),
                    )
                now = utc_now_iso()
                cur = conn.execute(
                    """
                    INSERT INTO memberships (
                        user_id, customer_name, phone, email, plan_id, billing_cycle,
                        amount_paid, start_date, end_date, status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
                    """,
                    (uid, customer_name, phone, email, plan_id, billing_cycle, amount_paid, start_d.isoformat(), end_d.isoformat(), now, now),
                )
                mid = cur.lastrowid
                log_admin_action(conn, admin, "Add Membership", "membership", str(mid), f"{customer_name} ({plan['name']})")
                conn.commit()
                created = conn.execute("SELECT * FROM memberships WHERE id = ?", (mid,)).fetchone()
                self.send_json(HTTPStatus.CREATED, {"membership": compute_membership_view(created)})
            return

        if path == "/api/admin/demo-users":
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                name = str(data.get("name", "")).strip()
                email = str(data.get("email", "")).strip().lower()
                phone = str(data.get("phone", "")).strip()
                contact = phone or email
                notes = str(data.get("notes", "")).strip()[:300]
                if len(name) < 2 or not (email or phone):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter visitor name and email or phone."})
                    return
                today_d = today_streak_date()
                start_str = str(data.get("start_date", today_d.isoformat())).strip()[:10]
                try:
                    start_d = date.fromisoformat(start_str)
                except ValueError:
                    start_d = today_d
                default_end = (start_d + timedelta(days=3)).isoformat()
                end_str = str(data.get("end_date", default_end)).strip()[:10]
                try:
                    end_d = date.fromisoformat(end_str)
                except ValueError:
                    end_d = date.fromisoformat(default_end)
                now = utc_now_iso()
                cur = conn.execute(
                    """
                    INSERT INTO demo_users (name, contact, email, phone, start_date, end_date, status, notes, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
                    """,
                    (name, contact, email, phone, start_d.isoformat(), end_d.isoformat(), notes, now),
                )
                did = cur.lastrowid
                log_admin_action(conn, admin, "Add Demo User", "demo_user", str(did), f"{name} ({contact})")
                conn.commit()
                created = conn.execute("SELECT * FROM demo_users WHERE id = ?", (did,)).fetchone()
                self.send_json(HTTPStatus.CREATED, {"demo_user": compute_demo_view(created)})
            return

        if path.startswith("/api/admin/demo-users/") and path.endswith("/convert"):
            demo_id = path[len("/api/admin/demo-users/") : -len("/convert")].strip("/")
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                demo = conn.execute("SELECT * FROM demo_users WHERE CAST(id AS TEXT) = ?", (demo_id,)).fetchone()
                if not demo:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Demo user not found."})
                    return
                if (demo["status"] or "").lower() == "converted":
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Already converted to member."})
                    return

                plan_id = str(data.get("plan_id", "performance")).strip()
                if plan_id not in PLANS:
                    plan_id = "performance"
                billing_cycle = "annual" if data.get("billing_cycle") == "annual" else "monthly"
                plan = PLANS[plan_id]
                default_amt = float(plan["annual_price"] * 12 if billing_cycle == "annual" else plan["monthly_price"])
                try:
                    amount_paid = round(max(0.0, float(data.get("amount_paid", default_amt))), 2)
                except (TypeError, ValueError):
                    amount_paid = default_amt

                email = str(data.get("email", demo["email"] or "")).strip().lower()
                if "@" not in email:
                    email = f"trial.{demo['id']}@akailift.fit"
                phone = str(data.get("phone", demo["phone"] or "")).strip()
                name = demo["name"]
                now = utc_now_iso()
                today_d = today_streak_date()
                end_d = today_d + timedelta(days=365 if billing_cycle == "annual" else 30)

                user_row = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
                if user_row:
                    uid = user_row["id"]
                    conn.execute(
                        "UPDATE users SET plan_id = ?, billing_cycle = ?, phone = COALESCE(NULLIF(?, ''), phone) WHERE id = ?",
                        (plan_id, billing_cycle, phone, uid),
                    )
                else:
                    member_code = f"AL-2026-{secrets.randbelow(9000) + 1000}"
                    cur_u = conn.execute(
                        """
                        INSERT INTO users (
                            member_code, full_name, email, phone, password_hash,
                            plan_id, billing_cycle, auth_provider, member_since, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'trial_convert', ?, ?)
                        """,
                        (
                            member_code, name, email, phone,
                            hash_password(secrets.token_urlsafe(12)),
                            plan_id, billing_cycle, today_d.isoformat(), now,
                        ),
                    )
                    uid = cur_u.lastrowid

                cur_m = conn.execute(
                    """
                    INSERT INTO memberships (
                        user_id, customer_name, phone, email, plan_id, billing_cycle,
                        amount_paid, start_date, end_date, status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
                    """,
                    (
                        uid, name, phone, email, plan_id, billing_cycle,
                        amount_paid, today_d.isoformat(), end_d.isoformat(), now, now,
                    ),
                )
                conn.execute(
                    "UPDATE demo_users SET status = 'converted', user_id = ?, email = ?, phone = ? WHERE id = ?",
                    (uid, email, phone, demo["id"]),
                )
                log_admin_action(
                    conn, admin, "Convert Demo to Member", "demo_user", str(demo["id"]),
                    f"Converted {name} -> {plan['name']} (${amount_paid:.2f})",
                )
                conn.commit()
                updated_demo = conn.execute("SELECT * FROM demo_users WHERE id = ?", (demo["id"],)).fetchone()
                new_mem = conn.execute("SELECT * FROM memberships WHERE id = ?", (cur_m.lastrowid,)).fetchone()
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "demo_user": compute_demo_view(updated_demo),
                        "membership": compute_membership_view(new_mem),
                    },
                )
            return

        if path.startswith("/api/admin/members/") and (path.endswith("/streak") or path.endswith("/favorites")):
            is_streak = path.endswith("/streak")
            suffix = "/streak" if is_streak else "/favorites"
            raw_mid = path[len("/api/admin/members/") : -len(suffix)].strip("/")
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                try:
                    uid = int(raw_mid)
                except ValueError:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid member ID."})
                    return
                member = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                if not member:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Member not found."})
                    return
                now = utc_now_iso()

                if is_streak:
                    action = str(data.get("action", "add_checkin")).strip().lower()
                    today_d = today_streak_date()
                    if action == "add_checkin":
                        raw_date = str(data.get("checkin_date", "") or today_d.isoformat()).strip()[:10]
                        try:
                            parsed_d = date.fromisoformat(raw_date)
                        except ValueError:
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter a valid date (YYYY-MM-DD)."})
                            return
                        if parsed_d > today_d:
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Check-in date cannot be in the future."})
                            return
                        conn.execute(
                            "INSERT OR IGNORE INTO checkins (user_id, checkin_date, created_at) VALUES (?, ?, ?)",
                            (uid, parsed_d.isoformat(), now),
                        )
                        log_admin_action(conn, admin, "Manual Check-In", "user", str(uid), f"Added check-in on {parsed_d.isoformat()} for {member['full_name']}")
                    elif action == "fill_missed_week":
                        for offset in range(7):
                            d_str = (today_d - timedelta(days=offset)).isoformat()
                            conn.execute(
                                "INSERT OR IGNORE INTO checkins (user_id, checkin_date, created_at) VALUES (?, ?, ?)",
                                (uid, d_str, now),
                            )
                        log_admin_action(conn, admin, "Fill Skipped Days", "user", str(uid), f"Filled missed check-in days (last 7 days) for {member['full_name']}")
                    elif action == "remove_date":
                        raw_date = str(data.get("checkin_date", "")).strip()[:10]
                        conn.execute("DELETE FROM checkins WHERE user_id = ? AND checkin_date = ?", (uid, raw_date))
                        log_admin_action(conn, admin, "Remove Check-In", "user", str(uid), f"Removed check-in {raw_date} for {member['full_name']}")
                    elif action == "reset":
                        conn.execute("DELETE FROM checkins WHERE user_id = ?", (uid,))
                        log_admin_action(conn, admin, "Reset Streak", "user", str(uid), f"Cleared all check-ins for {member['full_name']}")
                    elif action == "fix":
                        try:
                            target_days = int(data.get("streak_days", 0))
                        except (TypeError, ValueError):
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Streak days must be a whole number."})
                            return
                        if target_days < 0 or target_days > 365:
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Streak days must be between 0 and 365."})
                            return
                        conn.execute("DELETE FROM checkins WHERE user_id = ?", (uid,))
                        for offset in range(target_days):
                            d_str = (today_d - timedelta(days=offset)).isoformat()
                            conn.execute(
                                "INSERT OR IGNORE INTO checkins (user_id, checkin_date, created_at) VALUES (?, ?, ?)",
                                (uid, d_str, now),
                            )
                        log_admin_action(conn, admin, "Fix Streak", "user", str(uid), f"Set consecutive streak to {target_days} days for {member['full_name']}")
                    else:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Unknown streak action."})
                        return

                    conn.commit()
                    detail = fetch_member_admin_detail(conn, uid)
                    self.send_json(HTTPStatus.OK, {"streak": detail["streak"], "checkins": detail["checkins"]})
                else:
                    fav_action = str(data.get("action", "add")).strip().lower()
                    pid = str(data.get("product_id", "")).strip()
                    if not pid:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please select a product."})
                        return
                    if fav_action == "remove":
                        conn.execute("DELETE FROM favorites WHERE user_id = ? AND product_id = ?", (uid, pid))
                        log_admin_action(conn, admin, "Remove User Favorite", "favorite", f"{uid}:{pid}", f"Removed {pid} for {member['full_name']}")
                    else:
                        prod = conn.execute("SELECT name FROM products WHERE id = ?", (pid,)).fetchone()
                        if not prod:
                            self.send_json(HTTPStatus.NOT_FOUND, {"error": "Product not found."})
                            return
                        conn.execute(
                            "INSERT OR IGNORE INTO favorites (user_id, product_id, created_at) VALUES (?, ?, ?)",
                            (uid, pid, now),
                        )
                        log_admin_action(conn, admin, "Add User Favorite", "favorite", f"{uid}:{pid}", f"Added {prod['name']} for {member['full_name']}")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"favorites": fetch_user_favorites(conn, uid)})
            return

        if path == "/api/admin/settings/admins":
            with get_db() as conn:
                admin = self.require_admin(conn, owner_only=True, check_csrf=True)
                if not admin:
                    return
                full_name = str(data.get("full_name", "")).strip()
                email = str(data.get("email", "")).strip().lower()
                password = str(data.get("password", ""))
                role = "owner" if str(data.get("role", "staff")).strip().lower() == "owner" else "staff"
                if len(full_name) < 2:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Admin name must be at least 2 characters."})
                    return
                if "@" not in email or "." not in email.split("@")[-1]:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter a valid admin email."})
                    return
                if len(password) < 6:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Password must be at least 6 characters."})
                    return
                if conn.execute("SELECT id FROM admins WHERE email = ?", (email,)).fetchone():
                    self.send_json(HTTPStatus.CONFLICT, {"error": "An admin with this email already exists."})
                    return
                now = utc_now_iso()
                cur = conn.execute(
                    "INSERT INTO admins (email, full_name, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)",
                    (email, full_name, hash_password(password), role, now),
                )
                log_admin_action(conn, admin, "Add Admin Account", "admin", str(cur.lastrowid), f"Added {full_name} ({email}) as {role}")
                conn.commit()
                created = conn.execute(
                    "SELECT id, email, full_name, role, is_active, created_at FROM admins WHERE id = ?",
                    (cur.lastrowid,),
                ).fetchone()
                out = dict(created)
                out["is_active"] = bool(out["is_active"])
                self.send_json(HTTPStatus.CREATED, {"admin": out})
            return

        if path == "/api/admin/checkin":
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                raw_uid = data.get("user_id")
                lookup = str(data.get("lookup", "")).strip()
                user_row = None
                if raw_uid is not None and str(raw_uid).strip().isdigit():
                    user_row = conn.execute("SELECT * FROM users WHERE id = ?", (int(raw_uid),)).fetchone()
                elif lookup:
                    cand = fetch_admin_checkin_candidates(conn, lookup)
                    if len(cand) == 1:
                        user_row = conn.execute("SELECT * FROM users WHERE id = ?", (cand[0]["id"],)).fetchone()
                    elif len(cand) > 1:
                        # Prefer exact email/code match if multiple partial hits exist
                        lk = lookup.lower()
                        exact = [c for c in cand if c["email"].lower() == lk or c["member_code"].lower() == lk]
                        if len(exact) == 1:
                            user_row = conn.execute("SELECT * FROM users WHERE id = ?", (exact[0]["id"],)).fetchone()
                        else:
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Multiple members matched. Pick the exact member from the search list."})
                            return
                if not user_row:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Member not found. Check the name, email, or Pass ID."})
                    return
                if user_row["is_blocked"]:
                    self.send_json(HTTPStatus.FORBIDDEN, {"error": f"{user_row['full_name']} is currently blocked. Unblock them before check-in."})
                    return
                today_iso = today_streak_date().isoformat()
                now = utc_now_iso()
                existing_chk = conn.execute(
                    "SELECT id FROM checkins WHERE user_id = ? AND checkin_date = ?",
                    (user_row["id"], today_iso),
                ).fetchone()
                if not existing_chk:
                    conn.execute(
                        "INSERT INTO checkins (user_id, checkin_date, created_at) VALUES (?, ?, ?)",
                        (user_row["id"], today_iso, now),
                    )
                    log_admin_action(conn, admin, "Front-Desk Check-In", "user", str(user_row["id"]), f"Checked in {user_row['full_name']} on {today_iso}")
                    conn.commit()
                streak_info = compute_streak(conn, user_row["id"], just_checked_in=(existing_chk is None))
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "already_checked_in": bool(existing_chk),
                        "member": {
                            "id": user_row["id"],
                            "member_code": f"AL-2026-{user_row['id']:04d}",
                            "full_name": user_row["full_name"],
                            "email": user_row["email"],
                        },
                        "streak": streak_info,
                        "today": fetch_today_checkins(conn),
                    },
                )
            return

        if path == "/api/admin/classes":
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                title = str(data.get("title", "")).strip()[:90]
                category = str(data.get("category", "Strength")).strip()[:40] or "Strength"
                day_of_week = str(data.get("day_of_week", "Monday")).strip()[:20] or "Monday"
                time_slot = str(data.get("time_slot", "07:00 AM")).strip()[:30] or "07:00 AM"
                duration = str(data.get("duration", "50 min")).strip()[:24] or "50 min"
                coach = str(data.get("coach", "Marcus Vance")).strip()[:60] or "Marcus Vance"
                location = str(data.get("location", "Main Floor")).strip()[:60] or "Main Floor"
                try:
                    capacity = max(1, min(200, int(data.get("capacity", 16))))
                except (TypeError, ValueError):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Capacity must be a whole number."})
                    return
                if len(title) < 2:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Class title is required."})
                    return
                cid = make_class_slug(title)
                conn.execute(
                    """
                    INSERT INTO gym_classes (id, title, category, day_of_week, time_slot, duration, coach, capacity, location)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (cid, title, category, day_of_week, time_slot, duration, coach, capacity, location),
                )
                log_admin_action(conn, admin, "Add Class", "class", cid, f"Added {title} ({day_of_week} {time_slot})")
                conn.commit()
                bump_live_version()
                self.send_json(HTTPStatus.CREATED, {"classes": fetch_admin_classes(conn)})
            return

        if path == "/api/admin/coupons":
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                code = "".join(ch for ch in str(data.get("code", "")).strip().upper() if ch.isalnum() or ch in ("-", "_"))[:24]
                title = str(data.get("title", "")).strip()[:80]
                dtype = "flat" if str(data.get("discount_type", "percent")).strip().lower() == "flat" else "percent"
                cat_filter = str(data.get("category_filter", "")).strip()[:60]
                is_active = 1 if data.get("is_active", True) else 0
                try:
                    val = float(data.get("value", 0))
                    min_order = max(0.0, float(data.get("min_order", 0) or 0))
                except (TypeError, ValueError):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Discount value and minimum order must be numbers."})
                    return
                if len(code) < 3 or len(title) < 2:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Promo code (min 3 chars) and description are required."})
                    return
                if val <= 0 or (dtype == "percent" and val > 90):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Percentage discount must be between 1 and 90, or flat amount > 0."})
                    return
                if conn.execute("SELECT code FROM coupons WHERE code = ?", (code,)).fetchone():
                    self.send_json(HTTPStatus.CONFLICT, {"error": f"Coupon code {code} already exists."})
                    return
                conn.execute(
                    """
                    INSERT INTO coupons (code, title, discount_type, value, min_order, category_filter, is_active, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (code, title, dtype, val, min_order, cat_filter, is_active, utc_now_iso()),
                )
                log_admin_action(conn, admin, "Add Promo Code", "coupon", code, f"Created {code} ({title})")
                conn.commit()
                self.send_json(HTTPStatus.CREATED, {"coupons": fetch_admin_coupons(conn)})
            return

        if path.startswith("/api/admin/inquiries/") and path.endswith("/convert-demo"):
            raw_id = path[len("/api/admin/inquiries/") : -len("/convert-demo")].strip("/")
            with get_db() as conn:
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return
                try:
                    iid = int(raw_id)
                except ValueError:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid inquiry ID."})
                    return
                inq = conn.execute("SELECT * FROM inquiries WHERE id = ?", (iid,)).fetchone()
                if not inq:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Inquiry not found."})
                    return
                existing_demo = conn.execute("SELECT id FROM demo_users WHERE inquiry_id = ?", (iid,)).fetchone()
                if not existing_demo:
                    today_d = today_streak_date()
                    conn.execute(
                        """
                        INSERT INTO demo_users (inquiry_id, name, contact, email, phone, start_date, end_date, status, notes, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
                        """,
                        (
                            iid,
                            inq["name"],
                            inq["phone"] or inq["email"],
                            (inq["email"] or "").lower(),
                            inq["phone"] or "",
                            today_d.isoformat(),
                            (today_d + timedelta(days=3)).isoformat(),
                            f"From Inquiry #{iid}: {inq['interest']}",
                            utc_now_iso(),
                        ),
                    )
                conn.execute("UPDATE inquiries SET status = 'converted' WHERE id = ?", (iid,))
                log_admin_action(conn, admin, "Convert Inquiry to Demo", "inquiry", str(iid), f"Issued 3-day demo for {inq['name']}")
                conn.commit()
                self.send_json(HTTPStatus.OK, {"inquiries": fetch_admin_inquiries(conn)})
            return

        if path == "/api/auth/signup":
            ip = self.client_ip()
            allowed, retry_after = RATE_LIMITER.allow_and_record(f"signup:{ip}", max_hits=8, window_sec=900)
            if not allowed:
                self.send_json(
                    HTTPStatus.TOO_MANY_REQUESTS,
                    {"error": f"Too many sign-up attempts. Please wait {retry_after} seconds and try again."},
                    retry_after=retry_after,
                )
                return
            full_name = str(data.get("full_name", "")).strip()
            email = str(data.get("email", "")).strip().lower()
            password = str(data.get("password", ""))
            phone = str(data.get("phone", "")).strip()
            fitness_goal = str(data.get("fitness_goal", "Muscle Gain")).strip() or "Muscle Gain"
            experience_level = str(data.get("experience_level", "Beginner")).strip() or "Beginner"
            plan_id = str(data.get("plan_id", "performance")).strip()
            if plan_id not in PLANS:
                plan_id = "performance"
            billing_cycle = "annual" if data.get("billing_cycle") == "annual" else "monthly"

            if len(full_name) < 2:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter your full name."})
                return
            if "@" not in email or "." not in email.split("@")[-1]:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter a valid email address."})
                return
            if len(password) < 6 or len(password) > MAX_PASSWORD_LEN:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": f"Password must be between 6 and {MAX_PASSWORD_LEN} characters."})
                return

            now = utc_now_iso()
            member_code = f"AL-2026-{secrets.randbelow(9000) + 1000}"
            with get_db() as conn:
                existing = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
                if existing:
                    self.send_json(HTTPStatus.CONFLICT, {"error": "An account with this email already exists."})
                    return
                cur = conn.execute(
                    """
                    INSERT INTO users (
                        member_code, full_name, email, phone, password_hash,
                        fitness_goal, experience_level, plan_id, billing_cycle,
                        member_since, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        member_code,
                        full_name,
                        email,
                        phone,
                        hash_password(password),
                        fitness_goal,
                        experience_level,
                        plan_id,
                        billing_cycle,
                        now[:10],
                        now,
                    ),
                )
                uid = cur.lastrowid
                token = create_member_session(conn, uid)
                conn.execute(
                    "INSERT INTO auth_events (user_id, email, full_name, event_type, auth_method, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (uid, email, full_name, "New Member Sign Up", "Email & Password", now),
                )
                upsert_membership_for_user(conn, uid, is_switch=False, status="paused", amount_override=0.0)
                just_checked = record_daily_checkin(conn, uid)
                bundle = fetch_user_bundle(conn, uid, just_checked_in=just_checked)
                bundle["token"] = token
                send_gmail_alert_async("New Member Sign Up", "Email & Password", bundle["user"])
                self.send_json(HTTPStatus.CREATED, bundle)
            return

        if path == "/api/auth/login":
            ip = self.client_ip()
            email = str(data.get("email", "")).strip().lower()
            password = str(data.get("password", ""))
            ip_key = f"member_login_ip:{ip}"
            acct_key = f"member_login_acct:{ip}:{email}"
            limited_ip, ra_ip = RATE_LIMITER.is_limited(ip_key, max_hits=15, window_sec=300)
            limited_acct, ra_acct = RATE_LIMITER.is_limited(acct_key, max_hits=6, window_sec=300)
            if limited_ip or limited_acct:
                ra = max(ra_ip, ra_acct)
                self.send_json(
                    HTTPStatus.TOO_MANY_REQUESTS,
                    {"error": f"Too many login attempts. Please wait {ra} seconds and try again."},
                    retry_after=ra,
                )
                return
            if not email or not password or len(password) > MAX_PASSWORD_LEN:
                RATE_LIMITER.record_hit(ip_key, window_sec=300)
                if email:
                    RATE_LIMITER.record_hit(acct_key, window_sec=300)
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid email or password."})
                return
            with get_db() as conn:
                user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
                if not user or not verify_password(password, user["password_hash"]):
                    RATE_LIMITER.record_hit(ip_key, window_sec=300)
                    RATE_LIMITER.record_hit(acct_key, window_sec=300)
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid email or password."})
                    return
                if user["is_blocked"]:
                    self.send_json(HTTPStatus.FORBIDDEN, {"error": "Your account has been paused. Please contact the gym front desk."})
                    return
                RATE_LIMITER.clear(acct_key)
                now = utc_now_iso()
                token = create_member_session(conn, user["id"])
                conn.execute(
                    "INSERT INTO auth_events (user_id, email, full_name, event_type, auth_method, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (user["id"], user["email"], user["full_name"], "Member Login", "Email & Password", now),
                )
                just_checked = record_daily_checkin(conn, user["id"])
                bundle = fetch_user_bundle(conn, user["id"], just_checked_in=just_checked)
                bundle["token"] = token
                send_gmail_alert_async("Member Login", "Email & Password", bundle["user"])
                self.send_json(HTTPStatus.OK, bundle)
            return

        if path == "/api/auth/google":
            cfg = load_config()
            client_id = cfg.get("google_client_id", "")
            if not client_id:
                self.send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": "Google Sign-In is not configured yet. Add google_client_id to config.json."},
                )
                return

            credential = str(data.get("credential", "")).strip()
            if not credential:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing Google credential token."})
                return

            try:
                g_payload = verify_google_id_token(credential, client_id)
            except ValueError as exc:
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": str(exc)})
                return

            email = str(g_payload.get("email", "")).strip().lower()
            full_name = str(g_payload.get("name", "") or email.split("@")[0]).strip()
            now = utc_now_iso()

            with get_db() as conn:
                user = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
                is_new = False
                if not user:
                    is_new = True
                    member_code = f"AL-2026-{secrets.randbelow(9000) + 1000}"
                    plan_id = str(data.get("plan_id", "performance")).strip()
                    if plan_id not in PLANS:
                        plan_id = "performance"
                    billing_cycle = "annual" if data.get("billing_cycle") == "annual" else "monthly"
                    fitness_goal = str(data.get("fitness_goal", "Muscle Gain")).strip() or "Muscle Gain"
                    experience_level = str(data.get("experience_level", "Intermediate")).strip() or "Intermediate"
                    unusable_pw = hash_password(secrets.token_urlsafe(32))
                    cur = conn.execute(
                        """
                        INSERT INTO users (
                            member_code, full_name, email, phone, password_hash,
                            fitness_goal, experience_level, plan_id, billing_cycle,
                            auth_provider, member_since, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            member_code,
                            full_name,
                            email,
                            "",
                            unusable_pw,
                            fitness_goal,
                            experience_level,
                            plan_id,
                            billing_cycle,
                            "google",
                            now[:10],
                            now,
                        ),
                    )
                    uid = cur.lastrowid
                else:
                    if user["is_blocked"]:
                        self.send_json(HTTPStatus.FORBIDDEN, {"error": "Your account has been paused. Please contact the gym front desk."})
                        return
                    uid = user["id"]

                token = create_member_session(conn, uid)
                event_type = "New Member Sign Up" if is_new else "Member Login"
                conn.execute(
                    "INSERT INTO auth_events (user_id, email, full_name, event_type, auth_method, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (uid, email, full_name, event_type, "Google OAuth", now),
                )
                if is_new:
                    upsert_membership_for_user(conn, uid, is_switch=False, status="paused", amount_override=0.0)
                just_checked = record_daily_checkin(conn, uid)
                bundle = fetch_user_bundle(conn, uid, just_checked_in=just_checked)
                bundle["token"] = token
                bundle["is_new_user"] = is_new
                send_gmail_alert_async(event_type, "Google OAuth", bundle["user"])
                self.send_json(HTTPStatus.CREATED if is_new else HTTPStatus.OK, bundle)
            return

        if path == "/api/checkin":
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Authentication required."})
                    return
                just_checked = record_daily_checkin(conn, uid)
                self.send_json(HTTPStatus.OK, fetch_user_bundle(conn, uid, just_checked_in=just_checked))
            return

        if path == "/api/favorites":
            pid = str(data.get("product_id", "")).strip()
            action = str(data.get("action", "toggle")).strip().lower()
            if not pid:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing product_id."})
                return
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Please log in to save favorites."})
                    return
                prod = conn.execute("SELECT id FROM products WHERE id = ?", (pid,)).fetchone()
                if not prod:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Product not found."})
                    return
                exists = conn.execute("SELECT id FROM favorites WHERE user_id = ? AND product_id = ?", (uid, pid)).fetchone()
                if action == "remove" or (action == "toggle" and exists):
                    conn.execute("DELETE FROM favorites WHERE user_id = ? AND product_id = ?", (uid, pid))
                elif not exists:
                    conn.execute(
                        "INSERT OR IGNORE INTO favorites (user_id, product_id, created_at) VALUES (?, ?, ?)",
                        (uid, pid, utc_now_iso()),
                    )
                conn.commit()
                self.send_json(HTTPStatus.OK, fetch_user_bundle(conn, uid))
            return

        if path == "/api/auth/logout":
            auth = self.headers.get("Authorization", "")
            if auth.startswith("Bearer "):
                token = auth[7:].strip()
                with get_db() as conn:
                    conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            self.send_json(HTTPStatus.OK, {"ok": True})
            return

        if path == "/api/auth/change-password":
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Authentication required."})
                    return
                pw_key = f"pw_change:{uid}"
                limited, retry_after = RATE_LIMITER.is_limited(pw_key, max_hits=6, window_sec=300)
                if limited:
                    self.send_json(
                        HTTPStatus.TOO_MANY_REQUESTS,
                        {"error": f"Too many password attempts. Please wait {retry_after} seconds and try again."},
                        retry_after=retry_after,
                    )
                    return
                current_pw = str(data.get("current_password", ""))
                new_pw = str(data.get("new_password", ""))
                user = conn.execute("SELECT email, password_hash FROM users WHERE id = ?", (uid,)).fetchone()
                if user and str(user["email"] or "").strip().lower() == "demo@akailift.fit":
                    self.send_json(
                        HTTPStatus.FORBIDDEN,
                        {"error": "Password changes are disabled for the shared demo account. Create your own account to customize security settings."},
                    )
                    return
                if not current_pw or len(current_pw) > MAX_PASSWORD_LEN or not verify_password(current_pw, user["password_hash"]):
                    RATE_LIMITER.record_hit(pw_key, window_sec=300)
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Current password is incorrect."})
                    return
                if len(new_pw) < 6 or len(new_pw) > MAX_PASSWORD_LEN:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": f"New password must be between 6 and {MAX_PASSWORD_LEN} characters."})
                    return
                RATE_LIMITER.clear(pw_key)
                conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new_pw), uid))
                current_token = (self.headers.get("Authorization", "")[7:] if self.headers.get("Authorization", "").startswith("Bearer ") else "").strip()
                if current_token:
                    conn.execute("DELETE FROM sessions WHERE user_id = ? AND token != ?", (uid, current_token))
                self.send_json(HTTPStatus.OK, {"ok": True, "message": "Password updated successfully."})
            return

        if path == "/api/bookings":
            class_id = str(data.get("class_id", "")).strip()
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Please log in to book classes."})
                    return
                cls = conn.execute("SELECT * FROM gym_classes WHERE id = ?", (class_id,)).fetchone()
                if not cls:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Class not found."})
                    return
                booked_count = conn.execute("SELECT COUNT(*) AS cnt FROM bookings WHERE class_id = ?", (class_id,)).fetchone()["cnt"]
                already = conn.execute("SELECT id FROM bookings WHERE user_id = ? AND class_id = ?", (uid, class_id)).fetchone()
                if already:
                    self.send_json(HTTPStatus.OK, fetch_user_bundle(conn, uid))
                    return
                if booked_count >= cls["capacity"]:
                    self.send_json(HTTPStatus.CONFLICT, {"error": "This class is currently full."})
                    return
                conn.execute(
                    "INSERT INTO bookings (user_id, class_id, booked_at) VALUES (?, ?, ?)",
                    (uid, class_id, utc_now_iso()),
                )
                self.send_json(HTTPStatus.CREATED, fetch_user_bundle(conn, uid))
            return

        if path == "/api/workouts":
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Authentication required."})
                    return
                title = str(data.get("title", "")).strip()
                category = str(data.get("category", "Strength")).strip() or "Strength"
                try:
                    duration_min = max(1, min(600, int(data.get("duration_min", 45))))
                    calories = max(0, min(5000, int(data.get("calories", 300))))
                except (TypeError, ValueError):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Duration and calories must be numbers."})
                    return
                workout_date = str(data.get("workout_date", utc_now_iso()[:10])).strip()[:10]
                notes = str(data.get("notes", "")).strip()[:500]
                if not title:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Workout title is required."})
                    return
                conn.execute(
                    """
                    INSERT INTO workouts (user_id, title, category, duration_min, calories, workout_date, notes, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (uid, title, category, duration_min, calories, workout_date, notes, utc_now_iso()),
                )
                self.send_json(HTTPStatus.CREATED, fetch_user_bundle(conn, uid))
            return

        if path == "/api/contact":
            ip = self.client_ip()
            allowed, retry_after = RATE_LIMITER.allow_and_record(f"contact:{ip}", max_hits=6, window_sec=900)
            if not allowed:
                self.send_json(
                    HTTPStatus.TOO_MANY_REQUESTS,
                    {"error": f"Too many inquiries sent. Please wait {retry_after} seconds and try again."},
                    retry_after=retry_after,
                )
                return
            name = str(data.get("name", "")).strip()
            email = str(data.get("email", "")).strip()
            phone = str(data.get("phone", "")).strip()
            interest = str(data.get("interest", "Free Day Pass")).strip()
            message = str(data.get("message", "")).strip()
            if not name or "@" not in email:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please provide your name and a valid email."})
                return
            with get_db() as conn:
                now = utc_now_iso()
                cur = conn.execute(
                    "INSERT INTO inquiries (name, email, phone, interest, message, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (name, email, phone, interest, message, now),
                )
                today_d = today_streak_date()
                conn.execute(
                    """
                    INSERT INTO demo_users (inquiry_id, name, contact, email, phone, start_date, end_date, status, notes, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
                    """,
                    (
                        cur.lastrowid,
                        name,
                        phone or email,
                        email.lower(),
                        phone,
                        today_d.isoformat(),
                        (today_d + timedelta(days=3)).isoformat(),
                        interest,
                        now,
                    ),
                )
            self.send_json(HTTPStatus.CREATED, {"ok": True, "message": "Request received! Our coaching desk will reach out shortly."})
            return

        if path.startswith("/api/products/") and path.endswith("/reviews"):
            pid = path[len("/api/products/") : -len("/reviews")].strip("/")
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Please log in to submit a product review."})
                    return
                p_row = conn.execute("SELECT id, name FROM products WHERE id = ?", (pid,)).fetchone()
                if not p_row:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Product not found."})
                    return
                dup = conn.execute(
                    "SELECT id FROM reviews WHERE product_id = ? AND user_id = ?",
                    (pid, uid),
                ).fetchone()
                if dup:
                    self.send_json(HTTPStatus.CONFLICT, {"error": "You have already reviewed this product."})
                    return
                try:
                    rating = int(data.get("rating", 0))
                except (TypeError, ValueError):
                    rating = 0
                if rating < 1 or rating > 5:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please choose a rating between 1 and 5 stars."})
                    return
                title = str(data.get("title", "")).strip()[:100]
                comment = str(data.get("comment", "")).strip()[:800]
                if len(comment) < 5:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please write at least 5 characters for your review."})
                    return

                verified = 0
                user_orders = conn.execute(
                    "SELECT items_json, status FROM orders WHERE user_id = ? AND LOWER(status) != 'cancelled'",
                    (uid,),
                ).fetchall()
                for uo in user_orders:
                    try:
                        items = json.loads(uo["items_json"] or "[]")
                        if any(str(it.get("id", "")) == pid for it in items):
                            verified = 1
                            break
                    except json.JSONDecodeError:
                        continue

                now = utc_now_iso()
                conn.execute(
                    """
                    INSERT INTO reviews (product_id, user_id, rating, title, comment, verified_buyer, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (pid, uid, rating, title, comment, verified, now),
                )
                conn.commit()
                bump_live_version()
                payload = fetch_product_reviews(conn, pid, verified_only=False)
                payload["verified_buyer"] = bool(verified)
                self.send_json(HTTPStatus.CREATED, payload)
            return

        if path == "/api/coupons/validate":
            promo_code = str(data.get("promo_code", "")).strip().upper()
            raw_items = data.get("items", [])
            payment_method = str(data.get("payment_method", "card")).strip().lower()
            is_pickup = parse_bool(data.get("is_pickup", False), False)
            with get_db() as conn:
                pricing, err = compute_order_pricing(conn, raw_items, promo_code, payment_method, is_pickup)
                if err:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"valid": False, "error": err})
                    return
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "valid": pricing["coupon_valid"],
                        "message": pricing["coupon_message"] or ("Coupon checked." if promo_code else "Pricing updated."),
                        "pricing": pricing,
                    },
                )
            return

        if path == "/api/membership/validate":
            plan_id = str(data.get("plan_id", "performance")).strip().lower()
            billing_cycle = str(data.get("billing_cycle", "monthly")).strip().lower()
            promo_code = str(data.get("promo_code", "")).strip().upper()
            with get_db() as conn:
                pricing, err = compute_membership_pricing(conn, plan_id, billing_cycle, promo_code)
                if err:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"valid": False, "error": err})
                    return
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "valid": pricing["coupon_valid"],
                        "message": pricing["coupon_message"] or ("Membership pricing ready."),
                        "pricing": pricing,
                    },
                )
            return

        if path == "/api/membership/checkout":
            customer_name = str(data.get("customer_name", "")).strip()
            customer_email = str(data.get("customer_email", "")).strip().lower()
            customer_phone = str(data.get("customer_phone", "")).strip()
            plan_id = str(data.get("plan_id", "performance")).strip().lower()
            billing_cycle = "annual" if str(data.get("billing_cycle", "")).strip().lower() == "annual" else "monthly"
            payment_method = str(data.get("payment_method", "card")).strip().lower()
            payment_summary = str(data.get("payment_summary", "")).strip()[:120]
            promo_code = str(data.get("promo_code", "")).strip().upper()

            if len(customer_name) < 2 or "@" not in customer_email:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter your full name and valid email."})
                return
            if payment_method not in ("card", "upi", "wallet", "cod"):
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Unsupported payment method."})
                return

            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Please log in to complete membership payment."})
                    return
                pricing, err = compute_membership_pricing(conn, plan_id, billing_cycle, promo_code)
                if err:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": err})
                    return
                if promo_code and not pricing["coupon_valid"]:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": pricing["coupon_message"] or "Invalid coupon code."})
                    return

                now = utc_now_iso()
                order_code = f"MEM-2026-{secrets.randbelow(9000) + 1000}"
                inv_seq = int(conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS nxt FROM orders").fetchone()["nxt"])
                invoice_number = f"INV-2026-{inv_seq:04d}"
                payment_status = "Pending" if payment_method == "cod" else "Paid"
                order_status = "Order Placed" if payment_method == "cod" else "Delivered"
                status_history = [{"status": order_status, "at": now}]
                shipping_addr = "Digital Membership Pass — AKAI LIFT"

                conn.execute(
                    """
                    INSERT INTO orders (
                        order_code, invoice_number, user_id, customer_name, customer_email, customer_phone,
                        shipping_address, payment_method, payment_summary, payment_status, promo_code,
                        subtotal, discount, bundle_discount, coupon_code, coupon_discount,
                        tax_rate, tax_amount, cgst_amount, sgst_amount, shipping, total,
                        items_json, status, status_history_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        order_code,
                        invoice_number,
                        uid,
                        customer_name,
                        customer_email,
                        customer_phone,
                        shipping_addr,
                        payment_method,
                        payment_summary or payment_method.upper(),
                        payment_status,
                        pricing["coupon_code"],
                        pricing["subtotal"],
                        pricing["discount"],
                        0.0,
                        pricing["coupon_code"],
                        pricing["coupon_discount"],
                        pricing["tax_rate"],
                        pricing["tax_amount"],
                        pricing["cgst_amount"],
                        pricing["sgst_amount"],
                        0.0,
                        pricing["total"],
                        json.dumps(pricing["items"]),
                        order_status,
                        json.dumps(status_history),
                        now,
                    ),
                )
                conn.execute(
                    "UPDATE users SET plan_id = ?, billing_cycle = ? WHERE id = ?",
                    (plan_id, billing_cycle, uid),
                )
                upsert_membership_for_user(
                    conn,
                    uid,
                    is_switch=True,
                    status="active",
                    amount_override=pricing["total"],
                )
                receipt_sig = make_receipt_sig(conn, order_code, invoice_number)
                conn.commit()
                bump_live_version()
                bundle = fetch_user_bundle(conn, uid)
                order_obj = {
                    "order_code": order_code,
                    "invoice_number": invoice_number,
                    "receipt_sig": receipt_sig,
                    "customer_name": customer_name,
                    "customer_email": customer_email,
                    "customer_phone": customer_phone,
                    "shipping_address": shipping_addr,
                    "payment_method": payment_method,
                    "payment_summary": payment_summary or payment_method.upper(),
                    "payment_status": payment_status,
                    "promo_code": pricing["coupon_code"],
                    "coupon_code": pricing["coupon_code"],
                    "coupon_discount": pricing["coupon_discount"],
                    "bundle_discount": 0.0,
                    "subtotal": pricing["subtotal"],
                    "discount": pricing["discount"],
                    "tax_rate": pricing["tax_rate"],
                    "tax_amount": pricing["tax_amount"],
                    "cgst_amount": pricing["cgst_amount"],
                    "sgst_amount": pricing["sgst_amount"],
                    "shipping": 0.0,
                    "total": pricing["total"],
                    "items": pricing["items"],
                    "status": order_status,
                    "status_display": order_status,
                    "status_history": status_history,
                    "created_at": now,
                }
                send_gmail_alert_async(
                    f"Membership Paid: {pricing['plan']['name']} ({billing_cycle}) — Rs.{pricing['total']:,.2f}",
                    f"Membership Checkout ({payment_method.upper()})",
                    bundle["user"],
                )
                self.send_json(HTTPStatus.CREATED, {"order": order_obj, "bundle": bundle})
            return

        if path == "/api/orders":
            customer_name = str(data.get("customer_name", "")).strip()
            customer_email = str(data.get("customer_email", "")).strip().lower()
            customer_phone = str(data.get("customer_phone", "")).strip()
            shipping_address = str(data.get("shipping_address", "")).strip()
            payment_method = str(data.get("payment_method", "card")).strip().lower()
            payment_summary = str(data.get("payment_summary", "")).strip()[:120]
            promo_code = str(data.get("promo_code", "")).strip().upper()
            raw_items = data.get("items", [])

            if len(customer_name) < 2 or "@" not in customer_email:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter your full name and valid email."})
                return
            if len(shipping_address) < 5:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please provide a delivery address or select Club Desk Pickup."})
                return
            if payment_method not in ("card", "upi", "wallet", "cod"):
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Unsupported payment method."})
                return
            if not isinstance(raw_items, list) or not raw_items:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Your cart is empty."})
                return

            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Please log in to place your order."})
                    return
                is_pickup = "pickup" in shipping_address.lower()
                pricing, err = compute_order_pricing(conn, raw_items, promo_code, payment_method, is_pickup)
                if err:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": err})
                    return
                if promo_code and not pricing["coupon_valid"]:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": pricing["coupon_message"] or "Invalid coupon code."})
                    return

                normalized_items = pricing["items"]
                stock_updates = pricing["stock_updates"]
                subtotal = pricing["subtotal"]
                discount = pricing["discount"]
                bundle_discount = pricing["bundle_discount"]
                coupon_code = pricing["coupon_code"]
                coupon_discount = pricing["coupon_discount"]
                tax_rate = pricing["tax_rate"]
                tax_amount = pricing["tax_amount"]
                cgst_amount = pricing["cgst_amount"]
                sgst_amount = pricing["sgst_amount"]
                shipping = pricing["shipping"]
                total = pricing["total"]

                order_code = f"ORD-2026-{secrets.randbelow(9000) + 1000}"
                invoice_number = f"INV-2026-{secrets.randbelow(90000) + 10000}"
                order_status = "Order Placed"
                payment_status = "Pending" if payment_method == "cod" else "Paid"
                now = utc_now_iso()
                status_history = [{"status": order_status, "at": now}]
                conn.execute(
                    """
                    INSERT INTO orders (
                        order_code, invoice_number, user_id, customer_name, customer_email, customer_phone,
                        shipping_address, payment_method, payment_summary, payment_status, promo_code,
                        subtotal, discount, bundle_discount, coupon_code, coupon_discount,
                        tax_rate, tax_amount, cgst_amount, sgst_amount, shipping, total,
                        items_json, status, status_history_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        order_code,
                        invoice_number,
                        uid,
                        customer_name,
                        customer_email,
                        customer_phone,
                        shipping_address,
                        payment_method,
                        payment_summary or payment_method.upper(),
                        payment_status,
                        coupon_code,
                        subtotal,
                        discount,
                        bundle_discount,
                        coupon_code,
                        coupon_discount,
                        tax_rate,
                        tax_amount,
                        cgst_amount,
                        sgst_amount,
                        shipping,
                        total,
                        json.dumps(normalized_items),
                        order_status,
                        json.dumps(status_history),
                        now,
                    ),
                )
                for qty_used, pid_used in stock_updates:
                    conn.execute(
                        "UPDATE products SET stock = MAX(0, stock - ?), updated_at = ? WHERE id = ?",
                        (qty_used, now, pid_used),
                    )
                receipt_sig = make_receipt_sig(conn, order_code, invoice_number)
                conn.commit()

                order_obj = {
                    "order_code": order_code,
                    "invoice_number": invoice_number,
                    "receipt_sig": receipt_sig,
                    "customer_name": customer_name,
                    "customer_email": customer_email,
                    "customer_phone": customer_phone,
                    "shipping_address": shipping_address,
                    "payment_method": payment_method,
                    "payment_summary": payment_summary or payment_method.upper(),
                    "payment_status": payment_status,
                    "promo_code": coupon_code,
                    "coupon_code": coupon_code,
                    "coupon_discount": coupon_discount,
                    "bundle_discount": bundle_discount,
                    "bundle_badge": pricing["bundle_badge"],
                    "subtotal": subtotal,
                    "discount": discount,
                    "tax_rate": tax_rate,
                    "tax_amount": tax_amount,
                    "cgst_amount": cgst_amount,
                    "sgst_amount": sgst_amount,
                    "shipping": shipping,
                    "total": total,
                    "items": normalized_items,
                    "status": order_status,
                    "status_display": order_status,
                    "status_history": status_history,
                    "created_at": now,
                }
                send_gmail_alert_async(
                    f"New Shop Order {order_code} (Rs.{total:,.2f})",
                    f"Shop Checkout ({payment_method.upper()})",
                    {
                        "full_name": customer_name,
                        "email": customer_email,
                        "member_code": order_code,
                        "plan_name": f"{len(normalized_items)} items",
                        "billing_cycle": payment_summary or payment_method.upper(),
                    },
                )
                self.send_json(HTTPStatus.CREATED, {"order": order_obj})
            return

        if path.startswith("/api/orders/") and path.endswith("/cancel"):
            order_code = path[len("/api/orders/") : -len("/cancel")].strip("/")
            reason = str(data.get("reason", "")).strip()[:300] or "Cancelled by customer"
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                if not uid:
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Please log in to cancel an order."})
                    return
                existing = conn.execute("SELECT * FROM orders WHERE order_code = ?", (order_code,)).fetchone()
                if not existing or existing["user_id"] != uid:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Order not found."})
                    return
                cur_stage = canonical_order_status(existing["status"])
                if cur_stage == "Cancelled":
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "This order is already cancelled."})
                    return
                if cur_stage == "Delivered":
                    self.send_json(
                        HTTPStatus.BAD_REQUEST,
                        {"error": "Delivered orders cannot be cancelled online. Please open Customer Support for return help."},
                    )
                    return

                now = utc_now_iso()
                try:
                    hist = json.loads(existing["status_history_json"] or "[]")
                    if not isinstance(hist, list):
                        hist = []
                except Exception:
                    hist = []
                if not hist:
                    hist = [{"status": "Order Placed", "at": existing["created_at"] or now}]
                hist = [h for h in hist if isinstance(h, dict) and h.get("status") != "Cancelled"]
                hist.append({"status": "Cancelled", "at": now, "from_stage": cur_stage, "reason": reason})

                cur_pay = (existing["payment_status"] or "Paid").strip()
                new_pay = "Refund Initiated" if cur_pay == "Paid" else "Cancelled"

                conn.execute(
                    """
                    UPDATE orders
                    SET status = 'Cancelled',
                        payment_status = ?,
                        status_history_json = ?,
                        cancel_reason = ?,
                        cancelled_from_stage = ?,
                        cancelled_at = ?,
                        cancelled_by = 'customer'
                    WHERE order_code = ?
                    """,
                    (new_pay, json.dumps(hist), reason, cur_stage, now, order_code),
                )
                restore_order_stock(conn, existing, now)
                conn.commit()
                bump_live_version()
                updated = conn.execute("SELECT * FROM orders WHERE order_code = ?", (order_code,)).fetchone()
                send_gmail_alert_async(
                    f"Order {order_code} Cancelled (was {cur_stage})",
                    f"Reason: {reason}",
                    {
                        "full_name": existing["customer_name"],
                        "email": existing["customer_email"],
                        "member_code": order_code,
                        "plan_name": f"Was {cur_stage}",
                        "billing_cycle": new_pay,
                    },
                )
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "order": row_to_order_dict(updated),
                        "bundle": fetch_user_bundle(conn, uid),
                        "message": f"Order cancelled from {cur_stage}.",
                    },
                )
            return

        if path == "/api/support":
            ip = self.client_ip()
            allowed, retry_after = RATE_LIMITER.allow_and_record(f"support:{ip}", max_hits=8, window_sec=900)
            if not allowed:
                self.send_json(
                    HTTPStatus.TOO_MANY_REQUESTS,
                    {"error": f"Too many support requests submitted. Please wait {retry_after} seconds and try again."},
                    retry_after=retry_after,
                )
                return
            name = str(data.get("name", "")).strip()[:80]
            email = str(data.get("email", "")).strip().lower()[:120]
            phone = str(data.get("phone", "")).strip()[:40]
            order_code = str(data.get("order_code", "")).strip().upper()[:40]
            category = str(data.get("category", "Order & Delivery")).strip()[:60] or "Other"
            subject = str(data.get("subject", "")).strip()[:120]
            message = str(data.get("message", "")).strip()[:1200]
            if len(name) < 2 or "@" not in email:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter your name and a valid email address."})
                return
            if len(subject) < 3 or len(message) < 5:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter a brief subject and describe how we can help."})
                return
            now = utc_now_iso()
            ticket_code = f"SUP-2026-{secrets.randbelow(9000) + 1000}"
            with get_db() as conn:
                uid = self.get_auth_user_id(conn)
                conn.execute(
                    """
                    INSERT INTO support_tickets (
                        ticket_code, user_id, order_code, name, email, phone, category,
                        subject, message, status, admin_reply, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Open', '', ?, ?)
                    """,
                    (ticket_code, uid, order_code, name, email, phone, category, subject, message, now, now),
                )
                conn.commit()
                bump_live_version()
                ticket = dict(conn.execute("SELECT * FROM support_tickets WHERE ticket_code = ?", (ticket_code,)).fetchone())
                tickets = fetch_user_support_tickets(conn, uid) if uid else [ticket]
                send_gmail_alert_async(
                    f"Support Ticket {ticket_code}: {subject}",
                    f"Customer Support ({category})",
                    {
                        "full_name": name,
                        "email": email,
                        "member_code": ticket_code,
                        "plan_name": category,
                        "billing_cycle": order_code or "General Help",
                    },
                )
                self.send_json(HTTPStatus.CREATED, {"ticket": ticket, "tickets": tickets})
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found."})

    def do_PUT(self) -> None:
        self._run_guarded(self._handle_put)

    def _handle_put(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if not path.startswith("/api/"):
            self.send_error(HTTPStatus.METHOD_NOT_ALLOWED)
            return
        data = self.read_json()
        if data is _PAYLOAD_TOO_LARGE:
            self.close_connection = True
            self.send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Request body is too large (max 1 MB)."})
            return
        if data is None:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body."})
            return

        with get_db() as conn:
            if path.startswith("/api/admin/"):
                admin = self.require_admin(conn, check_csrf=True)
                if not admin:
                    return

                if path.startswith("/api/admin/products/"):
                    pid = path.split("/api/admin/products/", 1)[1].strip()
                    existing = conn.execute("SELECT * FROM products WHERE id = ?", (pid,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Product not found."})
                        return
                    name = str(data.get("name", existing["name"])).strip()
                    category = str(data.get("category", existing["category"])).strip() or existing["category"]
                    try:
                        price = round(max(0.0, float(data.get("price", existing["price"]))), 2)
                        weight_grams = max(0, int(data.get("weight_grams", existing["weight_grams"])))
                        stock = max(0, int(data.get("stock", existing["stock"])))
                        popularity = max(0, min(100, int(data.get("popularity", existing["popularity"]))))
                    except (TypeError, ValueError):
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Price, weight, stock, and popularity must be numbers."})
                        return
                    if len(name) < 2:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Product name is required."})
                        return
                    badge = str(data.get("badge", existing["badge"] or "")).strip()[:40]
                    description = str(data.get("description", existing["description"] or "")).strip()[:400]
                    image = str(data.get("image", existing["image"] or "")).strip()[:200]
                    icon = str(data.get("icon", existing["icon"] or "🏋️")).strip()[:12] or "🏋️"
                    is_visible = 1 if parse_bool(data.get("is_visible", bool(existing["is_visible"])), bool(existing["is_visible"])) else 0
                    raw_vars = data.get("variants")
                    if raw_vars is None:
                        variants_json = existing["variants_json"]
                    elif isinstance(raw_vars, str):
                        v_list = [v.strip() for v in raw_vars.split(",") if v.strip()] or ["Standard"]
                        variants_json = json.dumps(v_list)
                    elif isinstance(raw_vars, list):
                        v_list = [str(v).strip() for v in raw_vars if str(v).strip()] or ["Standard"]
                        variants_json = json.dumps(v_list)
                    else:
                        variants_json = existing["variants_json"]

                    now = utc_now_iso()
                    conn.execute(
                        """
                        UPDATE products
                        SET name = ?, category = ?, price = ?, weight_grams = ?, stock = ?, popularity = ?,
                            badge = ?, description = ?, variants_json = ?, icon = ?, image = ?,
                            is_visible = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            name, category, price, weight_grams, stock, popularity,
                            badge, description, variants_json, icon, image, is_visible, now, pid,
                        ),
                    )
                    log_admin_action(conn, admin, "Update Product", "product", pid, f"Updated {name} (${price:.2f}, stock {stock})")
                    conn.commit()
                    bump_live_version()
                    updated = conn.execute("SELECT * FROM products WHERE id = ?", (pid,)).fetchone()
                    self.send_json(HTTPStatus.OK, {"product": row_to_product_dict(updated), "live_version": LIVE_DATA_VERSION})
                    return

                if path.startswith("/api/admin/orders/"):
                    order_code = path.split("/api/admin/orders/", 1)[1].strip()
                    existing = conn.execute("SELECT * FROM orders WHERE order_code = ?", (order_code,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Order not found."})
                        return
                    allowed_statuses = {
                        "Order Placed", "Packed", "Dispatched", "Delivered", "Cancelled",
                        "Pending", "Shipped", "Confirmed",
                    }
                    raw_status = str(data.get("status", existing["status"])).strip()
                    if raw_status not in allowed_statuses:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid order status."})
                        return
                    new_status = canonical_order_status(raw_status)
                    prev_stage = canonical_order_status(existing["status"])
                    allowed_pay = {"Paid", "Pending", "Refunded", "Refund Initiated", "Cancelled"}
                    new_pay = str(data.get("payment_status", existing["payment_status"] or "Paid")).strip()
                    if new_pay not in allowed_pay:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid payment status."})
                        return

                    now = utc_now_iso()
                    try:
                        hist = json.loads(existing["status_history_json"] or "[]")
                        if not isinstance(hist, list):
                            hist = []
                    except Exception:
                        hist = []
                    if not hist:
                        hist = [{"status": "Order Placed", "at": existing["created_at"] or now}]
                    # Replace or append entry for this stage so timeline timestamps reflect the latest change
                    stage_order = ["Order Placed", "Packed", "Dispatched", "Delivered"]
                    hist = [h for h in hist if isinstance(h, dict) and h.get("status") != new_status]
                    hist_entry = {"status": new_status, "at": now}
                    if new_status == "Cancelled":
                        hist_entry["from_stage"] = prev_stage
                    hist.append(hist_entry)
                    if new_status in stage_order:
                        target_idx = stage_order.index(new_status)
                        seen = {h.get("status") for h in hist}
                        for st in stage_order[:target_idx]:
                            if st not in seen:
                                hist.append({"status": st, "at": now})
                        hist.sort(key=lambda h: stage_order.index(h.get("status")) if h.get("status") in stage_order else 99)

                    if new_status == "Cancelled" and prev_stage != "Cancelled":
                        cancel_reason = str(data.get("cancel_reason", "")).strip()[:300] or "Cancelled by club desk"
                        if new_pay == "Paid":
                            new_pay = "Refund Initiated"
                        conn.execute(
                            """
                            UPDATE orders
                            SET status = ?, payment_status = ?, status_history_json = ?,
                                cancel_reason = COALESCE(NULLIF(cancel_reason, ''), ?),
                                cancelled_from_stage = COALESCE(NULLIF(cancelled_from_stage, ''), ?),
                                cancelled_at = COALESCE(NULLIF(cancelled_at, ''), ?),
                                cancelled_by = COALESCE(NULLIF(cancelled_by, ''), 'admin')
                            WHERE order_code = ?
                            """,
                            (new_status, new_pay, json.dumps(hist), cancel_reason, prev_stage, now, order_code),
                        )
                        restore_order_stock(conn, existing, now)
                    else:
                        conn.execute(
                            "UPDATE orders SET status = ?, payment_status = ?, status_history_json = ? WHERE order_code = ?",
                            (new_status, new_pay, json.dumps(hist), order_code),
                        )
                    log_admin_action(
                        conn, admin, "Update Order Status", "order", order_code,
                        f"Status: {new_status}, Payment: {new_pay}",
                    )
                    conn.commit()
                    bump_live_version()
                    updated = conn.execute("SELECT * FROM orders WHERE order_code = ?", (order_code,)).fetchone()
                    self.send_json(HTTPStatus.OK, {"order": row_to_order_dict(updated)})
                    return

                if path.startswith("/api/admin/memberships/"):
                    mid = path.split("/api/admin/memberships/", 1)[1].strip()
                    existing = conn.execute("SELECT * FROM memberships WHERE CAST(id AS TEXT) = ?", (mid,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Membership record not found."})
                        return
                    action = str(data.get("action", "edit")).strip().lower()
                    today_d = today_streak_date()
                    now = utc_now_iso()

                    if action == "extend":
                        try:
                            days = max(1, min(730, int(data.get("days", 30))))
                        except (TypeError, ValueError):
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Days must be a valid number."})
                            return
                        try:
                            cur_end = date.fromisoformat(str(existing["end_date"])[:10])
                        except ValueError:
                            cur_end = today_d
                        base_d = max(today_d, cur_end)
                        new_end = (base_d + timedelta(days=days)).isoformat()
                        conn.execute(
                            "UPDATE memberships SET end_date = ?, status = 'active', updated_at = ? WHERE id = ?",
                            (new_end, now, existing["id"]),
                        )
                        log_admin_action(conn, admin, "Extend Membership", "membership", mid, f"+{days} days (until {new_end})")
                    elif action == "renew":
                        plan_id = str(data.get("plan_id", existing["plan_id"])).strip()
                        if plan_id not in PLANS:
                            plan_id = existing["plan_id"]
                        cycle = "annual" if data.get("billing_cycle", existing["billing_cycle"]) == "annual" else "monthly"
                        plan = PLANS.get(plan_id, PLANS["performance"])
                        default_amt = float(plan["annual_price"] * 12 if cycle == "annual" else plan["monthly_price"])
                        try:
                            extra_amt = round(max(0.0, float(data.get("amount_paid", default_amt))), 2)
                        except (TypeError, ValueError):
                            extra_amt = default_amt
                        try:
                            cur_end = date.fromisoformat(str(existing["end_date"])[:10])
                        except ValueError:
                            cur_end = today_d
                        base_d = max(today_d, cur_end)
                        new_end = (base_d + timedelta(days=365 if cycle == "annual" else 30)).isoformat()
                        new_total = round(float(existing["amount_paid"] or 0) + extra_amt, 2)
                        conn.execute(
                            """
                            UPDATE memberships
                            SET plan_id = ?, billing_cycle = ?, amount_paid = ?, end_date = ?, status = 'active', updated_at = ?
                            WHERE id = ?
                            """,
                            (plan_id, cycle, new_total, new_end, now, existing["id"]),
                        )
                        if existing["user_id"]:
                            conn.execute(
                                "UPDATE users SET plan_id = ?, billing_cycle = ? WHERE id = ?",
                                (plan_id, cycle, existing["user_id"]),
                            )
                        log_admin_action(conn, admin, "Renew Membership", "membership", mid, f"{plan['name']} until {new_end}")
                    elif action in ("pause", "resume", "cancel"):
                        new_status = "paused" if action == "pause" else ("active" if action == "resume" else "cancelled")
                        conn.execute(
                            "UPDATE memberships SET status = ?, updated_at = ? WHERE id = ?",
                            (new_status, now, existing["id"]),
                        )
                        log_admin_action(conn, admin, f"{action.capitalize()} Membership", "membership", mid, f"Status -> {new_status}")
                    else:
                        customer_name = str(data.get("customer_name", existing["customer_name"])).strip() or existing["customer_name"]
                        email = str(data.get("email", existing["email"])).strip().lower() or existing["email"]
                        phone = str(data.get("phone", existing["phone"] or "")).strip()
                        plan_id = str(data.get("plan_id", existing["plan_id"])).strip()
                        if plan_id not in PLANS:
                            plan_id = existing["plan_id"]
                        cycle = "annual" if data.get("billing_cycle", existing["billing_cycle"]) == "annual" else "monthly"
                        start_s = str(data.get("start_date", existing["start_date"]))[:10] or existing["start_date"]
                        end_s = str(data.get("end_date", existing["end_date"]))[:10] or existing["end_date"]
                        new_status = str(data.get("status", existing["status"] or "active")).strip().lower()
                        if new_status not in ("active", "paused", "cancelled"):
                            new_status = existing["status"] or "active"
                        try:
                            amt = round(max(0.0, float(data.get("amount_paid", existing["amount_paid"]))), 2)
                        except (TypeError, ValueError):
                            amt = float(existing["amount_paid"] or 0)
                        conn.execute(
                            """
                            UPDATE memberships
                            SET customer_name = ?, phone = ?, email = ?, plan_id = ?, billing_cycle = ?,
                                amount_paid = ?, start_date = ?, end_date = ?, status = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (customer_name, phone, email, plan_id, cycle, amt, start_s, end_s, new_status, now, existing["id"]),
                        )
                        target_uid = existing["user_id"]
                        if not target_uid and email:
                            u_match = conn.execute("SELECT id FROM users WHERE LOWER(email) = ?", (email,)).fetchone()
                            if u_match:
                                target_uid = u_match["id"]
                        if target_uid:
                            conn.execute(
                                "UPDATE users SET full_name = ?, phone = ?, plan_id = ?, billing_cycle = ? WHERE id = ?",
                                (customer_name, phone, plan_id, cycle, target_uid),
                            )
                        plan_obj = PLANS.get(plan_id, PLANS["performance"])
                        log_admin_action(
                            conn, admin, "Edit Membership", "membership", mid,
                            f"{customer_name} -> {plan_obj['name']} ({cycle}, {new_status}, ends {end_s})",
                        )
                        bump_live_version()

                    conn.commit()
                    updated = conn.execute("SELECT * FROM memberships WHERE id = ?", (existing["id"],)).fetchone()
                    self.send_json(HTTPStatus.OK, {"membership": compute_membership_view(updated)})
                    return

                if path.startswith("/api/admin/demo-users/"):
                    did = path.split("/api/admin/demo-users/", 1)[1].strip()
                    existing = conn.execute("SELECT * FROM demo_users WHERE CAST(id AS TEXT) = ?", (did,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Demo user not found."})
                        return
                    new_status = str(data.get("status", existing["status"])).strip().lower()
                    if new_status not in ("active", "ended", "converted"):
                        new_status = existing["status"]
                    end_s = str(data.get("end_date", existing["end_date"]))[:10]
                    notes = str(data.get("notes", existing["notes"] or "")).strip()[:300]
                    conn.execute(
                        "UPDATE demo_users SET status = ?, end_date = ?, notes = ? WHERE id = ?",
                        (new_status, end_s, notes, existing["id"]),
                    )
                    log_admin_action(conn, admin, "Update Demo User", "demo_user", did, f"Status: {new_status}")
                    conn.commit()
                    updated = conn.execute("SELECT * FROM demo_users WHERE id = ?", (existing["id"],)).fetchone()
                    self.send_json(HTTPStatus.OK, {"demo_user": compute_demo_view(updated)})
                    return

                if path.startswith("/api/admin/members/"):
                    raw_mid = path.split("/api/admin/members/", 1)[1].strip("/")
                    try:
                        uid = int(raw_mid)
                    except ValueError:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid member ID."})
                        return
                    existing = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Member not found."})
                        return
                    action = str(data.get("action", "edit")).strip().lower()
                    if action == "block":
                        conn.execute("UPDATE users SET is_blocked = 1 WHERE id = ?", (uid,))
                        conn.execute("DELETE FROM sessions WHERE user_id = ?", (uid,))
                        log_admin_action(conn, admin, "Block Member", "user", str(uid), f"Blocked {existing['full_name']} ({existing['email']})")
                    elif action == "unblock":
                        conn.execute("UPDATE users SET is_blocked = 0 WHERE id = ?", (uid,))
                        log_admin_action(conn, admin, "Unblock Member", "user", str(uid), f"Unblocked {existing['full_name']} ({existing['email']})")
                    elif action == "reset_profile":
                        conn.execute(
                            """
                            UPDATE users
                            SET phone = '', avatar_color = '#212529', avatar_url = '', bio = '',
                                fitness_goal = 'General Health', experience_level = 'Beginner',
                                age = 26, gender = 'prefer_not', height_cm = 175, weight_kg = 75,
                                target_weight_kg = 72, emergency_contact = '', admin_notes = ''
                            WHERE id = ?
                            """,
                            (uid,),
                        )
                        log_admin_action(conn, admin, "Reset Member Profile", "user", str(uid), f"Reset profile fields for {existing['full_name']}")
                    else:
                        full_name = str(data.get("full_name", existing["full_name"])).strip()
                        if len(full_name) < 2:
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Full name must be at least 2 characters."})
                            return
                        email = str(data.get("email", existing["email"])).strip().lower()
                        if "@" not in email:
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Valid email is required."})
                            return
                        dup = conn.execute("SELECT id FROM users WHERE email = ? AND id != ?", (email, uid)).fetchone()
                        if dup:
                            self.send_json(HTTPStatus.CONFLICT, {"error": "Another member already uses that email."})
                            return
                        plan_id = str(data.get("plan_id", existing["plan_id"])).strip()
                        if plan_id not in PLANS:
                            plan_id = existing["plan_id"]
                        cycle = "annual" if data.get("billing_cycle", existing["billing_cycle"]) == "annual" else "monthly"
                        try:
                            age_v = max(12, min(100, int(data.get("age", existing["age"] or 26))))
                            height_v = max(80.0, min(260.0, float(data.get("height_cm", existing["height_cm"] or 175))))
                            weight_v = max(25.0, min(300.0, float(data.get("weight_kg", existing["weight_kg"] or 75))))
                            target_v = max(25.0, min(300.0, float(data.get("target_weight_kg", existing["target_weight_kg"] or 72))))
                        except (TypeError, ValueError):
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Numeric health fields must be valid numbers."})
                            return
                        avatar_url = str(data.get("avatar_url", existing["avatar_url"] or "")).strip()[:400]
                        if avatar_url and not (avatar_url.startswith("http://") or avatar_url.startswith("https://") or avatar_url.startswith("assets/")):
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Photo URL must start with http://, https://, or assets/."})
                            return
                        conn.execute(
                            """
                            UPDATE users
                            SET full_name = ?, email = ?, phone = ?, avatar_color = ?, avatar_url = ?,
                                fitness_goal = ?, experience_level = ?, age = ?, gender = ?,
                                height_cm = ?, weight_kg = ?, target_weight_kg = ?,
                                emergency_contact = ?, bio = ?, plan_id = ?, billing_cycle = ?, admin_notes = ?
                            WHERE id = ?
                            """,
                            (
                                full_name,
                                email,
                                str(data.get("phone", existing["phone"] or "")).strip()[:40],
                                str(data.get("avatar_color", existing["avatar_color"] or "#212529")).strip()[:20],
                                avatar_url,
                                str(data.get("fitness_goal", existing["fitness_goal"] or "Muscle Gain")).strip()[:80],
                                str(data.get("experience_level", existing["experience_level"] or "Intermediate")).strip()[:40],
                                age_v,
                                str(data.get("gender", existing["gender"] or "prefer_not")).strip()[:20],
                                height_v,
                                weight_v,
                                target_v,
                                str(data.get("emergency_contact", existing["emergency_contact"] or "")).strip()[:120],
                                str(data.get("bio", existing["bio"] or "")).strip()[:500],
                                plan_id,
                                cycle,
                                str(data.get("admin_notes", existing["admin_notes"] or "")).strip()[:600],
                                uid,
                            ),
                        )
                        if plan_id != existing["plan_id"] or cycle != existing["billing_cycle"]:
                            upsert_membership_for_user(conn, uid, is_switch=True)
                        log_admin_action(conn, admin, "Edit Member Profile", "user", str(uid), f"Updated {full_name} ({email})")
                    conn.commit()
                    detail = fetch_member_admin_detail(conn, uid)
                    self.send_json(HTTPStatus.OK, detail)
                    return

                if path == "/api/admin/website":
                    action = str(data.get("action", "save")).strip().lower()
                    is_auto = bool(data.get("live_auto"))
                    if action == "reset":
                        content = json.loads(json.dumps(DEFAULT_SITE_CONTENT))
                        conn.execute(
                            """
                            INSERT INTO site_settings (key, value_json, updated_at) VALUES ('website_content', ?, ?)
                            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
                            """,
                            (json.dumps(content), utc_now_iso()),
                        )
                        sync_runtime_plans_from_content(content)
                        log_admin_action(conn, admin, "Reset Website Content", "website", "website_content", "Reset live website text and theme to default")
                    else:
                        content = sanitize_site_content(data.get("content"))
                        conn.execute(
                            """
                            INSERT INTO site_settings (key, value_json, updated_at) VALUES ('website_content', ?, ?)
                            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
                            """,
                            (json.dumps(content), utc_now_iso()),
                        )
                        sync_runtime_plans_from_content(content)
                        should_log = True
                        if is_auto:
                            last_row = conn.execute(
                                "SELECT created_at FROM admin_activity_log WHERE admin_id = ? AND action = 'Auto-Update Website' ORDER BY id DESC LIMIT 1",
                                (admin["id"],),
                            ).fetchone()
                            if last_row:
                                try:
                                    last_dt = datetime.fromisoformat(str(last_row["created_at"]).replace("Z", "+00:00"))
                                    if (datetime.now(timezone.utc) - last_dt).total_seconds() < 20:
                                        should_log = False
                                except ValueError:
                                    pass
                        if should_log:
                            log_admin_action(
                                conn,
                                admin,
                                "Auto-Update Website" if is_auto else "Update Website Content",
                                "website",
                                "website_content",
                                f"Updated site content & theme ({content['theme']['font_choice']})",
                            )
                    conn.commit()
                    bump_live_version()
                    self.send_json(HTTPStatus.OK, {"content": content, "live_version": LIVE_DATA_VERSION})
                    return

                if path == "/api/admin/settings/business":
                    if admin["role"] != "owner":
                        self.send_json(HTTPStatus.FORBIDDEN, {"error": "Only the Owner admin can change settings."})
                        return
                    biz_name = str(data.get("name", "AKAI LIFT")).strip()[:90] or "AKAI LIFT"
                    address = str(data.get("address", "")).strip()[:180]
                    phone = str(data.get("phone", "")).strip()[:50]
                    email = str(data.get("email", "")).strip()[:90]
                    gst = str(data.get("gst_number", "")).strip()[:60]
                    try:
                        tax_pct = round(max(0.0, min(50.0, float(data.get("tax_percent", 0.0)))), 2)
                    except (TypeError, ValueError):
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Tax % must be a valid number."})
                        return
                    payload = {
                        "name": biz_name,
                        "address": address,
                        "phone": phone,
                        "email": email,
                        "gst_number": gst,
                        "tax_percent": tax_pct,
                    }
                    conn.execute(
                        """
                        INSERT INTO site_settings (key, value_json, updated_at) VALUES ('business_info', ?, ?)
                        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
                        """,
                        (json.dumps(payload), utc_now_iso()),
                    )
                    log_admin_action(conn, admin, "Update Business Settings", "settings", "business_info", f"{biz_name} (Tax {tax_pct}%)")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"business": payload})
                    return

                if path.startswith("/api/admin/settings/admins/"):
                    if admin["role"] != "owner":
                        self.send_json(HTTPStatus.FORBIDDEN, {"error": "Only the Owner admin can change admin accounts."})
                        return
                    raw_aid = path.split("/api/admin/settings/admins/", 1)[1].strip("/")
                    try:
                        aid = int(raw_aid)
                    except ValueError:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid admin ID."})
                        return
                    target = conn.execute("SELECT * FROM admins WHERE id = ?", (aid,)).fetchone()
                    if not target:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Admin account not found."})
                        return
                    new_role = "owner" if str(data.get("role", target["role"])).strip().lower() == "owner" else "staff"
                    new_active = 1 if data.get("is_active", bool(target["is_active"])) else 0
                    if aid == admin["id"] and (new_role != "owner" or not new_active):
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "You cannot deactivate or demote your own logged-in Owner account."})
                        return
                    conn.execute("UPDATE admins SET role = ?, is_active = ? WHERE id = ?", (new_role, new_active, aid))
                    if not new_active:
                        conn.execute("DELETE FROM admin_sessions WHERE admin_id = ?", (aid,))
                    log_admin_action(conn, admin, "Update Admin Account", "admin", str(aid), f"{target['email']} -> {new_role} ({'active' if new_active else 'inactive'})")
                    conn.commit()
                    updated = conn.execute("SELECT id, email, full_name, role, is_active, created_at FROM admins WHERE id = ?", (aid,)).fetchone()
                    out = dict(updated)
                    out["is_active"] = bool(out["is_active"])
                    self.send_json(HTTPStatus.OK, {"admin": out})
                    return

                if path == "/api/admin/settings/maintenance":
                    if admin["role"] != "owner":
                        self.send_json(HTTPStatus.FORBIDDEN, {"error": "Only the Owner admin can toggle maintenance mode."})
                        return
                    enabled = parse_bool(data.get("enabled", False), False)
                    save_maintenance_mode_config(enabled)
                    log_admin_action(
                        conn,
                        admin,
                        "Toggle Maintenance Mode",
                        "settings",
                        "maintenance_mode",
                        f"Turned website maintenance mode {'ON' if enabled else 'OFF'}",
                    )
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"maintenance_mode": enabled})
                    return

                if path.startswith("/api/admin/classes/"):
                    cid = path.split("/api/admin/classes/", 1)[1].strip("/")
                    existing = conn.execute("SELECT * FROM gym_classes WHERE id = ?", (cid,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Class not found."})
                        return
                    title = str(data.get("title", existing["title"])).strip()[:90]
                    category = str(data.get("category", existing["category"])).strip()[:40] or "Strength"
                    day_of_week = str(data.get("day_of_week", existing["day_of_week"])).strip()[:20] or "Monday"
                    time_slot = str(data.get("time_slot", existing["time_slot"])).strip()[:30] or "07:00 AM"
                    duration = str(data.get("duration", existing["duration"])).strip()[:24] or "50 min"
                    coach = str(data.get("coach", existing["coach"])).strip()[:60] or "Marcus Vance"
                    location = str(data.get("location", existing["location"])).strip()[:60] or "Main Floor"
                    try:
                        capacity = max(1, min(200, int(data.get("capacity", existing["capacity"]))))
                    except (TypeError, ValueError):
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Capacity must be a whole number."})
                        return
                    if len(title) < 2:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Class title is required."})
                        return
                    conn.execute(
                        """
                        UPDATE gym_classes
                        SET title = ?, category = ?, day_of_week = ?, time_slot = ?, duration = ?, coach = ?, capacity = ?, location = ?
                        WHERE id = ?
                        """,
                        (title, category, day_of_week, time_slot, duration, coach, capacity, location, cid),
                    )
                    log_admin_action(conn, admin, "Update Class", "class", cid, f"Updated {title} ({day_of_week} {time_slot})")
                    conn.commit()
                    bump_live_version()
                    self.send_json(HTTPStatus.OK, {"classes": fetch_admin_classes(conn)})
                    return

                if path.startswith("/api/admin/coupons/"):
                    code = path.split("/api/admin/coupons/", 1)[1].strip("/").upper()
                    existing = conn.execute("SELECT * FROM coupons WHERE code = ?", (code,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Coupon not found."})
                        return
                    title = str(data.get("title", existing["title"])).strip()[:80]
                    dtype = "flat" if str(data.get("discount_type", existing["discount_type"])).strip().lower() == "flat" else "percent"
                    cat_filter = str(data.get("category_filter", existing["category_filter"] or "")).strip()[:60]
                    is_active = 1 if data.get("is_active", bool(existing["is_active"])) else 0
                    try:
                        val = float(data.get("value", existing["value"]))
                        min_order = max(0.0, float(data.get("min_order", existing["min_order"]) or 0))
                    except (TypeError, ValueError):
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Discount value and minimum order must be numbers."})
                        return
                    if val <= 0 or (dtype == "percent" and val > 90):
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Percentage must be 1-90 or flat amount > 0."})
                        return
                    conn.execute(
                        """
                        UPDATE coupons
                        SET title = ?, discount_type = ?, value = ?, min_order = ?, category_filter = ?, is_active = ?
                        WHERE code = ?
                        """,
                        (title or existing["title"], dtype, val, min_order, cat_filter, is_active, code),
                    )
                    log_admin_action(conn, admin, "Update Promo Code", "coupon", code, f"Updated {code} ({'active' if is_active else 'paused'})")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"coupons": fetch_admin_coupons(conn)})
                    return

                if path.startswith("/api/admin/inquiries/"):
                    raw_id = path.split("/api/admin/inquiries/", 1)[1].strip("/")
                    try:
                        iid = int(raw_id)
                    except ValueError:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid inquiry ID."})
                        return
                    existing = conn.execute("SELECT * FROM inquiries WHERE id = ?", (iid,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Inquiry not found."})
                        return
                    new_status = str(data.get("status", "new")).strip().lower()
                    if new_status not in ("new", "contacted", "converted", "closed"):
                        new_status = "contacted"
                    admin_note = str(data.get("admin_note", "")).strip()[:400]
                    conn.execute("UPDATE inquiries SET status = ?, admin_note = ? WHERE id = ?", (new_status, admin_note, iid))
                    log_admin_action(conn, admin, "Update Inquiry", "inquiry", str(iid), f"{existing['name']} -> {new_status}")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"inquiries": fetch_admin_inquiries(conn)})
                    return

                if path.startswith("/api/admin/reviews/"):
                    raw_id = path.split("/api/admin/reviews/", 1)[1].strip("/")
                    try:
                        rid = int(raw_id)
                    except ValueError:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid review ID."})
                        return
                    existing = conn.execute("SELECT * FROM reviews WHERE id = ?", (rid,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Review not found."})
                        return
                    is_hidden = 1 if data.get("is_hidden", bool(existing["is_hidden"] if "is_hidden" in existing.keys() else 0)) else 0
                    admin_reply = str(data.get("admin_reply", existing["admin_reply"] if "admin_reply" in existing.keys() else "")).strip()[:400]
                    conn.execute("UPDATE reviews SET is_hidden = ?, admin_reply = ? WHERE id = ?", (is_hidden, admin_reply, rid))
                    log_admin_action(conn, admin, "Moderate Review", "review", str(rid), f"Review #{rid} -> {'hidden' if is_hidden else 'visible'}")
                    conn.commit()
                    bump_live_version()
                    self.send_json(HTTPStatus.OK, {"reviews": fetch_admin_reviews(conn)})
                    return

                if path.startswith("/api/admin/support/"):
                    t_code = path.split("/api/admin/support/", 1)[1].strip("/").upper()
                    existing = conn.execute("SELECT * FROM support_tickets WHERE ticket_code = ?", (t_code,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Support ticket not found."})
                        return
                    new_st = str(data.get("status", existing["status"])).strip()
                    if new_st not in ("Open", "In Progress", "Resolved", "Closed"):
                        new_st = "In Progress"
                    reply = str(data.get("admin_reply", existing["admin_reply"] or "")).strip()[:1000]
                    now = utc_now_iso()
                    conn.execute(
                        "UPDATE support_tickets SET status = ?, admin_reply = ?, updated_at = ? WHERE ticket_code = ?",
                        (new_st, reply, now, t_code),
                    )
                    log_admin_action(conn, admin, "Reply Support Ticket", "support", t_code, f"{t_code} -> {new_st}")
                    conn.commit()
                    bump_live_version()
                    self.send_json(HTTPStatus.OK, fetch_admin_support_tickets(conn))
                    return

                self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found."})
                return

            uid = self.get_auth_user_id(conn)
            if not uid:
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Authentication required."})
                return

            if path == "/api/profile":
                target_u = conn.execute("SELECT email FROM users WHERE id = ?", (uid,)).fetchone()
                if target_u and str(target_u["email"] or "").strip().lower() == "demo@akailift.fit":
                    self.send_json(
                        HTTPStatus.FORBIDDEN,
                        {"error": "Profile and account changes are disabled for the shared demo account. Sign up for your own account to edit details."},
                    )
                    return
                allowed_fields = {
                    "full_name": str,
                    "phone": str,
                    "avatar_color": str,
                    "bio": str,
                    "fitness_goal": str,
                    "experience_level": str,
                    "gender": str,
                    "emergency_contact": str,
                    "age": int,
                    "height_cm": float,
                    "weight_kg": float,
                    "target_weight_kg": float,
                }
                updates = []
                values = []
                for field, caster in allowed_fields.items():
                    if field in data and data[field] is not None and data[field] != "":
                        try:
                            val = caster(data[field])
                            if isinstance(val, str):
                                val = val.strip()
                            updates.append(f"{field} = ?")
                            values.append(val)
                        except (TypeError, ValueError):
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": f"Invalid value for {field}."})
                            return
                if updates:
                    values.append(uid)
                    conn.execute(f"UPDATE users SET {', '.join(updates)} WHERE id = ?", values)
                self.send_json(HTTPStatus.OK, fetch_user_bundle(conn, uid))
                return

            if path == "/api/membership":
                self.send_json(
                    HTTPStatus.PAYMENT_REQUIRED,
                    {"error": "Payment is required to purchase or switch membership plans. Complete checkout first."},
                )
                return

        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found."})

    def do_DELETE(self) -> None:
        self._run_guarded(self._handle_delete)

    def _handle_delete(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if not path.startswith("/api/"):
            self.send_error(HTTPStatus.METHOD_NOT_ALLOWED)
            return

        with get_db() as conn:
            if path.startswith("/api/admin/"):
                admin = self.require_admin(conn, owner_only=True, check_csrf=True)
                if not admin:
                    return
                if path.startswith("/api/admin/products/"):
                    pid = path.split("/api/admin/products/", 1)[1].strip()
                    existing = conn.execute("SELECT name FROM products WHERE id = ?", (pid,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Product not found."})
                        return
                    conn.execute("DELETE FROM products WHERE id = ?", (pid,))
                    log_admin_action(conn, admin, "Delete Product", "product", pid, f"Deleted {existing['name']}")
                    conn.commit()
                    bump_live_version()
                    self.send_json(HTTPStatus.OK, {"ok": True, "live_version": LIVE_DATA_VERSION})
                    return
                if path.startswith("/api/admin/memberships/"):
                    mid = path.split("/api/admin/memberships/", 1)[1].strip()
                    existing = conn.execute("SELECT customer_name FROM memberships WHERE CAST(id AS TEXT) = ?", (mid,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Membership record not found."})
                        return
                    conn.execute("DELETE FROM memberships WHERE CAST(id AS TEXT) = ?", (mid,))
                    log_admin_action(conn, admin, "Delete Membership", "membership", mid, f"Deleted {existing['customer_name']}")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"ok": True})
                    return
                if path.startswith("/api/admin/demo-users/"):
                    did = path.split("/api/admin/demo-users/", 1)[1].strip()
                    existing = conn.execute("SELECT name FROM demo_users WHERE CAST(id AS TEXT) = ?", (did,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Demo user not found."})
                        return
                    conn.execute("DELETE FROM demo_users WHERE CAST(id AS TEXT) = ?", (did,))
                    log_admin_action(conn, admin, "Delete Demo User", "demo_user", did, f"Deleted {existing['name']}")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"ok": True})
                    return
                if path.startswith("/api/admin/members/") and "/favorites/" in path:
                    left, pid = path.split("/favorites/", 1)
                    raw_mid = left.split("/api/admin/members/", 1)[1].strip("/")
                    try:
                        uid = int(raw_mid)
                    except ValueError:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid member ID."})
                        return
                    conn.execute("DELETE FROM favorites WHERE user_id = ? AND product_id = ?", (uid, pid.strip()))
                    log_admin_action(conn, admin, "Delete User Favorite", "favorite", f"{uid}:{pid.strip()}", f"Removed {pid.strip()}")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"ok": True, "favorites": fetch_user_favorites(conn, uid)})
                    return
                if path.startswith("/api/admin/settings/admins/"):
                    raw_aid = path.split("/api/admin/settings/admins/", 1)[1].strip("/")
                    try:
                        aid = int(raw_aid)
                    except ValueError:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid admin ID."})
                        return
                    if aid == admin["id"]:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "You cannot delete your own logged-in Owner account."})
                        return
                    target = conn.execute("SELECT email, role FROM admins WHERE id = ?", (aid,)).fetchone()
                    if not target:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Admin account not found."})
                        return
                    if target["role"] == "owner":
                        owner_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM admins WHERE role = 'owner'").fetchone()["cnt"]
                        if owner_cnt <= 1:
                            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "At least one Owner account must remain."})
                            return
                    conn.execute("DELETE FROM admins WHERE id = ?", (aid,))
                    log_admin_action(conn, admin, "Delete Admin Account", "admin", str(aid), f"Removed {target['email']}")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"ok": True})
                    return
                if path.startswith("/api/admin/classes/"):
                    cid = path.split("/api/admin/classes/", 1)[1].strip("/")
                    existing = conn.execute("SELECT title FROM gym_classes WHERE id = ?", (cid,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Class not found."})
                        return
                    conn.execute("DELETE FROM gym_classes WHERE id = ?", (cid,))
                    log_admin_action(conn, admin, "Delete Class", "class", cid, f"Deleted {existing['title']}")
                    conn.commit()
                    bump_live_version()
                    self.send_json(HTTPStatus.OK, {"ok": True})
                    return
                if path.startswith("/api/admin/bookings/"):
                    raw_bid = path.split("/api/admin/bookings/", 1)[1].strip("/")
                    try:
                        bid = int(raw_bid)
                    except ValueError:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid booking ID."})
                        return
                    conn.execute("DELETE FROM bookings WHERE id = ?", (bid,))
                    log_admin_action(conn, admin, "Cancel Class Booking", "booking", str(bid), f"Removed class booking #{bid}")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"ok": True})
                    return
                if path.startswith("/api/admin/coupons/"):
                    code = path.split("/api/admin/coupons/", 1)[1].strip("/").upper()
                    existing = conn.execute("SELECT code FROM coupons WHERE code = ?", (code,)).fetchone()
                    if not existing:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Promo code not found."})
                        return
                    conn.execute("DELETE FROM coupons WHERE code = ?", (code,))
                    log_admin_action(conn, admin, "Delete Promo Code", "coupon", code, f"Deleted {code}")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"ok": True})
                    return
                if path.startswith("/api/admin/inquiries/"):
                    raw_id = path.split("/api/admin/inquiries/", 1)[1].strip("/")
                    try:
                        iid = int(raw_id)
                    except ValueError:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid inquiry ID."})
                        return
                    conn.execute("DELETE FROM inquiries WHERE id = ?", (iid,))
                    log_admin_action(conn, admin, "Delete Inquiry", "inquiry", str(iid), f"Deleted inquiry #{iid}")
                    conn.commit()
                    self.send_json(HTTPStatus.OK, {"ok": True})
                    return
                if path.startswith("/api/admin/reviews/"):
                    raw_id = path.split("/api/admin/reviews/", 1)[1].strip("/")
                    try:
                        rid = int(raw_id)
                    except ValueError:
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid review ID."})
                        return
                    conn.execute("DELETE FROM reviews WHERE id = ?", (rid,))
                    log_admin_action(conn, admin, "Delete Review", "review", str(rid), f"Deleted review #{rid}")
                    conn.commit()
                    bump_live_version()
                    self.send_json(HTTPStatus.OK, {"ok": True})
                    return
                self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found."})
                return

            uid = self.get_auth_user_id(conn)
            if not uid:
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Authentication required."})
                return

            if path.startswith("/api/favorites/"):
                pid = path.split("/api/favorites/", 1)[1].strip("/")
                conn.execute("DELETE FROM favorites WHERE user_id = ? AND product_id = ?", (uid, pid))
                conn.commit()
                self.send_json(HTTPStatus.OK, fetch_user_bundle(conn, uid))
                return

            if path.startswith("/api/bookings/"):
                class_or_booking = path.split("/api/bookings/", 1)[1].strip()
                conn.execute(
                    "DELETE FROM bookings WHERE user_id = ? AND (class_id = ? OR CAST(id AS TEXT) = ?)",
                    (uid, class_or_booking, class_or_booking),
                )
                self.send_json(HTTPStatus.OK, fetch_user_bundle(conn, uid))
                return

            if path.startswith("/api/workouts/"):
                wid = path.split("/api/workouts/", 1)[1].strip()
                conn.execute("DELETE FROM workouts WHERE user_id = ? AND CAST(id AS TEXT) = ?", (uid, wid))
                self.send_json(HTTPStatus.OK, fetch_user_bundle(conn, uid))
                return

        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found."})

    def serve_static(self, raw_path: str) -> None:
        clean = urllib.parse.unquote(raw_path.split("?", 1)[0])
        if "\x00" in clean or "\\" in clean:
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        if clean == "/":
            clean = "/index.html"
        elif clean in ("/admin", "/admin/"):
            clean = "/admin.html"
        rel = clean.lstrip("/")
        parts = Path(rel).parts

        # Deny by default: must be an allowed top-level page or live inside an allowed folder.
        is_public_page = len(parts) == 1 and parts[0] in PUBLIC_PAGES
        is_public_asset = len(parts) > 1 and parts[0] in PUBLIC_DIRS
        has_hidden_part = any(part.startswith(".") or part == ".." for part in parts)
        if not parts or has_hidden_part or not (is_public_page or is_public_asset):
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return

        # Resolve symlinks / ".." and make sure we are still inside the project folder.
        target = (BASE_DIR / rel).resolve()
        if not target.is_relative_to(BASE_DIR) or target.suffix.lower() not in PUBLIC_EXTENSIONS:
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        if not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return

        ctype, _ = mimetypes.guess_type(str(target))
        if target.suffix.lower() == ".webmanifest":
            ctype = "application/manifest+json; charset=utf-8"
        elif not ctype:
            ctype = "application/octet-stream"
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_security_headers(is_html=(target.suffix.lower() == ".html"))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class FastThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> None:
    if os.environ.get("RENDER") and not os.environ.get("IRONFORGE_ADMIN_PASSWORD", "").strip():
        sys.stderr.write("ERROR: IRONFORGE_ADMIN_PASSWORD environment variable is required when RENDER is set.\n")
        sys.exit(1)
    init_db()
    server = FastThreadingHTTPServer((HOST, PORT), GymHandler)
    lan_ip = get_lan_ip()
    print(f"AKAI LIFT server running at http://127.0.0.1:{PORT}/")
    print(f"Admin App (PC):    http://127.0.0.1:{PORT}/admin")
    if HOST in ("0.0.0.0", "::") and lan_ip != "127.0.0.1":
        print(f"Admin App (Phone): http://{lan_ip}:{PORT}/admin")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
