/** Gateway /api/projects client and helpers for mapping between server records
 *  and the wizard's RunState shape. */

import { del, get, patch, post } from './client';
import type { RunState } from '../types';

export type ProjectStateData = Pick<RunState, 'step1' | 'step2' | 'step3' | 'step4'>;

export interface ProjectSummary {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  furthest_step: number;
  district: string | null;
  province: string | null;
  finish_grade: string | null;
  floors: number | null;
  floor_area_sqm: number | null;
  total_lkr: number | null;
  duration_weeks: number | null;
}

export interface ProjectRecord extends ProjectSummary {
  state: ProjectStateData;
}

export function toRunState(project: ProjectRecord): RunState {
  return {
    runId: project.id,
    projectName: project.name,
    updatedAt: project.updated_at,
    step1: project.state?.step1,
    step2: project.state?.step2,
    step3: project.state?.step3,
    step4: project.state?.step4,
  };
}

export function extractProjectState(run: RunState): ProjectStateData {
  const state: ProjectStateData = {};
  if (run.step1 !== undefined) state.step1 = run.step1;
  if (run.step2 !== undefined) state.step2 = run.step2;
  if (run.step3 !== undefined) state.step3 = run.step3;
  if (run.step4 !== undefined) state.step4 = run.step4;
  return state;
}

/** URL for a step (1–4) or review (5) inside a project. */
export function projectStepPath(projectId: string, step: number): string {
  if (step >= 5) return `/projects/${projectId}/review`;
  const clamped = Math.max(1, Math.min(4, Math.floor(step)));
  return `/projects/${projectId}/step/${clamped}`;
}

export const listProjects = () => get<ProjectSummary[]>('projects', '');

export const getProject = (id: string) => get<ProjectRecord>('projects', `/${id}`);

export const createProject = (input?: { name?: string; state?: ProjectStateData }) =>
  post<ProjectRecord>('projects', '', input ?? {});

export const updateProject = (
  id: string,
  body: { name?: string; state?: ProjectStateData },
) => patch<ProjectSummary>('projects', `/${id}`, body);

export const deleteProject = async (id: string): Promise<void> => {
  await del<null>('projects', `/${id}`);
};
