/** Loading skeleton: three lines, aria-busy, and after 3 s a "Still running" note. */
export function LoadingState({ stillRunning }: { stillRunning: boolean }) {
  return (
    <div className="state loading" aria-busy="true" role="status" aria-live="polite">
      <h1 className="visually-hidden">Loading the investigation</h1>
      <div className="skeleton-line" style={{ width: '92%' }} />
      <div className="skeleton-line" style={{ width: '78%' }} />
      <div className="skeleton-line" style={{ width: '64%' }} />
      {stillRunning && <p className="muted">Still running. The server is replaying the recorded steps against the real tools.</p>}
    </div>
  );
}

/** No recordings are committed. Names the command that makes one and where the README explains it. */
export function EmptyState() {
  return (
    <div className="state empty">
      <h1 className="state-title">No recorded runs yet</h1>
      <p>
        This site replays recorded model runs, and none are committed to this copy. Record one with <code>npm run record</code>; the README section on recording runs says how.
      </p>
    </div>
  );
}

/** A generic failure: a code the reader can quote, no stack and no path. */
export function ErrorState({ code, message, onRetry }: { code: string; message: string; onRetry: () => void }) {
  return (
    <div className="state error" role="alert">
      <h1 className="state-title">The investigation could not be loaded</h1>
      <p>{message}</p>
      <p className="small muted">
        Error code: <code>{code}</code>
      </p>
      <button type="button" className="button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}
