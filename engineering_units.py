"""Single registry shared with the offline browser. Values are affine in base units."""
from decimal import Decimal, localcontext

UNITS = {}
for dimension, symbols in {
    "frequency": {"Hz": 0, "kHz": 3, "MHz": 6, "GHz": 9, "mHz": -3},
    "voltage": {"µV": -6, "mV": -3, "V": 0},
    "current": {"pA": -12, "nA": -9, "µA": -6, "mA": -3, "A": 0, "MA": 6},
    "time": {"fs": -15, "ps": -12, "ns": -9, "µs": -6, "ms": -3, "s": 0},
    "power": {"nW": -9, "µW": -6, "mW": -3, "W": 0},
    "resistance": {"mΩ": -3, "Ω": 0, "kΩ": 3, "MΩ": 6},
    "ratio": {"ratio": 0, "%": -2, "ppm": -6},
    "temperature": {"°C": 0, "K": 0},
}.items():
    for symbol, exponent in symbols.items():
        UNITS[symbol] = [dimension, exponent, "273.15" if symbol == "°C" else "0"]

ALIASES = {"hz": "Hz", "khz": "kHz", "KHz": "kHz", "Mhz": "MHz", "Ghz": "GHz",
           "ghz": "GHz", "degC": "°C", "ohm": "Ω", "Ohm": "Ω", "mohm": "mΩ",
           "kohm": "kΩ", "Mohm": "MΩ"}
for symbol in UNITS:
    if symbol.startswith("µ"):
        ALIASES["u"+symbol[1:]] = ALIASES["μ"+symbol[1:]] = symbol


def canonical(unit):
    if not isinstance(unit, str):
        raise ValueError("Expected a unit symbol.")
    return ALIASES.get(unit, unit)


def conversion(source, target):
    a, b = canonical(source), canonical(target)
    if a == b:
        return Decimal(1), Decimal(0)
    if a not in UNITS or b not in UNITS or UNITS[a][0] != UNITS[b][0]:
        raise ValueError(f"Cannot convert {source or '(missing)'} to {target or '(missing)'}.")
    _, power, offset = UNITS[a]
    _, other_power, other_offset = UNITS[b]
    return Decimal(1).scaleb(power-other_power), Decimal(offset)-Decimal(other_offset)


def convert_value(value, transform):
    factor, offset = transform
    with localcontext() as ctx:
        ctx.prec = max(32, len(value.as_tuple().digits) + 12)
        result = value * factor
        if offset:
            ctx.prec += abs(result.adjusted()) + 4
            result += offset
        return result
