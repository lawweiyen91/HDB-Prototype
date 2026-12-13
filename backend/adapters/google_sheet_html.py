"""Google Sheets HTML view adapter preserving cell background colors for taken/available status."""

from __future__ import annotations

import re
import urllib.request
from typing import Any

from lxml import html

from .base import SourceAdapter

TAKEN_BG_COLORS = {"#ea9999", "#e06666", "#f4cccc", "#cc0000", "#dd7e6b"}


def _parse_table_grid(table, styles: dict[str, str]) -> list[list[tuple[str, str]]]:
    """Expand a waffle HTML table into a 2D grid resolving both rowspan and colspan."""
    grid: list[list[tuple[str, str]]] = []
    occupied: dict[tuple[int, int], tuple[str, str]] = {}

    for r_idx, tr in enumerate(table.xpath(".//tr")):
        row: list[tuple[str, str]] = []
        c_idx = 0
        for td in tr.xpath("./td"):
            while (r_idx, c_idx) in occupied:
                row.append(occupied[(r_idx, c_idx)])
                c_idx += 1

            rs = int(td.get("rowspan", "1") or "1")
            cs = int(td.get("colspan", "1") or "1")
            txt = "".join(td.itertext()).strip()
            cls = td.get("class", "")
            style_str = styles.get(cls, "")
            bg_match = re.search(r"background-color:\s*([^;]+)", style_str)
            bg = bg_match.group(1).strip().lower() if bg_match else ""
            cell = (txt, bg)

            for dr in range(rs):
                for dc in range(cs):
                    if dr == 0:
                        row.append(cell)
                    else:
                        occupied[(r_idx + dr, c_idx + dc)] = cell
            c_idx += cs

        while (r_idx, c_idx) in occupied:
            row.append(occupied[(r_idx, c_idx)])
            c_idx += 1
        grid.append(row)

    return grid


def parse_html(raw_html: str) -> dict[str, Any]:
    """Parse a Google Sheets `/htmlview/sheet` document into normalized unit data."""
    styles: dict[str, str] = {}
    for match in re.finditer(r"\.ritz\s+\.waffle\s+\.(s\d+)\{([^}]+)\}", raw_html):
        styles[match.group(1)] = match.group(2)

    doc = html.fromstring(raw_html)
    tables = doc.xpath('//table[contains(@class, "waffle")]')
    if not tables:
        raise ValueError("Could not find sheet table in Google Sheets HTML response")

    grid = _parse_table_grid(tables[0], styles)

    # Extract sheet-reported updated timestamp from top metadata rows
    sheet_updated_at = ""
    for row in grid[:10]:
        joined = " ".join(cell[0] for cell in row if cell[0]).strip()
        if "updated" in joined.lower() or re.search(r"\b20\d{2}\b", joined):
            ts_match = re.search(
                r"(\d{1,2}\s+[A-Za-z]{3,9}\s+20\d{2}[,\s]+\d{1,2}:\d{2}\s*(?:am|pm|AM|PM)?)",
                joined,
            )
            if ts_match:
                sheet_updated_at = re.sub(r"\s+", " ", ts_match.group(1)).strip()
                break

    # Locate the Block header row dynamically (contains e.g. "Block 446A")
    block_row_idx = None
    for idx, row in enumerate(grid):
        if any(re.search(r"\bBlock\s+\d+[A-Z]?\b", cell[0]) for cell in row):
            block_row_idx = idx
            break
    if block_row_idx is None or block_row_idx + 1 >= len(grid):
        raise ValueError("Could not locate Block/Stack header rows in sheet")

    block_row = grid[block_row_idx]
    stack_row = grid[block_row_idx + 1]

    cols: list[tuple[int, str, str]] = []
    for col_idx, (stack_txt, _) in enumerate(stack_row):
        stack_clean = stack_txt.strip()
        if re.fullmatch(r"\d{3}", stack_clean):
            block_raw = block_row[col_idx][0] if col_idx < len(block_row) else ""
            block_clean = re.sub(r"^Block\s+", "", block_raw, flags=re.IGNORECASE).strip()
            if block_clean:
                cols.append((col_idx, block_clean, stack_clean))

    if not cols:
        raise ValueError("No valid block/stack columns detected in sheet")

    blocks: list[dict[str, Any]] = []
    block_lookup: dict[str, dict[str, Any]] = {}
    for _, blk, stk in cols:
        if blk not in block_lookup:
            entry = {"block": blk, "stacks": [], "eip": ""}
            block_lookup[blk] = entry
            blocks.append(entry)
        block_lookup[blk]["stacks"].append(stk)

    floors: list[str] = []
    units: list[dict[str, Any]] = []

    for row in grid[block_row_idx + 2 :]:
        if not row:
            continue
        first_cell = row[0][0].strip()

        # Only treat rows starting with #<floor> as unit rows (excludes Legend price cells!)
        if re.fullmatch(r"#\d{1,2}", first_cell):
            floor_num = int(first_cell[1:])
            floor_norm = f"#{floor_num:02d}"
            floors.append(floor_norm)

            for col_idx, blk, stk in cols:
                if col_idx >= len(row):
                    continue
                val, bg = row[col_idx]
                val_clean = val.strip()
                if not val_clean.startswith("$"):
                    continue
                digits = re.sub(r"[^\d]", "", val_clean)
                if not digits:
                    continue
                price = int(digits)
                is_taken = bg in TAKEN_BG_COLORS
                unit_id = f"{blk} {floor_norm}-{stk}"
                units.append(
                    {
                        "unit_id": unit_id,
                        "block": blk,
                        "stack": stk,
                        "floor": floor_norm,
                        "floor_num": floor_num,
                        "price": price,
                        "taken": is_taken,
                    }
                )
        elif "ethnic" in first_cell.lower().replace(" ", ""):
            for blk, entry in block_lookup.items():
                for col_idx, col_blk, _ in cols:
                    if col_blk == blk and col_idx < len(row) and row[col_idx][0].strip():
                        eip = row[col_idx][0].strip()
                        eip = eip.replace("Malay:", "Malay: ")
                        eip = eip.replace("Chinese:", " · Chinese: ")
                        eip = eip.replace("Indian/Others:", " · Indian/Others: ")
                        entry["eip"] = re.sub(r"\s+", " ", eip).strip()
                        break

    return {
        "sheet_updated_at": sheet_updated_at,
        "blocks": blocks,
        "floors": floors,
        "units": units,
    }


class GoogleSheetHtmlAdapter(SourceAdapter):
    """Fetches a public Google Sheet `/htmlview/sheet` URL and parses unit availability."""

    def __init__(self, timeout: int = 20) -> None:
        self.timeout = timeout

    def fetch(self, flat_type_config: dict[str, Any]) -> dict[str, Any]:
        url = flat_type_config.get("url")
        if not url:
            raise ValueError("Missing Google Sheet URL in flat type configuration")
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) HDBTracker/1.0"
            },
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            raw_html = resp.read().decode("utf-8", errors="replace")
        return parse_html(raw_html)
