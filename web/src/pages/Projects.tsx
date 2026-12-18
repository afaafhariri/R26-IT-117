import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { projectStepPath, type ProjectSummary } from '../api/projects';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ProjectNameDialog } from '../components/ProjectNameDialog';
import { ErrorBox, Loading, dateStr, lkr, num, titleCase } from '../components/ui';
import {
  useCreateProject,
  useDeleteProject,
  useProjects,
  useRenameProject,
} from '../state/projects';

const PIPELINE_STAGES = [
  { step: 1, code: 'C01', label: 'Design' },
  { step: 2, code: 'C02', label: 'Cost' },
  { step: 3, code: 'C03', label: 'Timeline' },
  { step: 4, code: 'C04', label: 'Site' },
] as const;

function stageStatus(furthest: number): { label: string; tone: string } {
  if (furthest >= 5) return { label: 'Monitoring active', tone: 'nominal' };
  if (furthest === 4) return { label: 'Stage 04 · Site setup', tone: 'review' };
  if (furthest === 3) return { label: 'Stage 03 · Timeline', tone: '' };
  if (furthest === 2) return { label: 'Stage 02 · Costing', tone: '' };
  return { label: 'Stage 01 · Draft', tone: '' };
}

export function Projects() {
  const nav = useNavigate();
  const projectsQuery = useProjects(true);
  const createMutation = useCreateProject();
  const renameMutation = useRenameProject();
  const deleteMutation = useDeleteProject();

  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<ProjectSummary | null>(null);
  const [deleting, setDeleting] = useState<ProjectSummary | null>(null);

  const projects = projectsQuery.data;

  const filtered = useMemo(() => {
    const list = projects ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((p) => {
      const hay = [p.name, p.district ?? '', p.province ?? '', p.finish_grade ?? '']
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [projects, search]);

  const projectCount = projects?.length ?? 0;

  const handleCreate = async (name: string) => {
    try {
      const created = await createMutation.mutateAsync({ name });
      setCreating(false);
      nav(`/projects/${created.id}/step/1`);
    } catch {
      // Error surfaced inside dialog via createMutation.error.
    }
  };

  const handleRename = async (name: string) => {
    if (!renaming) return;
    try {
      await renameMutation.mutateAsync({ id: renaming.id, name });
      setRenaming(null);
    } catch {
      // Error surfaced inside dialog via renameMutation.error.
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await deleteMutation.mutateAsync(deleting.id);
      setDeleting(null);
    } catch {
      // Error shown in banner below.
    }
  };

  return (
    <div className="cs">
      <div className="cs-head">
        <div>
          <span className="chip ink">Workspace // Projects</span>
          <h1>Your construction projects</h1>
          <div className="meta">
            {projectsQuery.isPending
              ? 'Loading workspace…'
              : `${projectCount} project${projectCount === 1 ? '' : 's'} · independent C01–C04 pipelines saved to your account`}
          </div>
        </div>
        <div className="cs-head-side">
          <div className="btn-row">
            {projectCount > 0 && (
              <input
                type="search"
                className="pj-search"
                placeholder="Filter by name or district…"
                aria-label="Filter projects"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            <button
              className="primary"
              onClick={() => {
                createMutation.reset();
                setCreating(true);
              }}
            >
              + New project
            </button>
          </div>
        </div>
      </div>

      {deleteMutation.isError && (
        <ErrorBox error={deleteMutation.error} onRetry={() => deleteMutation.reset()} />
      )}

      {projectsQuery.isPending && <Loading what="Loading your projects" />}
      {projectsQuery.isError && (
        <ErrorBox error={projectsQuery.error} onRetry={() => projectsQuery.refetch()} />
      )}

      {!projectsQuery.isPending && !projectsQuery.isError && projectCount === 0 && (
        <section className="pj-empty">
          <span className="eyebrow">Empty workspace</span>
          <h2>Start your first BuildWise project</h2>
          <p>
            Each project keeps its own cadastral floor plan, BOQ cost estimate, critical-path
            timeline, and site performance tracking — create as many designs or site alternatives as
            you need.
          </p>
          <div className="pj-empty-stages">
            {PIPELINE_STAGES.map((s) => (
              <div key={s.code}>
                <span className="eyebrow dim">{s.code}</span>
                <b>{s.label}</b>
              </div>
            ))}
          </div>
          <div>
            <button
              className="primary"
              onClick={() => {
                createMutation.reset();
                setCreating(true);
              }}
            >
              + Create your first project
            </button>
          </div>
        </section>
      )}

      {!projectsQuery.isPending && !projectsQuery.isError && projectCount > 0 && (
        <>
          {filtered.length === 0 ? (
            <div className="card">
              <p className="faint" style={{ margin: 0 }}>
                No projects match "{search.trim()}".{' '}
                <button className="ghost sm" onClick={() => setSearch('')}>
                  Clear filter
                </button>
              </p>
            </div>
          ) : (
            <div className="pj-grid">
              {filtered.map((project) => {
                const status = stageStatus(project.furthest_step);
                const openPath = projectStepPath(project.id, project.furthest_step);
                const location = [project.district, project.province].filter(Boolean).join(', ');
                return (
                  <article className="pj-card" key={project.id}>
                    <div className="between">
                      <span className={`chip ${status.tone}`}>{status.label}</span>
                      <span className="faint" style={{ fontSize: '0.75rem' }}>
                        Updated {dateStr(project.updated_at)}
                      </span>
                    </div>

                    <div className="pj-card-head">
                      <h2>
                        <Link to={openPath}>{project.name}</Link>
                      </h2>
                      <div className="pj-card-sub">
                        {location || 'Cadastral plan not uploaded yet'}
                        {project.finish_grade ? ` · ${titleCase(project.finish_grade)} grade` : ''}
                      </div>
                    </div>

                    <div className="pj-progress" aria-label="Pipeline stages">
                      {PIPELINE_STAGES.map((stage) => {
                        const completed = stage.step < project.furthest_step;
                        const active = stage.step === project.furthest_step;
                        return (
                          <div
                            key={stage.code}
                            className={`pj-seg${completed ? ' done' : active ? ' active' : ''}`}
                            title={`${stage.code} ${stage.label}: ${
                              completed ? 'completed' : active ? 'current step' : 'pending'
                            }`}
                          >
                            <span>{stage.code}</span>
                          </div>
                        );
                      })}
                    </div>

                    <dl className="pj-metrics">
                      <div>
                        <dt>Floor area</dt>
                        <dd>
                          {project.floor_area_sqm !== null
                            ? `${num(project.floor_area_sqm, 0)} m²`
                            : '—'}
                          {project.floors ? ` · ${project.floors}F` : ''}
                        </dd>
                      </div>
                      <div>
                        <dt>Est. cost</dt>
                        <dd>{project.total_lkr !== null ? lkr(project.total_lkr, true) : '—'}</dd>
                      </div>
                      <div>
                        <dt>Duration</dt>
                        <dd>
                          {project.duration_weeks !== null
                            ? `${num(project.duration_weeks, 1)} wk`
                            : '—'}
                        </dd>
                      </div>
                    </dl>

                    <footer className="pj-card-foot">
                      <Link to={openPath} className="btn sm-link">
                        Open →
                      </Link>
                      <div className="btn-row">
                        <button
                          type="button"
                          className="ghost sm"
                          onClick={() => {
                            renameMutation.reset();
                            setRenaming(project);
                          }}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className="ghost sm danger-text"
                          onClick={() => {
                            deleteMutation.reset();
                            setDeleting(project);
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </footer>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {creating && (
        <ProjectNameDialog
          mode="create"
          initialName={`Project ${projectCount + 1}`}
          pending={createMutation.isPending}
          error={createMutation.error}
          onSubmit={handleCreate}
          onCancel={() => setCreating(false)}
        />
      )}

      {renaming && (
        <ProjectNameDialog
          mode="rename"
          initialName={renaming.name}
          pending={renameMutation.isPending}
          error={renameMutation.error}
          onSubmit={handleRename}
          onCancel={() => setRenaming(null)}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete "${deleting.name}"?`}
          confirmLabel={deleteMutation.isPending ? 'Deleting…' : 'Delete project'}
          cancelLabel="Keep project"
          onConfirm={handleDelete}
          onCancel={() => {
            if (!deleteMutation.isPending) setDeleting(null);
          }}
        >
          <p>
            This permanently removes the project and its saved design package, BOQ cost estimate,
            timeline, and site progress summary from your BuildWise account.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
