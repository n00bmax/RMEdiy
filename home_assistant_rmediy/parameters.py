"""ADI-2 parameter metadata, taken from the RMEdiy server.

This used to be a copy of the parameter table shipped alongside the
integration, with the display scale guessed from the documented increment.
That guess was wrong in both directions: a volume of -114.5 dB was sent as the
raw value -114.5 instead of -1145, and a 6 dB EQ gain became 12 instead of 60.

The server now publishes the authoritative model at /api/adi/model, including
the scale, unit and step for every parameter and the EQ band grouping. Reading
it from there means Home Assistant and the web console can never disagree, and
a firmware or table fix lands in both at once.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class RmeParameter:
    """One ADI-2 parameter, in display units."""

    address: int
    index: int
    name: str
    kind: str  # enum | toggle | number
    group: str
    section: str
    minimum: float
    maximum: float
    step: float
    scale: float
    unit: str
    default: float
    options: list[str] = field(default_factory=list)
    band: int = 0
    role: str = ""
    offset: int = 0

    @property
    def key(self) -> str:
        return f"{self.address}_{self.index}"

    @property
    def title(self) -> str:
        return f"{self.section} {self.name}"

    @property
    def is_binary(self) -> bool:
        return self.kind == "toggle"

    @property
    def is_enum(self) -> bool:
        return self.kind == "enum" and bool(self.options)

    @property
    def is_number(self) -> bool:
        return self.kind == "number"

    @property
    def enabled_default(self) -> bool:
        """Keep the entity list manageable out of the box.

        An ADI-2 publishes several hundred parameters once every EQ band on
        every channel is counted. The ones worth having by default are the
        monitoring controls; EQ and the deeper device settings are available
        but disabled, so a user enables only what they intend to automate.
        """
        if self.band:
            return False
        if self.group in ("Volume", "Routing", "Display"):
            return True
        return False

    def display(self, raw: int | None) -> float | None:
        """Convert a wire value to display units."""
        if raw is None:
            return None
        if not self.scale:
            return float(raw - self.offset)
        value = (raw - self.offset) / self.scale
        return round(value, 3)

    def clamp(self, value: float) -> float:
        return max(self.minimum, min(self.maximum, value))

    def option_for(self, raw: int | None) -> str | None:
        if raw is None or not self.options:
            return None
        index = int(round(raw))
        if 0 <= index < len(self.options):
            return self.options[index]
        return None


def parse_model(payload: dict[str, Any]) -> tuple[list[RmeParameter], dict[int, dict[str, Any]]]:
    """Turn /api/adi/model into parameters and a section lookup."""
    sections = {
        int(section["address"]): section
        for section in payload.get("sections", [])
        if isinstance(section, dict)
    }

    parameters: list[RmeParameter] = []
    for address, items in (payload.get("params") or {}).items():
        address_int = int(address)
        section = sections.get(address_int, {})
        for item in items or []:
            parameters.append(
                RmeParameter(
                    address=address_int,
                    index=int(item["index"]),
                    name=str(item["name"]),
                    kind=str(item.get("kind", "number")),
                    group=str(item.get("group", "")),
                    section=str(section.get("name", f"Address {address_int}")),
                    minimum=float(item.get("min", 0)),
                    maximum=float(item.get("max", 0)),
                    step=float(item.get("step", 1) or 1),
                    scale=float(item.get("scale", 1) or 1),
                    unit=str(item.get("unit", "")),
                    default=float(item.get("default", 0)),
                    options=[str(option) for option in (item.get("options") or [])],
                    band=int(item.get("band", 0) or 0),
                    role=str(item.get("role", "")),
                    offset=int(item.get("offset", 0) or 0),
                )
            )

    parameters.sort(key=lambda p: (p.address, p.index))
    return parameters, sections
