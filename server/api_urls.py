"""NinjaAPI instance and router wiring for pi_agent.

Single subtree (one API surface over the bridge). Mounted by the framework
at /api/pi_agent/ (see server/config/urls.py).
"""

from django.urls import include, path
from ninja import NinjaAPI

from .api.ideas_api import router as ideas_router
from .api.pi_agent_api import router
from .api.workflow_api import router as workflow_router

api = NinjaAPI(
    title="pi_agent API",
    description=(
        "Proxy for the pi agent bridge (sessions, prompts, events, UI) "
        "+ idea scratch pad (Phase 1: save + view)."
    ),
    urls_namespace="pi_agent",
)
# NOTE: the legacy ``api/autopilot_api.py`` router (shadowed duplicate of the
# autopilot endpoints, wired to a DIFFERENT service singleton) was removed —
# it made autopilot/set_enabled invisible to autopilot/status. The canonical
# autopilot endpoints live in ``api/pi_agent_api.py`` (autopilot_db service).
api.add_router("", router)
api.add_router("", ideas_router)
api.add_router("", workflow_router)

# api.urls returns a 3-tuple (urlpatterns, app_name, namespace); include()
# needs a 2-tuple + namespace (same pattern as energy_hub).
urlpatterns = [path("", include((api.urls[0], api.urls[1]), namespace=api.urls[2]))]
