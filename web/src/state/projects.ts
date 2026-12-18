/** React Query hooks for multi-project management and serialized autosave. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import {
  createProject,
  deleteProject,
  extractProjectState,
  getProject,
  listProjects,
  toRunState,
  updateProject,
  type ProjectRecord,
  type ProjectStateData,
  type ProjectSummary,
} from '../api/projects';
import { furthestStep } from './runStore';
import type { RunState } from '../types';

export const PROJECTS_KEY = ['projects'] as const;
export const projectKey = (id: string) => ['projects', id] as const;

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

function toSummary(record: ProjectRecord): ProjectSummary {
  return {
    id: record.id,
    name: record.name,
    created_at: record.created_at,
    updated_at: record.updated_at,
    furthest_step: record.furthest_step,
    district: record.district,
    province: record.province,
    finish_grade: record.finish_grade,
    floors: record.floors,
    floor_area_sqm: record.floor_area_sqm,
    total_lkr: record.total_lkr,
    duration_weeks: record.duration_weeks,
  };
}

function upsertSummary(list: ProjectSummary[] | undefined, next: ProjectSummary): ProjectSummary[] {
  const rest = (list ?? []).filter((p) => p.id !== next.id);
  return [next, ...rest];
}

export function useProjects(enabled = true) {
  return useQuery({
    queryKey: PROJECTS_KEY,
    queryFn: listProjects,
    enabled,
    staleTime: 30_000,
  });
}

export function useProject(id: string | undefined) {
  return useQuery({
    queryKey: projectKey(id ?? ''),
    queryFn: () => getProject(id!),
    enabled: Boolean(id),
    staleTime: 30_000,
    retry: (count, err) => {
      if (err instanceof ApiError && (err.status === 404 || err.status === 422)) return false;
      return count < 2;
    },
  });
}

export function useCreateProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input?: { name?: string; state?: ProjectStateData }) => createProject(input),
    onSuccess: (created) => {
      queryClient.setQueryData(projectKey(created.id), created);
      queryClient.setQueryData<ProjectSummary[]>(PROJECTS_KEY, (prev) =>
        upsertSummary(prev, toSummary(created)),
      );
    },
  });
}

export function useRenameProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => updateProject(id, { name }),
    onSuccess: (summary) => {
      queryClient.setQueryData<ProjectRecord>(projectKey(summary.id), (prev) =>
        prev ? { ...prev, ...summary } : prev,
      );
      queryClient.setQueryData<ProjectSummary[]>(PROJECTS_KEY, (prev) =>
        upsertSummary(prev, summary),
      );
    },
  });
}

export function useDeleteProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteProject(id),
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: projectKey(id) });
      queryClient.setQueryData<ProjectSummary[]>(PROJECTS_KEY, (prev) =>
        (prev ?? []).filter((p) => p.id !== id),
      );
    },
  });
}

/** Optimistically updates the cached project and serializes PATCH writes to the
 *  gateway so rapid step updates never arrive out of order. */
export function useProjectSync(projectId: string) {
  const queryClient = useQueryClient();
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<unknown>(null);

  const inFlight = useRef(false);
  const pending = useRef<{ name?: string; state?: ProjectStateData } | null>(null);
  const failed = useRef<{ name?: string; state?: ProjectStateData } | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const flush = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      while (pending.current) {
        const payload = pending.current;
        pending.current = null;
        if (mounted.current) {
          setSaveStatus('saving');
          setSaveError(null);
        }
        try {
          const summary = await updateProject(projectId, payload);
          failed.current = null;
          queryClient.setQueryData<ProjectRecord>(projectKey(projectId), (prev) =>
            prev ? { ...prev, ...summary } : prev,
          );
          queryClient.setQueryData<ProjectSummary[]>(PROJECTS_KEY, (prev) =>
            upsertSummary(prev, summary),
          );
        } catch (err) {
          failed.current = payload;
          if (mounted.current) {
            setSaveError(err);
            setSaveStatus('error');
          }
          return;
        }
      }
      if (mounted.current) setSaveStatus('saved');
    } finally {
      inFlight.current = false;
      if (pending.current) void flush();
    }
  }, [projectId, queryClient]);

  const update = useCallback(
    (patch: Partial<RunState>) => {
      const current = queryClient.getQueryData<ProjectRecord>(projectKey(projectId));
      if (!current) return;

      const nextRun: RunState = {
        ...toRunState(current),
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      const nextState = extractProjectState(nextRun);
      const schema = nextRun.step1?.buildingSchema;
      const estimate = nextRun.step2?.estimate;
      const timeline = nextRun.step3?.timeline;

      const optimistic: ProjectRecord = {
        ...current,
        name: nextRun.projectName,
        updated_at: nextRun.updatedAt,
        furthest_step: furthestStep(nextRun),
        district: schema?.district ?? null,
        province: schema?.province ?? null,
        finish_grade: schema?.finish_grade ?? null,
        floors: schema?.floors ?? null,
        floor_area_sqm:
          estimate?.feeds_downstream?.floor_area_sqm ??
          (schema ? Math.round(schema.footprint_sqm * schema.floors * 100) / 100 : null),
        total_lkr: estimate?.summary?.total_lkr ?? null,
        duration_weeks: timeline?.total_project_duration_weeks ?? null,
        state: nextState,
      };

      queryClient.setQueryData(projectKey(projectId), optimistic);
      queryClient.setQueryData<ProjectSummary[]>(PROJECTS_KEY, (prev) =>
        upsertSummary(prev, toSummary(optimistic)),
      );

      const nextPayload: { name?: string; state?: ProjectStateData } = {
        ...(pending.current ?? {}),
        state: nextState,
      };
      if (patch.projectName !== undefined && patch.projectName.trim()) {
        nextPayload.name = patch.projectName.trim();
      }
      pending.current = nextPayload;
      void flush();
    },
    [flush, projectId, queryClient],
  );

  const retrySave = useCallback(() => {
    if (!failed.current) return;
    pending.current = { ...failed.current, ...(pending.current ?? {}) };
    failed.current = null;
    void flush();
  }, [flush]);

  const clearSteps = useCallback(() => {
    update({
      step1: undefined,
      step2: undefined,
      step3: undefined,
      step4: undefined,
    });
  }, [update]);

  return { update, clearSteps, saveStatus, saveError, retrySave };
}
