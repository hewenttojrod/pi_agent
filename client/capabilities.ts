/**
 * pi_agent client — capabilities + panel data (P0/P1).
 *
 * The dashboard is driven by the bridge's capabilities manifest (GET
 * /api/pi_agent/capabilities) rather than hardcoded panel names: it discovers
 * which panels the bridge exposes and renders each one. When the bridge gains
 * a new panel, the dashboard shows it with no client change.
 *
 * Efficiency: the manifest (panel structure + tooling) and /api/visibility
 * (bridge/lock + all panel data) are fetched in parallel (2 requests). Each
 * panel's data is taken from visibility when present (same data, one request);
 * panels not in visibility fall back to /api/pi_agent/panels/:id. `useCapabilities`
 * refreshes on an interval (default 5s, toggleable) — a live status board.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { pi } from "./api";
import type { Capabilities, CapPanel, LockState, VisBridge } from "./types";

export interface DashboardState {
  capabilities: Capabilities | null;
  /** panelId -> that panel's data (or { error } on failure). */
  panels: Record<string, Record<string, unknown>>;
  bridge: VisBridge | null;
  lock: LockState | null;
  loading: boolean;
  error: string | null;
  updatedAt: number | null;
  refreshing: boolean;
}

export interface UseCapabilities extends DashboardState {
  refresh: () => Promise<void>;
}

export function useCapabilities(
  auto: boolean,
  intervalMs = 5000,
): UseCapabilities {
  const [state, setState] = useState<DashboardState>({
    capabilities: null,
    panels: {},
    bridge: null,
    lock: null,
    loading: true,
    error: null,
    updatedAt: null,
    refreshing: false,
  });
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    setState((s) => ({ ...s, refreshing: true }));
    try {
      // Manifest (structure + tooling) and visibility (bridge/lock + data) in
      // parallel. visibility may be missing (e.g. not yet built) — the panels
      // then fall back to their own endpoints.
      const [caps, vis] = await Promise.all([
        pi.capabilities(),
        pi.visibility().catch(() => null),
      ]);
      const panels: Record<string, Record<string, unknown>> = {};
      const visAny = vis as null | Record<string, unknown>;
      await Promise.all(
        caps.panels.map(async (p: CapPanel) => {
          const inVis =
            visAny && typeof visAny === "object" && p.id in visAny
              ? (visAny as Record<string, unknown>)[p.id]
              : undefined;
          if (inVis !== undefined) {
            panels[p.id] = inVis as Record<string, unknown>;
            return;
          }
          try {
            panels[p.id] = await pi.panel(p.id);
          } catch {
            panels[p.id] = { error: "failed to load" };
          }
        }),
      );
      setState({
        capabilities: caps,
        panels,
        bridge: (vis as { bridge?: VisBridge } | null)?.bridge ?? null,
        lock: (vis as { lock?: LockState } | null)?.lock ?? null,
        loading: false,
        error: null,
        updatedAt: Date.now(),
        refreshing: false,
      });
    } catch (e) {
      setState((s) => ({
        ...s,
        error: (e as Error).message,
        loading: false,
        refreshing: false,
      }));
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [refresh]);

  useEffect(() => {
    if (auto) timer.current = setInterval(() => void refresh(), intervalMs);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [auto, refresh, intervalMs]);

  return { ...state, refresh };
}
