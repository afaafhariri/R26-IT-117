/** Pure helpers for wizard step progress, plus cleanup of legacy browser-only
 *  single-run storage from earlier versions. */

import type { RunState } from '../types';

const LEGACY_KEYS = ['r26.run', 'r26.run.owner'];

export function clearLegacyRunStorage() {
  try {
    for (const key of LEGACY_KEYS) localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** Highest step whose prerequisites are met (1-4); 5 means review is reachable. */
export function furthestStep(run: RunState): number {
  if (run.step4?.c04ProjectId) return 5;
  if (run.step3?.schedulePayload) return 4;
  if (run.step2?.estimate) return 3;
  if (run.step1?.buildingSchema) return 2;
  return 1;
}

export function isStepUnlocked(run: RunState, step: number): boolean {
  return step <= furthestStep(run);
}
