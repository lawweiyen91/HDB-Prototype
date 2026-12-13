"""Entry point for the HDB BTO Flat Tracker local web app."""

from __future__ import annotations

import argparse
import json
import os
import threading
from pathlib import Path

from backend.db import Database
from backend.server import create_server
from backend.sync_service import AutoSyncWorker, SyncService

BASE_DIR = Path(__file__).resolve().parent


def load_projects_config(config_path: Path | None = None) -> dict:
    path = config_path or (BASE_DIR / "config" / "projects.json")
    return json.loads(path.read_text(encoding="utf-8"))


def main() -> None:
    parser = argparse.ArgumentParser(description="HDB BTO Flat Tracker local web app")
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("PORT", "8000")),
        help="Port to serve on (default: 8000)",
    )
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help="Host interface to bind (default: 127.0.0.1)",
    )
    parser.add_argument(
        "--no-initial-sync",
        action="store_true",
        help="Skip initial live Google Sheet sync on startup",
    )
    args = parser.parse_args()

    projects_config = load_projects_config()
    db = Database(BASE_DIR / "data" / "hdb_tracker.db")
    sync_service = SyncService(db, projects_config)

    if not args.no_initial_sync:
        print("Syncing Woodgrove Acres sheets in background...")
        threading.Thread(
            target=sync_service.sync_all_enabled,
            kwargs={"source": "startup"},
            daemon=True,
        ).start()

    worker = AutoSyncWorker(db, sync_service, check_interval_sec=60)
    worker.start()

    server = create_server(
        host=args.host,
        port=args.port,
        db=db,
        sync_service=sync_service,
        projects_config=projects_config,
        static_dir=BASE_DIR / "static",
    )
    url = f"http://{args.host}:{args.port}"
    print(f"HDB BTO Flat Tracker running at {url}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        worker.stop()
        server.server_close()


if __name__ == "__main__":
    main()
