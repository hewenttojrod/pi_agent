"""Module registration metadata for pi_agent."""

from src.registry.module_registration import ModuleRegistration

MODULE_REGISTRATION = ModuleRegistration(
    name="pi_agent",
    app_config="server.apps.PiAgentConfig",
    urls=None,
    api_router="server.api_urls",
    schedule_task=None,
)
