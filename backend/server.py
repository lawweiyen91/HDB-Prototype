"""HTTP server & REST API for HDB BTO Flat Tracker."""

from __future__ import annotations

import json
import mimetypes
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from .db import Database
from .sync_service import SyncService


def build_state_payload(
    db: Database,
    projects_config: dict[str, Any],
    project_id: str,
    flat_type: str,
) -> dict[str, Any]:
    """Assemble the complete JSON state payload for a given project and flat type."""
    proj = projects_config.get("projects", {}).get(project_id)
    if not proj:
        raise ValueError(f"Unknown project: {project_id}")
    ft_cfg = proj.get("flat_types", {}).get(flat_type)
    if not ft_cfg:
        raise ValueError(f"Unknown flat type: {flat_type}")

    settings = db.get_settings()
    latest_ok = db.get_latest_snapshot(project_id, flat_type, ok_only=True)
    latest_any = db.get_latest_snapshot(project_id, flat_type, ok_only=False)
    units = db.get_effective_units(project_id, flat_type)
    shortlist = db.get_shortlist(project_id, flat_type)
    rules = db.get_rules(project_id, flat_type)
    events = db.get_events(project_id, flat_type, limit=50)
    history = db.get_snapshot_history(project_id, flat_type, limit=30)

    # Fallback: if no snapshot exists yet (e.g. --no-initial-sync offline), expose block skeletons
    blocks = latest_ok["blocks"] if latest_ok else [
        {"block": blk, "stacks": [], "eip": ""} for blk in proj.get("blocks_meta", {})
    ]
    floors = latest_ok["floors"] if latest_ok else []

    total_units = len(units)
    taken_units = sum(1 for u in units if u["taken"])
    avail_units = total_units - taken_units

    # Snapshot pace summary across recorded snapshots
    first_snap = history[0] if history else None
    net_taken_since_start = (
        (history[-1]["taken_units"] - first_snap["taken_units"])
        if len(history) >= 2
        else 0
    )

    return {
        "settings": settings,
        "project": {
            "id": proj["id"],
            "name": proj["name"],
            "town": proj["town"],
            "launch": proj["launch"],
            "classification": proj["classification"],
            "est_wait": proj["est_wait"],
            "brochure_url": proj["brochure_url"],
            "site_plan_asset": proj["site_plan_asset"],
            "blocks_meta": proj.get("blocks_meta", {}),
            "block_layouts": proj.get("block_layouts", {}),
        },
        "flat_type": {
            "id": flat_type,
            "label": ft_cfg["label"],
            "enabled": ft_cfg["enabled"],
            "brochure_total": ft_cfg.get("brochure_total", total_units),
        },
        "snapshot": {
            "synced_at": latest_ok["synced_at"] if latest_ok else None,
            "sheet_updated_at": latest_ok["sheet_updated_at"] if latest_ok else "",
            "last_attempt_status": latest_any["status"] if latest_any else None,
            "last_error": latest_any["error_msg"] if latest_any and latest_any["status"] == "error" else None,
            "blocks": blocks,
            "floors": floors,
            "total_units": total_units,
            "available_units": avail_units,
            "taken_units": taken_units,
        },
        "units": units,
        "shortlist": shortlist,
        "rules": rules,
        "events": events,
        "velocity": {
            "snapshot_count": len(history),
            "first_synced_at": first_snap["synced_at"] if first_snap else None,
            "net_taken_since_start": net_taken_since_start,
            "history": history,
        },
        "has_simulated": db.has_simulated(project_id, flat_type),
    }


def build_projects_summary(db: Database, projects_config: dict[str, Any]) -> dict[str, Any]:
    """Return configured projects and summary counts for the welcome picker."""
    settings = db.get_settings()
    projects_out = []
    for pid, proj in projects_config.get("projects", {}).items():
        ft_list = []
        for ft_id, ft_cfg in proj.get("flat_types", {}).items():
            eff_units = db.get_effective_units(pid, ft_id) if ft_cfg.get("enabled") else []
            latest = db.get_latest_snapshot(pid, ft_id, ok_only=True) if ft_cfg.get("enabled") else None
            total = len(eff_units) if eff_units else ft_cfg.get("brochure_total", 0)
            taken = sum(1 for u in eff_units if u["taken"])
            avail = total - taken
            shortlist_count = len(db.get_shortlist(pid, ft_id)) if ft_cfg.get("enabled") else 0
            ft_list.append(
                {
                    "id": ft_id,
                    "label": ft_cfg["label"],
                    "enabled": bool(ft_cfg.get("enabled")),
                    "note": ft_cfg.get("note", ""),
                    "total_units": total,
                    "available_units": avail,
                    "taken_units": taken,
                    "sheet_updated_at": latest["sheet_updated_at"] if latest else "",
                    "synced_at": latest["synced_at"] if latest else None,
                    "shortlist_count": shortlist_count,
                }
            )
        projects_out.append(
            {
                "id": pid,
                "name": proj["name"],
                "town": proj["town"],
                "launch": proj["launch"],
                "classification": proj["classification"],
                "est_wait": proj["est_wait"],
                "brochure_url": proj["brochure_url"],
                "site_plan_asset": proj["site_plan_asset"],
                "flat_types": ft_list,
            }
        )
    return {"settings": settings, "projects": projects_out}


