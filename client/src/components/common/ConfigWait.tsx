/** Shown by the sign-in and sign-up pages until the server's settings arrive. */
export function ConfigWait({ failed, busy, retry }: { failed: boolean; busy: boolean; retry: () => void }) {
  if (!failed) {
    return (
      <div role="status" data-testid="login-loading" className="flex items-center justify-center gap-2 py-4 text-sm text-text-muted">
        <span className="animate-spin motion-reduce:animate-none rounded-full h-4 w-4 border-t-2 border-b-2 border-primary" aria-hidden="true" />
        Loading…
      </div>
    );
  }
  return (
    <div data-testid="login-unreachable">
      <p role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-3 text-sm">Can't reach the server. Check your connection and try again.</p>
      <button type="button" data-testid="login-retry" disabled={busy} onClick={retry} className="w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2">
        {busy ? 'Trying…' : 'Try again'}
      </button>
    </div>
  );
}
