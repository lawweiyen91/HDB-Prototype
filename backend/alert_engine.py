"""Alert rule evaluation and extensible notification channel interface."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any


def get_floor_band(floor_num: int) -> str:
    """Classify a floor number into HIGH (#15+), MID (#09-#14), or LOW (#02-#08)."""
    if floor_num >= 15:
        return "HIGH"
    if floor_num >= 9:
        return "MID"
    return "LOW"


def evaluate_unit_taken(
    unit: dict[str, Any],
    shortlist_rank: int | None,
    rules: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Return every enabled alert rule matched when `unit` transitions to taken."""
    matched: list[dict[str, Any]] = []
    unit_block = str(unit.get("block", "")).upper()
    unit_band = get_floor_band(int(unit.get("floor_num", 0)))

    for rule in rules:
        if not rule.get("enabled"):
            continue
        rtype = rule.get("rule_type")
        if rtype == "shortlist_taken":
            if shortlist_rank is not None:
                matched.append(rule)
        elif rtype == "any_taken":
            matched.append(rule)
        elif rtype == "high_floor_taken":
            if unit_band == "HIGH":
                matched.append(rule)
        elif rtype == "custom":
            blk_filter = str(rule.get("block_filter", "ANY")).upper()
            band_filter = str(rule.get("floor_band", "ANY")).upper()
            blk_ok = blk_filter == "ANY" or blk_filter == unit_block
            band_ok = band_filter == "ANY" or band_filter == unit_band
            if blk_ok and band_ok:
                matched.append(rule)

    return matched


def build_notification_payload(
    project_name: str,
    flat_type: str,
    unit: dict[str, Any],
    shortlist_rank: int | None,
    next_best_pick: dict[str, Any] | None,
    matched_rules: list[dict[str, Any]],
    is_simulated: bool = False,
) -> dict[str, Any]:
    """Construct a clear, human-friendly notification payload for browser push + UI toasts."""
    unit_label = f"Blk {unit['block']} {unit['floor']}-{unit['stack']}"
    price_str = f"${int(unit['price']):,}"
    prefix = "[Test] " if is_simulated else ""

    if shortlist_rank is not None:
        title = f"{prefix}Shortlisted #{shortlist_rank} Taken: {unit_label}"
        if next_best_pick:
            nb_u = next_best_pick["unit"]
            nb_price = f"${int(nb_u['price']):,}"
            body = (
                f"Your next best available pick is #{next_best_pick['rank']}: "
                f"Blk {nb_u['block']} {nb_u['floor']}-{nb_u['stack']} ({nb_price})."
            )
        else:
            body = (
                f"{unit_label} ({price_str}) was taken. "
                "You have no available backup units left on your shortlist."
            )
        tone = "error"
    else:
        title = f"{prefix}{project_name} ({flat_type}) Update: {unit_label} Taken"
        rule_names = ", ".join(r["label"] for r in matched_rules[:2])
        body = f"{unit_label} ({price_str}) is now taken. Matched: {rule_names}."
        tone = "warning"

    return {
        "title": title,
        "body": body,
        "tone": tone,
        "unit_id": unit["unit_id"],
        "is_shortlist": shortlist_rank is not None,
        "is_simulated": is_simulated,
        "matched_rule_ids": [r["id"] for r in matched_rules],
    }


class Notifier(ABC):
    """Extensible notification delivery channel (Browser Push, Telegram, Email, etc.)."""

    @abstractmethod
    def send(self, payload: dict[str, Any]) -> None:
        """Deliver or queue a notification payload."""
        raise NotImplementedError
