import { useLayoutEffect, useRef, useState } from "react";
import type { ProjectRoomEdit, VillageVenue, VillageZoneDraft } from "../../../shared/contracts/village.js";
import type { SupportNotice } from "../../shared/support-report.js";
export type DraftProjectRoomEdit = ProjectRoomEdit & { version?: string };
export type ProjectWorkspace = {
  revision: number | undefined;
  venue: VillageVenue | null;
  zones: VillageZoneDraft[];
  roomEdits: DraftProjectRoomEdit[];
  title: string;
  detail: string;

  dirty: boolean;
  busy: boolean;
  error: SupportNotice | null;
};
export function useProjectWorkspaces(
  key: string,
  initial: Omit<ProjectWorkspace, "busy" | "error" | "dirty">,
  seed: string,
) {
  const [drafts, setDrafts] = useState<Record<string, ProjectWorkspace>>({});
  const claims = useRef(new Map<string, object>()),
    requests = useRef(new Map<string, string>());
  const lifetime = useRef(true),
    lastSeed = useRef(seed);
  useLayoutEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (lastSeed.current !== seed) {
      lastSeed.current = seed;
      claims.current.clear();
      requests.current.clear();
      setDrafts({});
    }
  }, [seed]);
  const resolveDraft = (stored?: ProjectWorkspace): ProjectWorkspace =>
    stored && (stored.dirty || stored.revision === initial.revision)
      ? stored
      : { ...initial, busy: stored?.busy ?? false, error: stored?.error ?? null, dirty: false };
  const discard = () => {
    if (!lifetime.current || claims.current.has(key)) return;
    setDrafts((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };
  const field =
    <K extends keyof ProjectWorkspace>(name: K) =>
    (value: React.SetStateAction<ProjectWorkspace[K]>) => {
      if (!lifetime.current || lastSeed.current !== seed) return;
      setDrafts((current) => {
        const old = resolveDraft(current[key]);
        return {
          ...current,
          [key]: {
            ...old,
            ...(name !== "busy" && name !== "error" && name !== "dirty" ? { dirty: true } : {}),
            [name]:
              typeof value === "function"
                ? (value as (old: ProjectWorkspace[K]) => ProjectWorkspace[K])(old[name])
                : value,
          },
        };
      });
    };
  const begin = () => {
    if (!lifetime.current || claims.current.has(key)) return null;
    const token = {};
    claims.current.set(key, token);
    field("busy")(true);
    field("error")(null);
    const current = () => lifetime.current && lastSeed.current === seed && claims.current.get(key) === token;
    return {
      current,
      finish: () => {
        if (current()) {
          claims.current.delete(key);
          field("busy")(false);
        }
      },
    };
  };
  return { key, draft: resolveDraft(drafts[key]), discard, field, begin, requests };
}
