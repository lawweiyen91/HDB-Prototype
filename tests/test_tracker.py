"""Automated tests for Woodgrove Acres HDB BTO Flat Tracker."""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

from app import load_projects_config
from backend.adapters.google_sheet_html import GoogleSheetHtmlAdapter, parse_html
from backend.alert_engine import evaluate_unit_taken
from backend.db import Database
from backend.server import create_server
from backend.sync_service import SyncService

BASE_DIR = Path(__file__).resolve().parent.parent

SAMPLE_SHEET_HTML = """
<html><head><style>
.ritz .waffle .s0{background-color:#ffffff;}
.ritz .waffle .s1{background-color:#d9ead3;}
.ritz .waffle .s2{background-color:#ea9999;}
.ritz .waffle .s3{background-color:#999999;}
</style></head>
<body>
<table class="waffle">
  <tr><td></td><td>Woodgrove Acres Test Tracker Info Updated as of 8 Dec 2026 9:00am</td></tr>
  <tr><td rowspan="2">Floor</td><td colspan="2">Block 446A</td><td colspan="2">Block 447A</td></tr>
  <tr><td>651</td><td>653</td><td>707</td><td>709</td></tr>
  <tr><td>#17</td><td class="s1">$553,300</td><td class="s2">$553,300</td><td class="s2">$568,700</td><td class="s1">$568,700</td></tr>
  <tr><td>#9</td><td class="s1">$535,100</td><td class="s1">$535,100</td><td class="s3">x</td><td class="s1">$535,100</td></tr>
  <tr><td>Ethnic Quota Available</td><td colspan="2">Malay: 14Chinese: 53Indian/Others: 8</td><td colspan="2">Malay: 16Chinese: 56Indian/Others: 9</td></tr>
  <tr><td>Legend</td><td class="s1">$352,500</td><td>: Available</td><td class="s2">$352,500</td><td>: Taken</td></tr>
</table>
</body></html>
"""


class TestGoogleSheetParser(unittest.TestCase):
    def test_offline_parse_rowspan_colspan_and_legend_exclusion(self) -> None:
        parsed = parse_html(SAMPLE_SHEET_HTML)
        self.assertEqual(parsed["sheet_updated_at"], "8 Dec 2026 9:00am")
        self.assertEqual(parsed["floors"], ["#17", "#09"])
        self.assertEqual([b["block"] for b in parsed["blocks"]], ["446A", "447A"])
        self.assertIn("Malay: 14", parsed["blocks"][0]["eip"])

        units = {u["unit_id"]: u for u in parsed["units"]}
        # 4 cells on #17 + 3 valid price cells on #9 = 7 units (Legend cells excluded!)
        self.assertEqual(len(units), 7)
        self.assertFalse(units["446A #17-651"]["taken"])
        self.assertTrue(units["446A #17-653"]["taken"])
        self.assertTrue(units["447A #17-707"]["taken"])
        self.assertFalse(units["447A #17-709"]["taken"])
        self.assertNotIn("447A #09-707", units)
        self.assertFalse(units["447A #09-709"]["taken"])

    def test_live_woodgrove_acres_sheets(self) -> None:
        cfg = load_projects_config(BASE_DIR / "config" / "projects.json")
        adapter = GoogleSheetHtmlAdapter()
        proj = cfg["projects"]["woodgrove_acres"]

        res5 = adapter.fetch(proj["flat_types"]["5-Room"])
        self.assertEqual(len(res5["units"]), 257)
        taken5 = sum(1 for u in res5["units"] if u["taken"])
        self.assertGreaterEqual(taken5, 18)
        self.assertEqual([b["block"] for b in res5["blocks"]], ["446A", "446B", "447A", "447B"])

        res4 = adapter.fetch(proj["flat_types"]["4-Room"])
        self.assertEqual(len(res4["units"]), 162)
        taken4 = sum(1 for u in res4["units"] if u["taken"])
        self.assertGreaterEqual(taken4, 9)
        self.assertEqual([b["block"] for b in res4["blocks"]], ["446A", "446B", "447A", "447B"])


