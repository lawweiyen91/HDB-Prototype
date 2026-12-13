"""Source adapters for HDB unit availability."""

from .base import SourceAdapter
from .google_sheet_html import GoogleSheetHtmlAdapter

ADAPTERS = {
    "google_sheet_html": GoogleSheetHtmlAdapter,
}


def get_adapter(name: str) -> SourceAdapter:
    """Return an instantiated SourceAdapter for the configured adapter name."""
    cls = ADAPTERS.get(name)
    if not cls:
        raise ValueError(f"Unknown source adapter: {name}")
    return cls()
