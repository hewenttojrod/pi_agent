import type { ModuleRoute, SidebarNavItem } from "@app-types/navigation";

export const routes: ModuleRoute[] = [
  {
    path: "/pi-agent",
    load: () => import("./home").then((m) => ({ default: m.PiAgentHome })),
  },
  {
    path: "/pi-agent/chat/:sessionId",
    load: () => import("./chat").then((m) => ({ default: m.PiAgentChat })),
  },
  {
    path: "/pi-agent/admin",
    load: () =>
      import("./dashboard").then((m) => ({ default: m.PiAgentDashboard })),
  },
  {
    path: "/pi-agent/ideas",
    load: () => import("./ideas").then((m) => ({ default: m.PiAgentIdeas })),
  },
  {
    path: "/pi-agent/ideas/:ideaId",
    load: () =>
      import("./ideas-detail").then((m) => ({ default: m.PiAgentIdeaDetail })),
  },
  {
    path: "/pi-agent/workflows",
    load: () =>
      import("./workflows").then((m) => ({ default: m.PiAgentWorkflows })),
  },
  {
    path: "/pi-agent/workflow-editor/:wfId?",
    load: () =>
      import("./workflow-editor").then((m) => ({
        default: m.PiAgentWorkflowEditor,
      })),
  },
];

// "Pi Agent" is a group (the sidebar renders items with `children` as an
// expandable submenu, not as a direct link), so the two pages live under it:
//   Sessions   -> /pi-agent               (create / list / drive a session)
//   Admin      -> /pi-agent/admin         (live harness-state dashboard, P3)
export const navItem: SidebarNavItem = {
  id: "pi-agent",
  title: "Pi Agent",
  order: 1200,
  section: "module",
  children: [
    {
      id: "pi-agent-sessions",
      title: "Sessions",
      path: "/pi-agent",
      order: 1000,
      section: "module",
    },
    {
      id: "pi-agent-admin",
      title: "Admin",
      path: "/pi-agent/admin",
      order: 2000,
      section: "module",
    },
    {
      id: "pi-agent-ideas",
      title: "Ideas",
      path: "/pi-agent/ideas",
      order: 3000,
      section: "module",
    },
    {
      id: "pi-agent-workflows",
      title: "Workflows",
      path: "/pi-agent/workflows",
      order: 4000,
      section: "module",
    },
  ],
};
