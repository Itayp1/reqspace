import { copyText } from '../../utils/clipboard';
import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Circle, MinusCircle, Lock, Copy, RefreshCw } from 'lucide-react';
import api from '../../api/axios';
import { apiErrorMessage } from '../../utils/apiError';
import { useToastStore } from '../../store/toastStore';
import { OAUTH_LABELS, type OAuthProvider } from '../../utils/oauth';

// Read-only view of GET /api/admin/environment. Every value arrives already masked by the server.
interface EnvRow { name: string; group: string; description: string; sensitive: boolean; status: 'set' | 'default' | 'not_set'; value: string | null }
interface Feature { id: string; group: string; label: string; configured: boolean; detail: string }
interface ServerEnv {
  generatedAt: string;
  runtime: { version: string; nodeEnv: string | null; nodeVersion: string; platform: string; port: number; uptimeSec: number; offlineMode: boolean };
  database: { dialect: string; source: string; target: string };
  redis: { source: 'env' | 'settings' | 'none'; adapter: 'off' | 'active' | 'failed'; target: string | null; error: string | null };
  features: Feature[];
  env: EnvRow[];
}

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
const STATUS = {
  set: { label: 'Set', Icon: CheckCircle2, cls: 'text-success' },
  default: { label: 'Default', Icon: Circle, cls: 'text-text-muted' },
  not_set: { label: 'Not configured', Icon: MinusCircle, cls: 'text-text-muted' },
} as const;
type Filter = 'all' | 'set' | 'unset';

function Card({ id, title, ok, status, target }: { id: string; title: string; ok: boolean; status: string; target?: string | null }) {
  const Icon = ok ? CheckCircle2 : MinusCircle;
  return (
    <div data-testid={`server-card-${id}`} className="p-4 border border-border rounded-lg bg-surface min-w-0">
      <div className="text-xs font-semibold uppercase text-text-muted">{title}</div>
      <div data-testid={`server-card-${id}-status`} className={`mt-1 flex items-center gap-1.5 text-sm font-medium ${ok ? 'text-success' : 'text-text-muted'}`}>
        <Icon size={14} aria-hidden="true" />{status}
      </div>
      {target && <div className="mt-1 font-mono text-xs text-text-muted truncate" title={target}>{target}</div>}
    </div>
  );
}