def make_handler(
    db: Database,
    sync_service: SyncService,
    projects_config: dict[str, Any],
    static_dir: Path,
):
    """Create a request handler class bound to the app's DB, SyncService, and static dir."""
    static_root = static_dir.resolve()

    class TrackerHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # Keep terminal output quiet and clean
            return

        def _send_json(self, status: int, payload: Any) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length <= 0:
                return {}
            raw = self.rfile.read(length).decode("utf-8")
            return json.loads(raw) if raw else {}

        def _serve_static(self, url_path: str) -> None:
            rel = "index.html" if url_path in ("/", "") else url_path.lstrip("/")
            candidate = (static_root / rel).resolve()
            if not str(candidate).startswith(str(static_root)) or not candidate.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return

            ctype, _ = mimetypes.guess_type(str(candidate))
            if not ctype:
                ctype = "application/octet-stream"
            if ctype.startswith("text/") or ctype == "application/javascript":
                ctype += "; charset=utf-8"

            data = candidate.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            try:
                if path == "/api/projects":
                    self._send_json(HTTPStatus.OK, build_projects_summary(db, projects_config))
                    return

                if path == "/api/state":
                    settings = db.get_settings()
                    pid = qs.get("project", [settings["active_project"]])[0]
                    ft = qs.get("flat_type", [settings["active_flat_type"]])[0]
                    self._send_json(
                        HTTPStatus.OK,
                        build_state_payload(db, projects_config, pid, ft),
                    )
                    return

                self._serve_static(path)
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            try:
                body = self._read_json_body()
                settings = db.get_settings()
                pid = body.get("project_id", settings["active_project"])
                ft = body.get("flat_type", settings["active_flat_type"])

                if path == "/api/settings":
                    updated = db.update_settings(body)
                    self._send_json(HTTPStatus.OK, {"settings": updated})
                    return

                if path == "/api/sync":
                    result = sync_service.sync_flat_type(pid, ft, source="manual")
                    state = build_state_payload(db, projects_config, pid, ft)
                    self._send_json(HTTPStatus.OK, {"sync_result": result, "state": state})
                    return

                if path == "/api/shortlist/toggle":
                    unit_id = body["unit_id"]
                    added, shortlist = db.toggle_shortlist(pid, ft, unit_id)
                    self._send_json(HTTPStatus.OK, {"added": added, "shortlist": shortlist})
                    return

                if path == "/api/shortlist/reorder":
                    shortlist = db.reorder_shortlist(
                        pid,
                        ft,
                        unit_id=body.get("unit_id"),
                        direction=body.get("direction"),
                        unit_ids=body.get("unit_ids"),
                    )
                    self._send_json(HTTPStatus.OK, {"shortlist": shortlist})
                    return

                if path == "/api/shortlist/note":
                    shortlist = db.update_shortlist_note(
                        pid, ft, body["unit_id"], body.get("note", "")
                    )
                    self._send_json(HTTPStatus.OK, {"shortlist": shortlist})
                    return

                if path == "/api/rules":
                    rule = db.create_custom_rule(
                        pid,
                        ft,
                        body.get("block_filter", "ANY"),
                        body.get("floor_band", "ANY"),
                    )
                    self._send_json(HTTPStatus.OK, {"rule": rule, "rules": db.get_rules(pid, ft)})
                    return

                if path == "/api/rules/toggle":
                    rule = db.toggle_rule(body["rule_id"])
                    if not rule:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Rule not found"})
                        return
                    self._send_json(HTTPStatus.OK, {"rule": rule, "rules": db.get_rules(pid, ft)})
                    return

                if path == "/api/simulate/take-top":
                    sim = sync_service.simulate_top_pick_taken(pid, ft)
                    state = build_state_payload(db, projects_config, pid, ft)
                    self._send_json(HTTPStatus.OK, {"simulation": sim, "state": state})
                    return

                if path == "/api/simulate/reset":
                    sync_service.reset_simulation(pid, ft)
                    state = build_state_payload(db, projects_config, pid, ft)
                    self._send_json(HTTPStatus.OK, {"state": state})
                    return

                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown API endpoint"})
            except KeyError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"Missing field: {exc}"})
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

        def do_DELETE(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            try:
                if path.startswith("/api/rules/"):
                    rule_id = path.split("/api/rules/", 1)[1]
                    deleted = db.delete_rule(rule_id)
                    if not deleted:
                        self._send_json(
                            HTTPStatus.BAD_REQUEST,
                            {"error": "Rule not found or cannot delete preset rule"},
                        )
                        return
                    self._send_json(HTTPStatus.OK, {"deleted": True})
                    return
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown API endpoint"})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

    return TrackerHandler


def create_server(
    host: str,
    port: int,
    db: Database,
    sync_service: SyncService,
    projects_config: dict[str, Any],
    static_dir: Path,
) -> ThreadingHTTPServer:
    """Instantiate a ThreadingHTTPServer bound to host:port."""
    handler = make_handler(db, sync_service, projects_config, static_dir)
    return ThreadingHTTPServer((host, port), handler)
