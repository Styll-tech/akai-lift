#!/usr/bin/env python3
"""
Set or rotate the Owner admin password in gym_data.db (matched by role='owner')
and invalidate all existing admin sessions.
"""

import getpass
import os
import sys

from server import get_db, hash_password, init_db, utc_now_iso

MIN_LEN = 12


def main() -> int:
    try:
        pw1 = getpass.getpass(f"Enter new Owner admin password (min {MIN_LEN} chars): ")
    except (EOFError, KeyboardInterrupt):
        print("\nCancelled.")
        return 1

    if len(pw1) < MIN_LEN:
        print(f"Error: Password must be at least {MIN_LEN} characters long.", file=sys.stderr)
        return 1

    try:
        pw2 = getpass.getpass("Confirm new Owner admin password: ")
    except (EOFError, KeyboardInterrupt):
        print("\nCancelled.")
        return 1

    if pw1 != pw2:
        print("Error: Passwords do not match.", file=sys.stderr)
        return 1

    init_db()
    pw_hash = hash_password(pw1)
    now = utc_now_iso()

    with get_db() as conn:
        row = conn.execute(
            "SELECT id, email FROM admins WHERE LOWER(role) = 'owner' ORDER BY id ASC LIMIT 1"
        ).fetchone()
        if row:
            admin_id = row["id"]
            owner_email = row["email"]
            conn.execute(
                "UPDATE admins SET password_hash = ?, is_active = 1 WHERE id = ?",
                (pw_hash, admin_id),
            )
            conn.execute("DELETE FROM admin_sessions WHERE admin_id = ?", (admin_id,))
        else:
            owner_email = os.environ.get("IRONFORGE_ADMIN_EMAIL", "admin@akailift.fit").strip().lower()
            cur = conn.execute(
                """
                INSERT INTO admins (email, full_name, password_hash, role, is_active, created_at)
                VALUES (?, ?, ?, 'owner', 1, ?)
                """,
                (owner_email, "Club Owner", pw_hash, now),
            )
            admin_id = cur.lastrowid
            conn.execute("DELETE FROM admin_sessions")
        conn.commit()

    print(f"Updated password for Owner account ({owner_email}) and ended all old admin sessions.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
