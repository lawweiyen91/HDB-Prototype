"""Sync orchestrator, snapshot diffing, background auto-sync worker, and test simulations."""

from __future__ import annotations

import threading
import time
from datetime import datetime
from typing import Any

from .adapters import get_adapter
from .alert_engine import build_notification_payload, evaluate_unit_taken
from .db import Database, utc_now_iso


class SyncService:
    """Coordinates live sheet syncing, snapshot history, alert evaluation, and simulations."""

    def __init__(self, db: Database, projects_config: dict[str, Any]) -> None:
        self.db = db
        self.projects_config = projects_config
        self._sync_lock = threading.Lock()

    def get_project(self, project_id: str) -> dict[str, Any]:
        proj = self.projects_config.get("projects", {}).get(project_id)
        if not proj:
            raise ValueError(f"Unknown project: {project_id}")
        return proj

    def get_flat_type_config(self, project_id: str, flat_type: str) -> dict[str, Any]:
        proj = self.get_project(project_id)
        ft_cfg = proj.get("flat_types", {}).get(flat_type)
        if not ft_cfg:
            raise ValueError(f"Unknown flat type '{flat_type}' for project '{project_id}'")
        return ft_cfg

    def _compute_best_available_pick(
        self, project_id: str, flat_type: str
    ) -> dict[str, Any] | None:
        shortlist = self.db.get_shortlist(project_id, flat_type)
        eff_units = {u["unit_id"]: u for u in self.db.get_effective_units(project_id, flat_type)}
        for idx, item in enumerate(shortlist, start=1):
            unit = eff_units.get(item["unit_id"])
            if unit and not unit["taken"]:
                return {"rank": idx, "unit": unit, "note": item["note"]}
        return None

    def sync_flat_type(
        self, project_id: str, flat_type: str, source: str = "manual"
    ) -> dict[str, Any]:
        """Fetch latest data for (project_id, flat_type), diff changes, and trigger alerts."""
        proj = self.get_project(project_id)
        ft_cfg = self.get_flat_type_config(project_id, flat_type)
        if not ft_cfg.get("enabled"):
            raise ValueError(f"Flat type '{flat_type}' is not linked to a live source yet")

        adapter = get_adapter(ft_cfg["adapter"])
        now_iso = utc_now_iso()

        with self._sync_lock:
            self.db.ensure_default_rules(project_id, flat_type)
            prev_units = self.db.get_raw_units_map(project_id, flat_type)
            is_first_baseline = len(prev_units) == 0

            try:
                payload = adapter.fetch(ft_cfg)
            except Exception as exc:
                self.db.add_snapshot(
                    project_id=project_id,
                    flat_type=flat_type,
                    synced_at=now_iso,
                    sheet_updated_at="",
                    total_units=len(prev_units),
                    available_units=sum(1 for u in prev_units.values() if not u["taken"]),
                    taken_units=sum(1 for u in prev_units.values() if u["taken"]),
                    blocks=[],
                    floors=[],
                    status="error",
                    error_msg=str(exc),
                )
                return {
                    "ok": False,
                    "error": str(exc),
                    "synced_at": now_iso,
                    "newly_taken": [],
                    "triggered_alerts": [],
                }

            parsed_units = payload["units"]
            shortlist = self.db.get_shortlist(project_id, flat_type)
            rank_map = {item["unit_id"]: idx for idx, item in enumerate(shortlist, start=1)}
            rules = self.db.get_rules(project_id, flat_type)

            upsert_rows = []
            newly_taken_entries: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []

            for u in parsed_units:
                prev = prev_units.get(u["unit_id"])
                was_taken = bool(prev["taken"]) if prev else False
                first_seen = prev["first_seen_taken_at"] if prev else None
                if u["taken"] and not first_seen:
                    first_seen = now_iso

                upsert_rows.append(
                    {
                        **u,
                        "first_seen_taken_at": first_seen,
                        "updated_at": now_iso,
                    }
                )

                if not is_first_baseline and u["taken"] and not was_taken:
                    rank = rank_map.get(u["unit_id"])
                    matched = evaluate_unit_taken(u, rank, rules)
                    newly_taken_entries.append((u, matched))
                    self.db.add_event(
                        project_id=project_id,
                        flat_type=flat_type,
                        unit_id=u["unit_id"],
                        event_type="unit_taken",
                        detected_at=now_iso,
                        source=f"Crowdsourced Sheet ({source})",
                        is_shortlist=rank is not None,
                        matched_rules=[r["id"] for r in matched],
                        is_simulated=False,
                    )

            self.db.upsert_units(project_id, flat_type, upsert_rows)
            total_units = len(parsed_units)
            taken_units = sum(1 for u in parsed_units if u["taken"])
            avail_units = total_units - taken_units

            self.db.add_snapshot(
                project_id=project_id,
                flat_type=flat_type,
                synced_at=now_iso,
                sheet_updated_at=payload.get("sheet_updated_at", ""),
                total_units=total_units,
                available_units=avail_units,
                taken_units=taken_units,
                blocks=payload["blocks"],
                floors=payload["floors"],
                status="ok",
                error_msg=None,
            )

            next_best = self._compute_best_available_pick(project_id, flat_type)
            triggered_alerts: list[dict[str, Any]] = []
            for u, matched in newly_taken_entries:
                if matched:
                    triggered_alerts.append(
                        build_notification_payload(
                            project_name=proj["name"],
                            flat_type=flat_type,
                            unit=u,
                            shortlist_rank=rank_map.get(u["unit_id"]),
                            next_best_pick=next_best,
                            matched_rules=matched,
                            is_simulated=False,
                        )
                    )

            return {
                "ok": True,
                "synced_at": now_iso,
                "sheet_updated_at": payload.get("sheet_updated_at", ""),
                "total_units": total_units,
                "available_units": avail_units,
                "taken_units": taken_units,
                "is_first_baseline": is_first_baseline,
                "newly_taken": [u["unit_id"] for u, _ in newly_taken_entries],
                "triggered_alerts": triggered_alerts,
            }

    def sync_all_enabled(self, source: str = "startup") -> None:
        """Sync all enabled project flat types (best-effort)."""
        for pid, proj in self.projects_config.get("projects", {}).items():
            for ft_name, ft_cfg in proj.get("flat_types", {}).items():
                if ft_cfg.get("enabled"):
                    try:
                        self.sync_flat_type(pid, ft_name, source=source)
                    except Exception:
                        pass

    def simulate_top_pick_taken(self, project_id: str, flat_type: str) -> dict[str, Any]:
        """Simulate the highest-ranked available shortlisted unit being taken."""
        proj = self.get_project(project_id)
        best = self._compute_best_available_pick(project_id, flat_type)
        if not best:
            return {
                "ok": False,
                "message": "No available shortlisted units left to simulate. Add an available unit to your shortlist first.",
                "triggered_alerts": [],
            }

        target_unit = best["unit"]
        target_rank = best["rank"]
        now_iso = utc_now_iso()

        self.db.add_simulated_taken(project_id, flat_type, target_unit["unit_id"])
        rules = self.db.get_rules(project_id, flat_type)
        matched = evaluate_unit_taken(target_unit, target_rank, rules)

        self.db.add_event(
            project_id=project_id,
            flat_type=flat_type,
            unit_id=target_unit["unit_id"],
            event_type="unit_taken",
            detected_at=now_iso,
            source="Test Simulation",
            is_shortlist=True,
            matched_rules=[r["id"] for r in matched],
            is_simulated=True,
        )

        next_best = self._compute_best_available_pick(project_id, flat_type)
        triggered_alerts: list[dict[str, Any]] = []
        if matched:
            triggered_alerts.append(
                build_notification_payload(
                    project_name=proj["name"],
                    flat_type=flat_type,
                    unit=target_unit,
                    shortlist_rank=target_rank,
                    next_best_pick=next_best,
                    matched_rules=matched,
                    is_simulated=True,
                )
            )
        else:
            # Even if the shortlist rule was toggled off, provide clear feedback in test mode
            triggered_alerts.append(
                build_notification_payload(
                    project_name=proj["name"],
                    flat_type=flat_type,
                    unit=target_unit,
                    shortlist_rank=target_rank,
                    next_best_pick=next_best,
                    matched_rules=[],
                    is_simulated=True,
                )
            )

        return {
            "ok": True,
            "simulated_unit_id": target_unit["unit_id"],
            "triggered_alerts": triggered_alerts,
        }

    def reset_simulation(self, project_id: str, flat_type: str) -> None:
        """Remove all simulated taken overlays and simulated events."""
        self.db.reset_simulation(project_id, flat_type)


