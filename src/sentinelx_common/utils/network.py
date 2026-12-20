"""Shared network address parsing helpers safe for multi-host control-plane protection."""

import ipaddress
from urllib.parse import urlsplit


def extract_unicast_ip_cidr(host_or_url: str | None) -> str | None:
    """Return canonical /32 or /128 CIDR if input contains a valid unicast IP literal.

    Hostnames, wildcard bind addresses (0.0.0.0, ::), and loopback/link-local addresses
    return None so callers never pass unparseable strings into CIDR evaluators.
    """
    if not host_or_url:
        return None
    candidate = host_or_url.strip()
    if not candidate:
        return None
    if "://" in candidate:
        parsed_host = urlsplit(candidate).hostname
        if not parsed_host:
            return None
        candidate = parsed_host
    candidate = candidate.split("%")[0].strip("[]")
    try:
        ip_obj = ipaddress.ip_address(candidate)
    except ValueError:
        return None
    if (
        ip_obj.is_loopback
        or ip_obj.is_unspecified
        or ip_obj.is_multicast
        or ip_obj.is_link_local
    ):
        return None
    prefix = 32 if ip_obj.version == 4 else 128
    return f"{ip_obj}/{prefix}"
