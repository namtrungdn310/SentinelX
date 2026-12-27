"""Canonical HTTP service endpoints without credentials, queries or fragments."""

from urllib.parse import urlsplit


def canonical_endpoint(value: str) -> str:
    parsed = urlsplit(value.strip())
    if (
        parsed.scheme.lower() not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or parsed.path not in {"", "/"}
    ):
        raise ValueError("Endpoint must be an HTTP(S) origin without credentials, path or query")
    host = parsed.hostname.lower().rstrip(".")
    host = f"[{host}]" if ":" in host else host
    port = parsed.port
    default = 80 if parsed.scheme.lower() == "http" else 443
    suffix = f":{port}" if port is not None and port != default else ""
    return f"{parsed.scheme.lower()}://{host}{suffix}"
