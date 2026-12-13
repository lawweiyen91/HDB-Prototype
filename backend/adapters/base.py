"""Abstract base class for crowdsourced/official unit data source adapters."""

from abc import ABC, abstractmethod
from typing import Any


class SourceAdapter(ABC):
    """Interface that all flat availability data sources implement."""

    @abstractmethod
    def fetch(self, flat_type_config: dict[str, Any]) -> dict[str, Any]:
        """Fetch and normalize availability data for a single project flat type.

        Returns a dict containing:
            - sheet_updated_at (str)
            - blocks (list[dict]): [{block, stacks, eip}, ...]
            - floors (list[str]): ordered high-to-low, e.g. ["#19", ..., "#02"]
            - units (list[dict]): [{unit_id, block, stack, floor, floor_num, price, taken}, ...]
        """
        raise NotImplementedError