class TestDatabaseAndAlerts(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Database(Path(self.tmp.name) / "test.db")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_separate_shortlists_reorder_notes_and_simulation_isolation(self) -> None:
        self.db.upsert_units(
            "woodgrove_acres",
            "5-Room",
            [
                {
                    "unit_id": "447A #17-709",
                    "block": "447A",
                    "stack": "709",
                    "floor": "#17",
                    "floor_num": 17,
                    "price": 568700,
                    "taken": False,
                    "updated_at": "2026-12-08T10:00:00+08:00",
                },
                {
                    "unit_id": "446A #17-651",
                    "block": "446A",
                    "stack": "651",
                    "floor": "#17",
                    "floor_num": 17,
                    "price": 553300,
                    "taken": False,
                    "updated_at": "2026-12-08T10:00:00+08:00",
                },
            ],
        )

        # Separate shortlists for 5-Room vs 4-Room
        self.db.toggle_shortlist("woodgrove_acres", "5-Room", "447A #17-709")
        self.db.toggle_shortlist("woodgrove_acres", "5-Room", "446A #17-651")
        self.db.toggle_shortlist("woodgrove_acres", "4-Room", "447A #17-705")

        s5 = self.db.get_shortlist("woodgrove_acres", "5-Room")
        s4 = self.db.get_shortlist("woodgrove_acres", "4-Room")
        self.assertEqual([x["unit_id"] for x in s5], ["447A #17-709", "446A #17-651"])
        self.assertEqual([x["unit_id"] for x in s4], ["447A #17-705"])

        # Reorder & update note
        s5 = self.db.reorder_shortlist("woodgrove_acres", "5-Room", unit_id="446A #17-651", direction="up")
        self.assertEqual([x["unit_id"] for x in s5], ["446A #17-651", "447A #17-709"])
        s5 = self.db.update_shortlist_note("woodgrove_acres", "5-Room", "446A #17-651", "Quiet facing")
        self.assertEqual(s5[0]["note"], "Quiet facing")

        # Simulated taken overlay does not corrupt real units
        self.db.add_simulated_taken("woodgrove_acres", "5-Room", "446A #17-651")
        eff = {u["unit_id"]: u for u in self.db.get_effective_units("woodgrove_acres", "5-Room")}
        self.assertTrue(eff["446A #17-651"]["taken"])
        self.assertTrue(eff["446A #17-651"]["is_simulated"])
        self.assertFalse(eff["446A #17-651"]["real_taken"])

        self.db.reset_simulation("woodgrove_acres", "5-Room")
        eff_after = {u["unit_id"]: u for u in self.db.get_effective_units("woodgrove_acres", "5-Room")}
        self.assertFalse(eff_after["446A #17-651"]["taken"])
        self.assertFalse(eff_after["446A #17-651"]["is_simulated"])

    def test_alert_rule_evaluation(self) -> None:
        rules = self.db.get_rules("woodgrove_acres", "5-Room")
        custom = self.db.create_custom_rule("woodgrove_acres", "5-Room", "447A", "HIGH")
        rules.append(custom)

        unit_match = {"unit_id": "447A #17-709", "block": "447A", "floor_num": 17, "floor": "#17", "stack": "709", "price": 568700}
        unit_other = {"unit_id": "446A #05-651", "block": "446A", "floor_num": 5, "floor": "#05", "stack": "651", "price": 513300}

        # Shortlisted unit on 447A #17 matches both default shortlist rule and custom 447A HIGH rule
        matched = evaluate_unit_taken(unit_match, shortlist_rank=1, rules=rules)
        matched_types = {r["rule_type"] for r in matched}
        self.assertEqual(matched_types, {"shortlist_taken", "custom"})

        # Non-shortlisted unit on 446A #05 matches nothing with default settings
        self.assertEqual(evaluate_unit_taken(unit_other, shortlist_rank=None, rules=rules), [])

    def test_block_layouts_match_live_sheets_and_include_utilities(self) -> None:
        cfg = load_projects_config(BASE_DIR / "config" / "projects.json")
        proj = cfg["projects"]["woodgrove_acres"]
        layouts = proj.get("block_layouts", {})
        self.assertEqual(set(layouts.keys()), {"446A", "446B", "447A", "447B"})

        for blk, layout in layouts.items():
            kinds = {u["kind"] for u in layout.get("utilities", [])}
            self.assertEqual(kinds, {"lift", "chute", "stair"}, f"Missing utilities in {blk}")
            flat_types_present = {s["flat_type"] for s in layout.get("stacks", [])}
            self.assertIn("2-Room Flexi", flat_types_present)
            self.assertIn("3-Room", flat_types_present)

        adapter = GoogleSheetHtmlAdapter()
        for ft in ("5-Room", "4-Room"):
            res = adapter.fetch(proj["flat_types"][ft])
            for blk_entry in res["blocks"]:
                blk = blk_entry["block"]
                layout_stacks = {
                    s["stack"] for s in layouts[blk]["stacks"] if s["flat_type"] == ft
                }
                self.assertEqual(set(blk_entry["stacks"]), layout_stacks, f"Stack mismatch in {blk} {ft}")


class TestHttpApiSmoke(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg = load_projects_config(BASE_DIR / "config" / "projects.json")
        self.db = Database(Path(self.tmp.name) / "api_test.db")
        self.sync_service = SyncService(self.db, self.cfg)
        self.server = create_server(
            "127.0.0.1",
            0,
            self.db,
            self.sync_service,
            self.cfg,
            BASE_DIR / "static",
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def _req(self, method: str, path: str, body: dict | None = None):
        url = f"http://127.0.0.1:{self.port}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"} if body is not None else {}
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        with urllib.request.urlopen(req, timeout=25) as resp:
            return resp.status, resp.read()

    def test_end_to_end_api_and_static_assets(self) -> None:
        # 1. Static asset check
        st_html, _ = self._req("GET", "/")
        self.assertEqual(st_html, 200)
        st_png, png_bytes = self._req("GET", "/assets/woodgrove_siteplan.png")
        self.assertEqual(st_png, 200)
        self.assertGreater(len(png_bytes), 100000)

        # 2. Projects & live sync (5-Room)
        _, raw_proj = self._req("GET", "/api/projects")
        proj_data = json.loads(raw_proj)
        self.assertEqual(proj_data["projects"][0]["id"], "woodgrove_acres")

        _, raw_sync = self._req("POST", "/api/sync", {"project_id": "woodgrove_acres", "flat_type": "5-Room"})
        sync_res = json.loads(raw_sync)
        self.assertTrue(sync_res["sync_result"]["ok"])
        self.assertEqual(sync_res["sync_result"]["total_units"], 257)
        self.assertEqual(set(sync_res["state"]["project"]["block_layouts"].keys()), {"446A", "446B", "447A", "447B"})

        # 3. Pick an available unit, shortlist, note, simulate top taken, reset
        avail_unit = next(u for u in sync_res["state"]["units"] if not u["taken"])
        uid = avail_unit["unit_id"]

        _, raw_tog = self._req("POST", "/api/shortlist/toggle", {"project_id": "woodgrove_acres", "flat_type": "5-Room", "unit_id": uid})
        self.assertTrue(json.loads(raw_tog)["added"])

        _, raw_note = self._req("POST", "/api/shortlist/note", {"project_id": "woodgrove_acres", "flat_type": "5-Room", "unit_id": uid, "note": "Top choice"})
        self.assertEqual(json.loads(raw_note)["shortlist"][0]["note"], "Top choice")

        _, raw_sim = self._req("POST", "/api/simulate/take-top", {"project_id": "woodgrove_acres", "flat_type": "5-Room"})
        sim_data = json.loads(raw_sim)
        self.assertTrue(sim_data["simulation"]["ok"])
        self.assertEqual(sim_data["simulation"]["simulated_unit_id"], uid)
        self.assertEqual(len(sim_data["simulation"]["triggered_alerts"]), 1)
        self.assertTrue(sim_data["state"]["has_simulated"])

        _, raw_reset = self._req("POST", "/api/simulate/reset", {"project_id": "woodgrove_acres", "flat_type": "5-Room"})
        reset_data = json.loads(raw_reset)
        self.assertFalse(reset_data["state"]["has_simulated"])

        # 4. Custom rule create + toggle + delete
        _, raw_rule = self._req("POST", "/api/rules", {"project_id": "woodgrove_acres", "flat_type": "5-Room", "block_filter": "447A", "floor_band": "HIGH"})
        rule_id = json.loads(raw_rule)["rule"]["id"]
        _, raw_rtog = self._req("POST", "/api/rules/toggle", {"project_id": "woodgrove_acres", "flat_type": "5-Room", "rule_id": rule_id})
        self.assertFalse(json.loads(raw_rtog)["rule"]["enabled"])
        st_del, _ = self._req("DELETE", f"/api/rules/{rule_id}")
        self.assertEqual(st_del, 200)


if __name__ == "__main__":
    unittest.main()
