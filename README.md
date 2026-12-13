# Woodgrove Acres — HDB BTO Flat Tracker

**[▶ Open Live Interactive Demo (GitHub Pages)](https://lawweiyen91.github.io/HDB-Prototype/)**

A calm, user-centered web prototype built to reduce BTO flat-selection stress—turning dense, crowdsourced availability spreadsheets into an interactive 3D precinct site plan, ranked shortlist, and alert simulator.

> **Approach & Role:** Built AI-natively using **Antigravity** to select and scaffold the web/Python stack while I owned problem framing, UX and information architecture, edge-case logic, and UAT validation ([`docs/TEST_PLAN.md`](docs/TEST_PLAN.md)).

---

## Key UX & Product Decisions
- **Focused Onboarding:** Prompts buyers to choose their project and flat type (**Woodgrove Acres** · **4-Room** or **5-Room**) upfront so unrelated stacks don't clutter the screen.
- **Brochure-Mapped 3D Site Plan + Block Drill-Down:** Interactive 3D precinct map showing surrounding landmarks (bus shelter, park, drop-off porch, SLE). Clicking a block (`446A`, `446B`, `447A`, `447B`) opens its pseudo-3D stack layout (including stepped roof caps on `447B` and lift/chute/stair markers) or toggles to a **Simplified Table** and **All Blocks Grid**.
- **Separate Ranked Shortlists & Fallback Hero Card:** Independent ranked shortlists (`#1` downward) per flat type with personal notes, `↑ / ↓` ordering, and a **Your Top Available Pick** hero card that highlights your next best available unit whenever a higher pick is taken.
- **Safe End-to-End Alert Testing:** Includes a default *"Any unit on my shortlist is taken"* rule, custom block/floor rules, and a **Simulate Top Pick Taken** button to test alerts safely without modifying real availability data.
- **Transparent Data Provenance:** Explicitly surfaces crowdsourced-sheet labels and sync timestamps (`sheet_updated_at` / `synced_at`).

---

## Running Locally (Full Live-Sync Mode)

The hosted GitHub Pages demo runs in **Static Demo Mode** (`static/demo_adapter.js`), loading a bundled Woodgrove Acres snapshot (`static/demo_snapshot.json`) and persisting edits in browser `localStorage`.

To run the full local backend with **SQLite persistence** and **live Google Sheets syncing**:

1. Install the single Python dependency (`Python 3.10+`):
   ```powershell
   pip install -r requirements.txt
   ```
2. Open a terminal in the project root folder and start the server:
   ```powershell
   python app.py
   ```
3. Open your browser to **`http://localhost:8000`**.

Optional CLI flags:
- `--port 8080` (or `PORT=8080`) to run on a different port.
- `--host 0.0.0.0` to expose on your local network or container.
- `--no-initial-sync` to start without fetching sheets immediately on launch.

Local ranked shortlists, notes, alert rules, and sync snapshots are stored in `data/hdb_tracker.db` (ignored by git).

### Running Automated Tests
```powershell
python -m unittest tests/test_tracker.py -v
```

---

## Project Structure & Extensibility
- **`static/`** — Interactive frontend (`index.html`, `app.js`, `styles.css`, `demo_adapter.js`, `demo_snapshot.json`, and brochure site plan asset).
- **`backend/`** — Python `ThreadingHTTPServer` REST API (`server.py`), SQLite store (`db.py`), sync/simulation service (`sync_service.py`), and rule evaluator (`alert_engine.py`).
- **Adding BTO projects or flat types:** Update [`config/projects.json`](config/projects.json) with a public Google Sheet `/htmlview/sheet` URL (`adapter: "google_sheet_html"`).
- **Adding new data sources or notification channels:** Subclass `SourceAdapter` in [`backend/adapters/base.py`](backend/adapters/base.py) or `Notifier` in [`backend/alert_engine.py`](backend/alert_engine.py).

---

*Disclaimer: Independent personal prototype referencing public HDB sales brochure information and community-maintained spreadsheets; not affiliated with HDB.*
