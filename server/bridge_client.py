"""Thin HTTP client for the pi_agent bridge (Node service).

The bridge owns the pi RPC child processes; this client forwards requests.
JSON calls use `requests` with a connect/read timeout; SSE calls stream
`iter_lines` lazily so Django can proxy the event stream.

Base URL: $PI_BRIDGE_URL (default http://127.0.0.1:8080). Inside the api
container that is http://host.docker.internal:8080 (see docker-compose).
"""

import json
import logging
import os
import re

import requests

log = logging.getLogger(__name__)

BRIDGE_URL = os.getenv("PI_BRIDGE_URL", "http://127.0.0.1:8080").rstrip("/")
CONNECT_TIMEOUT = 5.0
READ_TIMEOUT = float(os.getenv("PI_BRIDGE_READ_TIMEOUT", "60"))


class BridgeError(Exception):
    """Bridge unreachable or returned a non-2xx JSON response."""

    def __init__(self, status_code: int, body: str, message: str = ""):
        self.status_code = status_code
        self.body = body
        super().__init__(message or f"bridge {status_code}: {body[:300]}")


class BridgeUnreachable(Exception):
    """Bridge process not running / network error."""


def _url(path: str) -> str:
    return f"{BRIDGE_URL}{path}"


def get(path: str, params: dict | None = None) -> dict:
    """GET a JSON endpoint. Returns parsed body."""
    try:
        r = requests.get(
            _url(path), params=params, timeout=(CONNECT_TIMEOUT, READ_TIMEOUT)
        )
    except requests.RequestException as exc:
        raise BridgeUnreachable(str(exc)) from exc
    if r.status_code >= 400:
        raise BridgeError(
            r.status_code, r.text, r.json().get("error", "") if _is_json(r) else ""
        )
    return r.json()


def post(path: str, payload: dict) -> dict:
    """POST a JSON endpoint. Returns parsed body (may be an error body)."""
    try:
        r = requests.post(
            _url(path), json=payload, timeout=(CONNECT_TIMEOUT, READ_TIMEOUT)
        )
    except requests.RequestException as exc:
        raise BridgeUnreachable(str(exc)) from exc
    try:
        body = r.json()
    except ValueError:
        body = {"raw": r.text[:1000]}
    if r.status_code >= 400:
        # Keep the full body (e.g. generation-refused details) for the caller.
        return {"_http_status": r.status_code, **body}
    return body


def delete(path: str) -> dict:
    """DELETE a JSON endpoint. Returns parsed body."""
    try:
        r = requests.delete(_url(path), timeout=(CONNECT_TIMEOUT, READ_TIMEOUT))
    except requests.RequestException as exc:
        raise BridgeUnreachable(str(exc)) from exc
    if r.status_code >= 400:
        raise BridgeError(r.status_code, r.text)
    return r.json()


def export_html(session_id: str) -> tuple[bytes, str]:
    """GET the exported session HTML. Returns (content_bytes, filename).

    The bridge runs `export_html`, reads the file back, and streams it with a
    Content-Disposition attachment header; we forward the bytes + filename so
    Django can return a plain download (not JSON).
    """
    try:
        r = requests.get(
            _url(f"/api/sessions/{session_id}/export"),
            timeout=(CONNECT_TIMEOUT, READ_TIMEOUT),
        )
    except requests.RequestException as exc:
        raise BridgeUnreachable(str(exc)) from exc
    if r.status_code >= 400:
        raise BridgeError(
            r.status_code, r.text, r.json().get("error", "") if _is_json(r) else ""
        )
    return r.content, _filename_from_disposition(r.headers.get("Content-Disposition"))


def _filename_from_disposition(cd: str | None) -> str:
    if not cd:
        return "pi-session.html"
    m = re.search(r'filename="?([^";]+)"?', cd)
    return m.group(1) if m else "pi-session.html"


def events(path: str, since: int = 0):
    """SSE proxy: generator yielding raw SSE frame strings ("data: ...\n\n").

    Connect timeout is short (the bridge must accept immediately); the read
    side is unbounded — the stream lives until the client disconnects or the
    session exits.
    """
    try:
        r = requests.get(
            _url(path),
            params={"since": since},
            stream=True,
            timeout=(CONNECT_TIMEOUT, None),
        )
        r.raise_for_status()
    except requests.RequestException as exc:
        # Emit one SSE error event so the browser client sees a reason.
        yield f"data: {json.dumps({'type': 'bridge_error', 'error': str(exc)})}\n\n"
        return
    try:
        for line in r.iter_lines(decode_unicode=True):
            if line is None:
                continue
            if line.startswith(":") or line == "":
                # SSE comments / blank separators — forward verbatim
                yield f"{line}\n" if line else "\n"
                continue
            yield f"{line}\n"
    except requests.RequestException as exc:
        log.warning("pi_agent SSE stream ended: %s", exc)
    finally:
        r.close()


def _is_json(r: requests.Response) -> bool:
    return "application/json" in (r.headers.get("Content-Type") or "")
