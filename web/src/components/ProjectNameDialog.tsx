import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';

/** Modal dialog for creating a new project or renaming an existing one. */
export function ProjectNameDialog({
  mode,
  initialName = '',
  pending = false,
  error,
  onSubmit,
  onCancel,
}: {
  mode: 'create' | 'rename';
  initialName?: string;
  pending?: boolean;
  error?: unknown;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    inputRef.current?.select();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, [onCancel, pending]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = name.trim();
    if (!cleaned) {
      setLocalError('Enter a project name.');
      inputRef.current?.focus();
      return;
    }
    if (cleaned.length > 120) {
      setLocalError('Project name must be 120 characters or fewer.');
      return;
    }
    setLocalError(null);
    onSubmit(cleaned);
  };

  const serverMessage =
    error instanceof ApiError
      ? error.message
      : error instanceof Error
        ? error.message
        : error
          ? String(error)
          : null;

  return (
    <div className="modal-backdrop confirm-backdrop" onClick={() => !pending && onCancel()}>
      <div
        className="confirm-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-name-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="between">
          <span className="chip ink">
            {mode === 'create' ? 'New project' : 'Rename project'}
          </span>
        </div>
        <h2 id="project-name-title">
          {mode === 'create' ? 'Create construction project' : 'Rename project'}
        </h2>
        <form className="stack" onSubmit={handleSubmit}>
          <label className="field">
            Project name
            <input
              ref={inputRef}
              type="text"
              maxLength={120}
              placeholder="e.g. Galle Coastal Residence"
              value={name}
              disabled={pending}
              onChange={(e) => {
                setName(e.target.value);
                if (localError) setLocalError(null);
              }}
            />
            <span className="field-hint">
              Used across design, BOQ exports, timeline schedules, and site reports.
            </span>
          </label>

          {(localError || serverMessage) && (
            <div className="alert error" role="alert">
              {localError ?? serverMessage}
            </div>
          )}

          <div className="confirm-actions">
            <button type="button" disabled={pending} onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={pending}>
              {pending
                ? mode === 'create'
                  ? 'Creating…'
                  : 'Saving…'
                : mode === 'create'
                  ? 'Create & open'
                  : 'Save name'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
