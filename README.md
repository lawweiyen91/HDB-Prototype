# Woodgrove Acres — HDB BTO Flat Tracker (Local Web App)

A simple, calm local web app for tracking crowdsourced HDB BTO unit availability, ranking your desired units, exploring blocks on a brochure-mapped 3D precinct site plan, and receiving browser alerts when preferred units are taken.

## Quick Start

1. Open a terminal in the project root folder and run:
   ```powershell
   python app.py
   ```
   *(Requires Python 3.10+ with `lxml` installed; no Node.js needed.)*
2. Open your browser to **`http://localhost:8000`**.

Optional CLI flags:
- `--port 8080` (or `PORT=8080`) to run on a different port.
- `--no-initial-sync` to start without fetching sheets immediately on launch.

All your ranked shortlists, notes, alert rules, sync snapshots, and settings are stored locally in `data/hdb_tracker.db` (SQLite).

---

## Features Implemented (Milestone 1)
- **Focused Onboarding:** Prompts you to pick your project and flat type (**Woodgrove Acres** · **4-Room** or **5-Room**) so you aren't overwhelmed by unrelated data.
- **Brochure-Mapped 3D Site Plan + Block Drill-Down:** Interactive 3D precinct map showing surrounding landmarks, bus shelter, park, and expressway; click any block (`446A`, `446B`, `447A`, `447B`) to view its units and stack facings, or toggle to **All Blocks Grid** anytime.
- **Separate Ranked Shortlists:** Independent ranked shortlists (`#1` downward) per flat type with notes, `↑ / ↓` ordering, and a top **Your Top Available Pick** hero card that highlights your next best available unit whenever a higher pick is taken.
- **Live Google Sheets Sync (30-min default + Manual Sync):** Parses public Google Sheets `/htmlview/sheet` preserving cell background colors (`Available` vs `Taken`), block Ethnic Quotas (EIP), and sheet timestamps.
- **Browser Push Alerts & Custom Rules:** Default *"Any unit on my shortlist is taken"* rule plus custom block/floor rules, with a **Simulate Top Pick Taken** button for safe end-to-end testing.

---

## Extending to Other Projects or Channels
- **Adding a 2-Room / 3-Room sheet or a new BTO project:** Add/update an entry in [`config/projects.json`](config/projects.json) pointing to the new Google Sheet `/htmlview/sheet` URL (`adapter: "google_sheet_html"`).
- **Adding new data sources:** Subclass `SourceAdapter` in `backend/adapters/base.py` and register it in `backend/adapters/__init__.py`.
- **Adding Telegram / Email alerts later:** Subclass `Notifier` in `backend/alert_engine.py` and invoke it from `backend/sync_service.py`.

---

## Deploying to Free Cloud Hosting

### Option A: Hugging Face Spaces (Docker)
1. Create a new Space with **Space SDK: Docker** (Blank).
2. Push this folder (or connect/upload it) and ensure the Space's `README.md` includes the frontmatter header:
   ```yaml
   ---
   title: Woodgrove Acres BTO Tracker
   sdk: docker
   app_port: 7860
   ---
   ```
3. The included [`Dockerfile`](Dockerfile) binds `0.0.0.0:$PORT` (`7860` by default) and runs as non-root `uid 1000`.

### Option B: Render (Free Web Service)
1. Connect your GitHub repository in Render.
2. **Build Command:** `pip install -r requirements.txt`
3. **Start Command:** `python app.py --host 0.0.0.0`

*(Note: Free-tier containers use ephemeral storage, so local SQLite shortlists reset on restart/redeploy, while live Google Sheet availability automatically re-syncs on startup.)*
