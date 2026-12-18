import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { projectStepPath, toRunState, type ProjectRecord } from '../api/projects';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ProjectNameDialog } from '../components/ProjectNameDialog';
import { Stepper } from '../components/Stepper';
import { ErrorBox, Loading } from '../components/ui';
import {
  useCreateProject,
  useDeleteProject,
  useProject,
  useProjects,
  useProjectSync,
  useRenameProject,
} from '../state/projects';
import { Review } from './Review';
import { Step1Design } from './Step1Design';
import { Step2Cost } from './Step2Cost';
import { Step3Timeline } from './Step3Timeline';
import { Step4Performance } from './Step4Performance';

/** Loads one project by URL `:projectId`, renders the workspace bar + stepper,
 *  and mounts the C01–C04 wizard pages keyed by project ID so switching projects
 *  never leaks local step state. */
export function ProjectWorkspace() {
  const { projectId } = useParams<{ projectId: string }>();
  const projectQuery = useProject(projectId);

  if (!projectId) return <Navigate to="/projects" replace />;

  if (projectQuery.isPending) {
    return (
      <div className="container">
        <Loading what="Loading project" />
      </div>
    );
  }

  if (projectQuery.isError) {
    const notFound =
      projectQuery.error instanceof ApiError &&
      (projectQuery.error.status === 404 || projectQuery.error.status === 422);
    if (notFound) {
      return (
        <div className="container">
          <div className="card stack">
            <div>
              <span className="chip critical">Not found</span>
              <h1 style={{ marginTop: '0.6rem' }}>Project not found</h1>
              <p className="muted" style={{ marginTop: '0.4rem' }}>
                This project may have been deleted or belongs to a different account.
              </p>
            </div>
            <div>
              <Link to="/projects" className="btn primary">
                ← Back to projects
              </Link>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="container">
        <ErrorBox error={projectQuery.error} onRetry={() => projectQuery.refetch()} />
      </div>
    );
  }

  return <LoadedWorkspace key={projectQuery.data.id} project={projectQuery.data} />;
}

function LoadedWorkspace({ project }: { project: ProjectRecord }) {
  const nav = useNavigate();
  const projectsQuery = useProjects(true);
  const createMutation = useCreateProject();
  const renameMutation = useRenameProject();
  const deleteMutation = useDeleteProject();
  const { update, clearSteps, saveStatus, retrySave } = useProjectSync(project.id);

  const run = useMemo(() => toRunState(project), [project]);

  // Inline quick-rename state
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(project.name);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Switcher menu state
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement>(null);

  // Dialogs
  const [creating, setCreating] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    if (editingName) {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    }
  }, [editingName]);

  useEffect(() => {
    if (!switcherOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSwitcherOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [switcherOpen]);

  const startInlineRename = () => {
    setDraftName(project.name);
    setEditingName(true);
    setSwitcherOpen(false);
  };

  const commitInlineRename = async () => {
    const cleaned = draftName.trim();
    setEditingName(false);
    if (!cleaned || cleaned === project.name) {
      setDraftName(project.name);
      return;
    }
    try {
      await renameMutation.mutateAsync({ id: project.id, name: cleaned });
    } catch {
      setDraftName(project.name);
    }
  };

  const handleCreateProject = async (name: string) => {
    try {
      const created = await createMutation.mutateAsync({ name });
      setCreating(false);
      setSwitcherOpen(false);
      nav(`/projects/${created.id}/step/1`);
    } catch {
      // Displayed inside ProjectNameDialog
    }
  };

  const cancelClear = useCallback(() => setConfirmingClear(false), []);
  const handleClearSteps = () => {
    setConfirmingClear(false);
    clearSteps();
    nav(`/projects/${project.id}/step/1`);
  };

  const cancelDelete = useCallback(() => {
    if (!deleteMutation.isPending) setConfirmingDelete(false);
  }, [deleteMutation.isPending]);
  const handleDeleteProject = async () => {
    try {
      await deleteMutation.mutateAsync(project.id);
      setConfirmingDelete(false);
      nav('/projects', { replace: true });
    } catch {
      setConfirmingDelete(false);
    }
  };

  const allProjects = projectsQuery.data ?? [];

  return (
    <>
      <div className="pj-bar">
        <div className="pj-bar-left">
          <Link to="/projects" className="pj-back">
            ← Projects
          </Link>
          <span className="pj-sep" aria-hidden>
            /
          </span>

          {editingName ? (
            <form
              className="pj-inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                void commitInlineRename();
              }}
            >
              <input
                ref={nameInputRef}
                type="text"
                maxLength={120}
                aria-label="Project name"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={() => void commitInlineRename()}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setDraftName(project.name);
                    setEditingName(false);
                  }
                }}
              />
            </form>
          ) : (
            <button
              type="button"
              className="pj-title-btn"
              onClick={startInlineRename}
              title="Click to rename project"
            >
              <span>{project.name}</span>
              <span className="pj-edit-hint">Rename</span>
            </button>
          )}

          <div className="pj-switcher" ref={switcherRef}>
            <button
              type="button"
              className="ghost sm"
              aria-expanded={switcherOpen}
              aria-haspopup="menu"
              onClick={() => setSwitcherOpen((o) => !o)}
            >
              Switch ▾
            </button>
            {switcherOpen && (
              <div className="pj-menu" role="menu">
                <div className="pj-menu-head">
                  <span className="eyebrow dim">Your projects ({allProjects.length})</span>
                </div>
                <div className="pj-menu-list">
                  {allProjects.map((p) => {
                    const active = p.id === project.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="menuitem"
                        className={`pj-menu-item${active ? ' active' : ''}`}
                        onClick={() => {
                          setSwitcherOpen(false);
                          if (!active) nav(projectStepPath(p.id, p.furthest_step));
                        }}
                      >
                        <span className="pj-menu-name">{p.name}</span>
                        <span className="pj-menu-meta">
                          {active ? 'Current' : `Step 0${Math.min(p.furthest_step, 4)}`}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="pj-menu-foot">
                  <button
                    type="button"
                    role="menuitem"
                    className="pj-menu-action"
                    onClick={() => {
                      setSwitcherOpen(false);
                      createMutation.reset();
                      setCreating(true);
                    }}
                  >
                    + New project
                  </button>
                  <Link
                    to="/projects"
                    role="menuitem"
                    className="pj-menu-action"
                    onClick={() => setSwitcherOpen(false)}
                  >
                    Manage all projects
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="pj-bar-right">
          {saveStatus === 'saving' && <span className="pj-save">Saving…</span>}
          {saveStatus === 'saved' && <span className="pj-save ok">Saved</span>}
          {saveStatus === 'error' && (
            <span className="pj-save err">
              Save failed ·{' '}
              <button type="button" className="ghost sm" onClick={retrySave}>
                Retry
              </button>
            </span>
          )}
          <button type="button" className="ghost sm" onClick={() => setConfirmingClear(true)}>
            Reset stages
          </button>
          <button
            type="button"
            className="ghost sm danger-text"
            onClick={() => setConfirmingDelete(true)}
          >
            Delete
          </button>
        </div>
      </div>

      <Stepper projectId={project.id} run={run} />

      <div className="container">
        {renameMutation.isError && (
          <div style={{ marginBottom: '1rem' }}>
            <ErrorBox error={renameMutation.error} onRetry={() => renameMutation.reset()} />
          </div>
        )}
        {deleteMutation.isError && (
          <div style={{ marginBottom: '1rem' }}>
            <ErrorBox error={deleteMutation.error} onRetry={() => deleteMutation.reset()} />
          </div>
        )}

        <Routes>
          <Route index element={<Navigate to={projectStepPath(project.id, project.furthest_step)} replace />} />
          <Route path="step/1" element={<Step1Design key={project.id} run={run} update={update} />} />
          <Route path="step/2" element={<Step2Cost key={project.id} run={run} update={update} />} />
          <Route path="step/3" element={<Step3Timeline key={project.id} run={run} update={update} />} />
          <Route path="step/4" element={<Step4Performance key={project.id} run={run} update={update} />} />
          <Route path="review" element={<Review key={project.id} run={run} />} />
          <Route path="*" element={<Navigate to={projectStepPath(project.id, project.furthest_step)} replace />} />
        </Routes>
      </div>

      {creating && (
        <ProjectNameDialog
          mode="create"
          initialName={`Project ${allProjects.length + 1}`}
          pending={createMutation.isPending}
          error={createMutation.error}
          onSubmit={handleCreateProject}
          onCancel={() => setCreating(false)}
        />
      )}

      {confirmingClear && (
        <ConfirmDialog
          title={`Reset pipeline data for "${project.name}"?`}
          confirmLabel="Reset stages"
          cancelLabel="Keep progress"
          onConfirm={handleClearSteps}
          onCancel={cancelClear}
        >
          <p>
            This clears the saved design, cost estimate, timeline, and site progress inside this
            project so you can start again from Step 1. Your project name and other projects will
            not be affected.
          </p>
        </ConfirmDialog>
      )}

      {confirmingDelete && (
        <ConfirmDialog
          title={`Delete "${project.name}"?`}
          confirmLabel={deleteMutation.isPending ? 'Deleting…' : 'Delete project'}
          cancelLabel="Keep project"
          onConfirm={handleDeleteProject}
          onCancel={cancelDelete}
        >
          <p>
            This permanently deletes this project and all of its saved pipeline outputs from your
            account.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
