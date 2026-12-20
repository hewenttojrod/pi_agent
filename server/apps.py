import logging

from django.apps import AppConfig

log = logging.getLogger(__name__)


class PiAgentConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "pi_agent.server"
    label = "pi_agent"

    def ready(self) -> None:
        # Start the workflow-engine worker on Django app-ready (decision #6).
        # It retries the bridge up to MAX_CONSECUTIVE_FAILURES then stops;
        # restartable from the admin page (/api/pi_agent/scheduler/start).
        #
        # Single-worker lockout: under `runserver` Django runs a reloader
        # parent + serving child, BOTH firing ready(). RUN_MAIN=1 is only set in
        # the actual serving process, so guard on it to avoid TWO workers (each
        # with its own engine singleton) racing for LM Studio generations.
        import os
        import sys

        under_runserver = "runserver" in (a.lower() for a in sys.argv)
        if not under_runserver:
            # Production WSGI/gunicorn: always run the single worker.
            self._start_worker()
        elif os.getenv("RUN_MAIN") == "1":
            # Dev runserver child actually serves; reloader parent (no RUN_MAIN)
            # skips so exactly ONE worker exists per process tree.
            self._start_worker()

    def _start_worker(self) -> None:
        try:
            import threading

            from .workflow_engine import ensure_worker_running

            threading.Thread(target=ensure_worker_running, daemon=True).start()
        except Exception as exc:  # noqa: BLE001 — never crash app on worker start
            log.warning("workflow worker failed to start: %s", exc)
