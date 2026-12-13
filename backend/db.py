"""SQLite persistence layer for HDB BTO Flat Tracker."""

from __future__ import annotations

from contextlib import contextmanager
import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

DEFAULT_SETTINGS = {
    "onboarding_completed": "false",
    "active_project": "woodgrove_acres",
    "active_flat_type": "5-Room",
    "auto_sync_minutes": "30",
    "browser_push_enabled": "true",
    "theme": "light",
}


def utc_now_iso() -> str:
    """Return current local/offset-aware ISO timestamp rounded to seconds."""
    return datetime.now().astimezone().isoformat(timespec="seconds")


class Database:
    """Thread-safe SQLite store managing units, snapshots, shortlists, rules, and events."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=30, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS units (
                    project_id TEXT NOT NULL,
                    flat_type TEXT NOT NULL,
                    unit_id TEXT NOT NULL,
                    block TEXT NOT NULL,
                    stack TEXT NOT NULL,
                    floor TEXT NOT NULL,
                    floor_num INTEGER NOT NULL,
                    price INTEGER NOT NULL,
                    taken INTEGER NOT NULL,
                    first_seen_taken_at TEXT,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (project_id, flat_type, unit_id)
                );

                CREATE TABLE IF NOT EXISTS snapshots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT NOT NULL,
                    flat_type TEXT NOT NULL,
                    synced_at TEXT NOT NULL,
                    sheet_updated_at TEXT,
                    total_units INTEGER NOT NULL,
                    available_units INTEGER NOT NULL,
                    taken_units INTEGER NOT NULL,
                    blocks_json TEXT NOT NULL,
                    floors_json TEXT NOT NULL,
                    status TEXT NOT NULL,
                    error_msg TEXT
                );

                CREATE TABLE IF NOT EXISTS shortlist (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT NOT NULL,
                    flat_type TEXT NOT NULL,
                    unit_id TEXT NOT NULL,
                    rank_order INTEGER NOT NULL,
                    note TEXT NOT NULL DEFAULT '',
                    added_at TEXT NOT NULL,
                    UNIQUE (project_id, flat_type, unit_id)
                );

                CREATE TABLE IF NOT EXISTS alert_rules (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    flat_type TEXT NOT NULL,
                    rule_type TEXT NOT NULL,
                    label TEXT NOT NULL,
                    block_filter TEXT NOT NULL DEFAULT 'ANY',
                    floor_band TEXT NOT NULL DEFAULT 'ANY',
                    is_default INTEGER NOT NULL DEFAULT 0,
                    is_preset INTEGER NOT NULL DEFAULT 0,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT NOT NULL,
                    flat_type TEXT NOT NULL,
                    unit_id TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    detected_at TEXT NOT NULL,
                    source TEXT NOT NULL,
                    is_shortlist INTEGER NOT NULL DEFAULT 0,
                    matched_rules_json TEXT NOT NULL DEFAULT '[]',
                    is_simulated INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS simulated_taken (
                    project_id TEXT NOT NULL,
                    flat_type TEXT NOT NULL,
                    unit_id TEXT NOT NULL,
                    simulated_at TEXT NOT NULL,
                    PRIMARY KEY (project_id, flat_type, unit_id)
                );
                """
            )
            for k, v in DEFAULT_SETTINGS.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (k, v)
                )

    def ensure_default_rules(self, project_id: str, flat_type: str) -> None:
        """Seed default & preset alert rules for a (project_id, flat_type) pair if absent."""
        now = utc_now_iso()
        presets = [
            (
                f"{project_id}:{flat_type}:shortlist_taken",
                "shortlist_taken",
                "Any unit on my shortlist is taken",
                "ANY",
                "ANY",
                1,
                1,
                1,
            ),
            (
                f"{project_id}:{flat_type}:any_taken",
                "any_taken",
                "Any unit in this flat type is taken",
                "ANY",
                "ANY",
                0,
                1,
                0,
            ),
            (
                f"{project_id}:{flat_type}:high_floor_taken",
                "high_floor_taken",
                "Any high-floor unit (#15–#19) is taken",
                "ANY",
                "HIGH",
                0,
                1,
                0,
            ),
        ]
        with self._lock, self._connect() as conn:
            for rid, rtype, label, blk, band, is_def, is_pre, enabled in presets:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO alert_rules
                    (id, project_id, flat_type, rule_type, label, block_filter, floor_band, is_default, is_preset, enabled, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (rid, project_id, flat_type, rtype, label, blk, band, is_def, is_pre, enabled, now),
                )

    # ------------------------------------------------------------------
    # Settings
    # ------------------------------------------------------------------
    def get_settings(self) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        raw = dict(DEFAULT_SETTINGS)
        for row in rows:
            raw[row["key"]] = row["value"]
        return {
            "onboarding_completed": raw["onboarding_completed"] == "true",
            "active_project": raw["active_project"],
            "active_flat_type": raw["active_flat_type"],
            "auto_sync_minutes": raw["auto_sync_minutes"],
            "browser_push_enabled": raw["browser_push_enabled"] == "true",
            "theme": raw["theme"] if raw["theme"] in ("light", "dark") else "light",
        }

    def update_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            for k, v in updates.items():
                if k not in DEFAULT_SETTINGS:
                    continue
                if isinstance(v, bool):
                    val_str = "true" if v else "false"
                else:
                    val_str = str(v)
                conn.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (k, val_str),
                )
        return self.get_settings()

    # ------------------------------------------------------------------
    # Units & Snapshots
    # ------------------------------------------------------------------
    def get_raw_units_map(self, project_id: str, flat_type: str) -> dict[str, dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM units WHERE project_id=? AND flat_type=?",
                (project_id, flat_type),
            ).fetchall()
        return {r["unit_id"]: dict(r) for r in rows}

    def get_effective_units(self, project_id: str, flat_type: str) -> list[dict[str, Any]]:
        """Return all units merged with active simulated_taken overlays."""
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT u.*,
                       CASE WHEN s.unit_id IS NOT NULL THEN 1 ELSE 0 END AS is_simulated,
                       s.simulated_at
                FROM units u
                LEFT JOIN simulated_taken s
                  ON s.project_id = u.project_id
                 AND s.flat_type = u.flat_type
                 AND s.unit_id = u.unit_id
                WHERE u.project_id = ? AND u.flat_type = ?
                ORDER BY u.floor_num DESC, u.block ASC, u.stack ASC
                """,
                (project_id, flat_type),
            ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["real_taken"] = bool(d["taken"])
            d["is_simulated"] = bool(d["is_simulated"])
            d["taken"] = bool(d["taken"]) or d["is_simulated"]
            out.append(d)
        return out

    def upsert_units(self, project_id: str, flat_type: str, unit_rows: list[dict[str, Any]]) -> None:
        with self._lock, self._connect() as conn:
            conn.executemany(
                """
                INSERT INTO units
                (project_id, flat_type, unit_id, block, stack, floor, floor_num, price, taken, first_seen_taken_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(project_id, flat_type, unit_id) DO UPDATE SET
                    price = excluded.price,
                    taken = excluded.taken,
                    first_seen_taken_at = COALESCE(units.first_seen_taken_at, excluded.first_seen_taken_at),
                    updated_at = excluded.updated_at
                """,
                [
                    (
                        project_id,
                        flat_type,
                        u["unit_id"],
                        u["block"],
                        u["stack"],
                        u["floor"],
                        u["floor_num"],
                        u["price"],
                        1 if u["taken"] else 0,
                        u.get("first_seen_taken_at"),
                        u["updated_at"],
                    )
                    for u in unit_rows
                ],
            )

    def add_snapshot(
        self,
        project_id: str,
        flat_type: str,
        synced_at: str,
        sheet_updated_at: str,
        total_units: int,
        available_units: int,
        taken_units: int,
        blocks: list[dict[str, Any]],
        floors: list[str],
        status: str = "ok",
        error_msg: str | None = None,
    ) -> int:
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO snapshots
                (project_id, flat_type, synced_at, sheet_updated_at, total_units, available_units, taken_units, blocks_json, floors_json, status, error_msg)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    project_id,
                    flat_type,
                    synced_at,
                    sheet_updated_at,
                    total_units,
                    available_units,
                    taken_units,
                    json.dumps(blocks),
                    json.dumps(floors),
                    status,
                    error_msg,
                ),
            )
            return int(cur.lastrowid)

    def get_latest_snapshot(self, project_id: str, flat_type: str, ok_only: bool = True) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            if ok_only:
                row = conn.execute(
                    "SELECT * FROM snapshots WHERE project_id=? AND flat_type=? AND status='ok' ORDER BY id DESC LIMIT 1",
                    (project_id, flat_type),
                ).fetchone()
            else:
                row = conn.execute(
                    "SELECT * FROM snapshots WHERE project_id=? AND flat_type=? ORDER BY id DESC LIMIT 1",
                    (project_id, flat_type),
                ).fetchone()
        if not row:
            return None
        d = dict(row)
        d["blocks"] = json.loads(d.pop("blocks_json") or "[]")
        d["floors"] = json.loads(d.pop("floors_json") or "[]")
        return d

    def get_snapshot_history(self, project_id: str, flat_type: str, limit: int = 30) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, synced_at, sheet_updated_at, total_units, available_units, taken_units, status, error_msg
                FROM snapshots
                WHERE project_id=? AND flat_type=? AND status='ok'
                ORDER BY id DESC LIMIT ?
                """,
                (project_id, flat_type, limit),
            ).fetchall()
        return [dict(r) for r in reversed(rows)]

    # ------------------------------------------------------------------
    # Shortlist (Separate per project_id + flat_type)
    # ------------------------------------------------------------------
    def get_shortlist(self, project_id: str, flat_type: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT unit_id, rank_order, note, added_at
                FROM shortlist
                WHERE project_id=? AND flat_type=?
                ORDER BY rank_order ASC, id ASC
                """,
                (project_id, flat_type),
            ).fetchall()
        return [dict(r) for r in rows]

    def toggle_shortlist(self, project_id: str, flat_type: str, unit_id: str) -> tuple[bool, list[dict[str, Any]]]:
        with self._lock, self._connect() as conn:
            existing = conn.execute(
                "SELECT id FROM shortlist WHERE project_id=? AND flat_type=? AND unit_id=?",
                (project_id, flat_type, unit_id),
            ).fetchone()
            if existing:
                conn.execute("DELETE FROM shortlist WHERE id=?", (existing["id"],))
                self._renumber_shortlist_conn(conn, project_id, flat_type)
                added = False
            else:
                max_row = conn.execute(
                    "SELECT COALESCE(MAX(rank_order), 0) AS m FROM shortlist WHERE project_id=? AND flat_type=?",
                    (project_id, flat_type),
                ).fetchone()
                next_rank = int(max_row["m"]) + 1
                conn.execute(
                    """
                    INSERT INTO shortlist (project_id, flat_type, unit_id, rank_order, note, added_at)
                    VALUES (?, ?, ?, ?, '', ?)
                    """,
                    (project_id, flat_type, unit_id, next_rank, utc_now_iso()),
                )
                added = True
        return added, self.get_shortlist(project_id, flat_type)

    def _renumber_shortlist_conn(self, conn: sqlite3.Connection, project_id: str, flat_type: str) -> None:
        rows = conn.execute(
            "SELECT id FROM shortlist WHERE project_id=? AND flat_type=? ORDER BY rank_order ASC, id ASC",
            (project_id, flat_type),
        ).fetchall()
        for idx, r in enumerate(rows, start=1):
            conn.execute("UPDATE shortlist SET rank_order=? WHERE id=?", (idx, r["id"]))

    def reorder_shortlist(
        self,
        project_id: str,
        flat_type: str,
        unit_id: str | None = None,
        direction: str | None = None,
        unit_ids: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT id, unit_id FROM shortlist WHERE project_id=? AND flat_type=? ORDER BY rank_order ASC, id ASC",
                (project_id, flat_type),
            ).fetchall()
            current_order = [r["unit_id"] for r in rows]

            if unit_ids is not None:
                valid = [uid for uid in unit_ids if uid in current_order]
                for uid in current_order:
                    if uid not in valid:
                        valid.append(uid)
                new_order = valid
            elif unit_id and direction in ("up", "down") and unit_id in current_order:
                idx = current_order.index(unit_id)
                target = idx - 1 if direction == "up" else idx + 1
                new_order = list(current_order)
                if 0 <= target < len(new_order):
                    new_order[idx], new_order[target] = new_order[target], new_order[idx]
            else:
                new_order = current_order

            for rank, uid in enumerate(new_order, start=1):
                conn.execute(
                    "UPDATE shortlist SET rank_order=? WHERE project_id=? AND flat_type=? AND unit_id=?",
                    (rank, project_id, flat_type, uid),
                )
        return self.get_shortlist(project_id, flat_type)

    def update_shortlist_note(self, project_id: str, flat_type: str, unit_id: str, note: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE shortlist SET note=? WHERE project_id=? AND flat_type=? AND unit_id=?",
                (note, project_id, flat_type, unit_id),
            )
        return self.get_shortlist(project_id, flat_type)

    # ------------------------------------------------------------------
    # Alert Rules
    # ------------------------------------------------------------------
    def get_rules(self, project_id: str, flat_type: str) -> list[dict[str, Any]]:
        self.ensure_default_rules(project_id, flat_type)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM alert_rules
                WHERE project_id=? AND flat_type=?
                ORDER BY is_default DESC, is_preset DESC, created_at ASC
                """,
                (project_id, flat_type),
            ).fetchall()
        return [
            {
                **dict(r),
                "is_default": bool(r["is_default"]),
                "is_preset": bool(r["is_preset"]),
                "enabled": bool(r["enabled"]),
            }
            for r in rows
        ]

    def create_custom_rule(
        self, project_id: str, flat_type: str, block_filter: str, floor_band: str
    ) -> dict[str, Any]:
        blk_norm = (block_filter or "ANY").upper()
        band_norm = (floor_band or "ANY").upper()
        blk_label = "any block" if blk_norm == "ANY" else f"Block {blk_norm}"
        band_map = {
            "ANY": "any floor",
            "HIGH": "high floors (#15–#19)",
            "MID": "mid floors (#09–#14)",
            "LOW": "low floors (#02–#08)",
        }
        band_label = band_map.get(band_norm, "any floor")
        label = f"Any unit in {blk_label} on {band_label} is taken"
        rid = f"custom-{uuid.uuid4().hex[:10]}"
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO alert_rules
                (id, project_id, flat_type, rule_type, label, block_filter, floor_band, is_default, is_preset, enabled, created_at)
                VALUES (?, ?, ?, 'custom', ?, ?, ?, 0, 0, 1, ?)
                """,
                (rid, project_id, flat_type, label, blk_norm, band_norm, now),
            )
            row = conn.execute("SELECT * FROM alert_rules WHERE id=?", (rid,)).fetchone()
        return {**dict(row), "is_default": False, "is_preset": False, "enabled": True}

    def toggle_rule(self, rule_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM alert_rules WHERE id=?", (rule_id,)).fetchone()
            if not row:
                return None
            new_val = 0 if row["enabled"] else 1
            conn.execute("UPDATE alert_rules SET enabled=? WHERE id=?", (new_val, rule_id))
            updated = conn.execute("SELECT * FROM alert_rules WHERE id=?", (rule_id,)).fetchone()
        return {
            **dict(updated),
            "is_default": bool(updated["is_default"]),
            "is_preset": bool(updated["is_preset"]),
            "enabled": bool(updated["enabled"]),
        }

    def delete_rule(self, rule_id: str) -> bool:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT is_preset FROM alert_rules WHERE id=?", (rule_id,)).fetchone()
            if not row or row["is_preset"]:
                return False
            conn.execute("DELETE FROM alert_rules WHERE id=?", (rule_id,))
            return True

    # ------------------------------------------------------------------
    # Events & Simulations
    # ------------------------------------------------------------------
    def add_event(
        self,
        project_id: str,
        flat_type: str,
        unit_id: str,
        event_type: str,
        detected_at: str,
        source: str,
        is_shortlist: bool,
        matched_rules: list[str],
        is_simulated: bool = False,
    ) -> int:
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO events
                (project_id, flat_type, unit_id, event_type, detected_at, source, is_shortlist, matched_rules_json, is_simulated)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    project_id,
                    flat_type,
                    unit_id,
                    event_type,
                    detected_at,
                    source,
                    1 if is_shortlist else 0,
                    json.dumps(matched_rules),
                    1 if is_simulated else 0,
                ),
            )
            return int(cur.lastrowid)

    def get_events(self, project_id: str, flat_type: str, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM events
                WHERE project_id=? AND flat_type=?
                ORDER BY id DESC LIMIT ?
                """,
                (project_id, flat_type, limit),
            ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["is_shortlist"] = bool(d["is_shortlist"])
            d["is_simulated"] = bool(d["is_simulated"])
            d["matched_rules"] = json.loads(d.pop("matched_rules_json") or "[]")
            out.append(d)
        return out

    def add_simulated_taken(self, project_id: str, flat_type: str, unit_id: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO simulated_taken (project_id, flat_type, unit_id, simulated_at) VALUES (?, ?, ?, ?)",
                (project_id, flat_type, unit_id, utc_now_iso()),
            )

    def reset_simulation(self, project_id: str, flat_type: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "DELETE FROM simulated_taken WHERE project_id=? AND flat_type=?",
                (project_id, flat_type),
            )
            conn.execute(
                "DELETE FROM events WHERE project_id=? AND flat_type=? AND is_simulated=1",
                (project_id, flat_type),
            )

    def has_simulated(self, project_id: str, flat_type: str) -> bool:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS c FROM simulated_taken WHERE project_id=? AND flat_type=?",
                (project_id, flat_type),
            ).fetchone()
        return int(row["c"]) > 0