class AutoSyncWorker(threading.Thread):
    """Daemon thread checking whether the configured auto-sync interval has elapsed."""

    def __init__(self, db: Database, sync_service: SyncService, check_interval_sec: int = 60) -> None:
        super().__init__(daemon=True, name="AutoSyncWorker")
        self.db = db
        self.sync_service = sync_service
        self.check_interval_sec = check_interval_sec
        self._stop_event = threading.Event()

    def stop(self) -> None:
        self._stop_event.set()

    def run(self) -> None:
        while not self._stop_event.wait(self.check_interval_sec):
            try:
                settings = self.db.get_settings()
                interval_str = settings.get("auto_sync_minutes", "30")
                if interval_str == "manual":
                    continue
                interval_min = int(interval_str)
                if interval_min <= 0:
                    continue

                pid = settings["active_project"]
                ft = settings["active_flat_type"]
                latest = self.db.get_latest_snapshot(pid, ft, ok_only=False)
                if not latest:
                    self.sync_service.sync_flat_type(pid, ft, source="auto")
                    continue

                last_dt = datetime.fromisoformat(latest["synced_at"])
                now_dt = datetime.now(last_dt.tzinfo)
                elapsed_min = (now_dt - last_dt).total_seconds() / 60.0
                if elapsed_min >= interval_min:
                    self.sync_service.sync_flat_type(pid, ft, source="auto")
            except Exception:
                pass
