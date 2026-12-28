import type { ProjectLBConfig } from "./types";

export interface LBDraft {
  original: ProjectLBConfig;
  value: ProjectLBConfig;
}

function sameConfig(a: ProjectLBConfig, b: ProjectLBConfig) {
  return (Object.keys(a) as (keyof ProjectLBConfig)[]).every(key => a[key] === b[key]);
}

export function editLB(draft: LBDraft | null, current: ProjectLBConfig, value: ProjectLBConfig) {
  const original = draft?.original ?? current;
  return sameConfig(value, original) || sameConfig(value, current) ? null : { original, value };
}

export function lbFormState(draft: LBDraft | null, current: ProjectLBConfig) {
  const value = draft?.value ?? current;
  const conflict = !!draft && !sameConfig(draft.original, current);
  const path = value.health_path;
  const validPath = /^\/(?!\/)[^\s\\#]*$/u.test(path) && path.length <= 255
    && !Array.from(path).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
  const validCount = (n: number) => Number.isInteger(n) && n >= 1 && n <= 20;
  const valid = validPath && value.health_interval_seconds >= 0.5 && value.health_interval_seconds <= 300
    && validCount(value.failure_threshold) && validCount(value.success_threshold);
  return { value, conflict, validPath, canSave: !!draft && !conflict && valid };
}