export function ServerEnvPanel() {
  const addToast = useToastStore((s) => s.addToast);
  const [data, setData] = useState<ServerEnv | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setData((await api.get('/admin/environment')).data);
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load the server environment'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const groups = useMemo(() => {
    const term = q.trim().toLowerCase();
    const rows = (data?.env || []).filter((r) =>
      (!term || r.name.toLowerCase().includes(term)) &&
      (filter === 'all' || (filter === 'set' ? r.status !== 'not_set' : r.status === 'not_set')));
    const map = new Map<string, EnvRow[]>();
    for (const r of rows) map.set(r.group, [...(map.get(r.group) || []), r]);
    return [...map.entries()];
  }, [data, q, filter]);

  if (error) {
    return (
      <div role="alert" data-testid="server-env-error" className="p-4 border border-border rounded-lg text-sm">
        {error} <button data-testid="server-env-retry" onClick={load} className={`ml-2 underline ${FOCUS}`}>Retry</button>
      </div>
    );
  }
  if (!data) return <div className="text-text-muted text-sm">Loading…</div>;

  const { runtime, database, redis } = data;
  // The server capitalises the provider id ("Github"); use the app's own brand labels ("GitHub").
  const features = data.features.map((f) => {
    const brand = f.id.startsWith('oauth-') && f.id !== 'oauth-custom' ? OAUTH_LABELS[f.id.slice(6) as OAuthProvider] : undefined;
    return brand ? { ...f, label: brand } : f;
  });
  const sso = features.filter((f) => f.id.startsWith('oauth-') && f.configured).map((f) => f.label);
  const smtp = features.find((f) => f.id === 'smtp');
  const redisStatus = redis.source === 'none' ? 'Not configured' : redis.adapter === 'active' ? 'Connected' : redis.adapter === 'failed' ? 'Unreachable' : 'Configured (restart to apply)';

  return (
    <div data-testid="server-env-panel" className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-bold text-lg">Server</span>
        <span className="text-text-muted">v{runtime.version} · {runtime.nodeEnv || 'no NODE_ENV'} · API :{runtime.port} · Node {runtime.nodeVersion}{runtime.offlineMode ? ' · offline' : ''} · checked {new Date(data.generatedAt).toLocaleTimeString()}</span>
        <button data-testid="server-env-refresh" onClick={load} disabled={loading} className={`ml-auto flex items-center gap-1.5 border border-border rounded px-3 py-1.5 hover:bg-surface disabled:opacity-50 ${FOCUS}`}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" />Refresh
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card id="db" title="Database" ok={database.dialect !== 'unknown'} status={database.dialect} target={database.target} />
        <Card id="redis" title="Redis" ok={redis.adapter === 'active'} status={redisStatus} target={redis.error ? `${redis.target} — ${redis.error}` : redis.target} />
        <Card id="smtp" title="SMTP" ok={!!smtp?.configured} status={smtp?.configured ? 'Configured' : 'Not configured'} target={smtp?.configured ? smtp.detail : null} />
        <Card id="sso" title="Single sign-on" ok={sso.length > 0} status={sso.length ? sso.join(', ') : 'Not configured'} />
      </div>

      <div>
        <h3 className="font-bold mb-2">Features</h3>
        <ul className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
          {features.map((f) => {
            const Icon = f.configured ? CheckCircle2 : MinusCircle;
            return (
              <li key={f.id} data-testid={`server-feature-${f.id}`} className="flex items-start gap-2 min-w-0">
                <Icon size={14} aria-hidden="true" className={`mt-0.5 shrink-0 ${f.configured ? 'text-success' : 'text-text-muted'}`} />
                <span className="font-medium">{f.label}</span>
                <span className="sr-only">{f.configured ? 'on' : 'off'}</span>
                <span className="text-text-muted truncate" title={f.detail}>{f.detail}</span>
              </li>
            );
          })}
        </ul>
      </div>

      <div>
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <h3 className="font-bold">Environment variables</h3>
          <input data-testid="server-env-search" aria-label="Search variables" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search variables…" className={`p-2 border border-border rounded bg-background text-sm w-56 ${FOCUS}`} />
          <div role="radiogroup" aria-label="Show" className="flex border border-border rounded overflow-hidden text-sm">
            {(['all', 'set', 'unset'] as Filter[]).map((f) => (
              <button key={f} role="radio" aria-checked={filter === f} data-testid={`server-env-filter-${f}`} onClick={() => setFilter(f)}
                className={`px-3 py-1.5 ${FOCUS} ${filter === f ? 'bg-primary-strong text-white' : 'hover:bg-surface'}`}>
                {f === 'all' ? 'All' : f === 'set' ? 'Set' : 'Not configured'}
              </button>
            ))}
          </div>
        </div>

        {groups.length === 0 && (
          <div data-testid="server-env-empty" className="text-sm text-text-muted">
            No variables match{q ? ` “${q}”` : ''}. <button onClick={() => { setQ(''); setFilter('all'); }} className={`underline ${FOCUS}`}>Clear</button>
          </div>
        )}

        {groups.map(([group, rows]) => (
          <div key={group} data-testid={`server-env-group-${group}`} className="mb-4">
            <div className="text-xs font-semibold uppercase text-text-muted mb-1">{group} ({rows.length})</div>
            <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-sm table-fixed">
              <tbody>
                {rows.map((r) => {
                  const s = STATUS[r.status];
                  return (
                    <tr key={r.name} data-testid={`server-env-row-${r.name}`} data-status={r.status} data-sensitive={String(r.sensitive)} className="border-t border-border">
                      <td className="py-2 pr-3 w-1/4 font-mono truncate" title={r.description}>{r.name}</td>
                      <td className={`py-2 pr-3 w-36 ${s.cls}`}><span className="flex items-center gap-1.5"><s.Icon size={14} aria-hidden="true" />{s.label}</span></td>
                      <td className="py-2 pr-3 min-w-0">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span data-testid={`server-env-value-${r.name}`} className={`font-mono truncate ${r.status === 'set' ? '' : 'text-text-muted'}`} title={r.value || ''}>{r.value ?? '—'}</span>
                          {r.sensitive && r.status === 'set' && <Lock size={12} aria-label="Sensitive" className="shrink-0 text-text-muted" />}
                        </span>
                      </td>
                      <td className="py-2 w-10 text-right">
                        {!r.sensitive && r.status === 'set' && r.value && (
                          <button data-testid={`server-env-copy-${r.name}`} aria-label={`Copy ${r.name}`} className={`p-1 rounded hover:bg-surface ${FOCUS}`}
                            onClick={() => void copyText(r.value!).then((ok) => { if (ok) addToast('success', 'Copied'); })}>
                            <Copy size={14} aria-hidden="true" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          </div>
        ))}
      </div>
    </div>
  );
}
