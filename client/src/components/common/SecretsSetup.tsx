import { CopyButton } from './CopyButton';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import api from '../../api/axios';

type SecretName = 'JWT_SECRET' | 'CERT_ENCRYPTION_KEY';
type Status = Record<SecretName, boolean>;

const DESCRIPTIONS: Record<SecretName, string> = {
  JWT_SECRET: 'Signs login sessions. Nobody can sign in until it is set.',
  CERT_ENCRYPTION_KEY: 'Encrypts the credentials stored in Settings (OAuth, SMTP, proxy, certificates).',
};
const BYTES: Record<SecretName, number> = { JWT_SECRET: 48, CERT_ENCRYPTION_KEY: 32 };

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Shown on the login page while a required secret is missing. Generate creates the value in this
// browser; nothing is sent to the server. Copy the line into the server's environment variables and restart it.
export default function SecretsSetup() {
  const [status, setStatus] = useState<Status | null>(null);
  const [generated, setGenerated] = useState<Partial<Record<SecretName, string>>>({});

  useEffect(() => {
    api.get<Status>('/bootstrap/status').then((res) => setStatus(res.data)).catch(() => setStatus(null));
  }, []);

  if (!status) return null;
  const missing = (Object.keys(status) as SecretName[]).filter((name) => !status[name]);
  if (missing.length === 0) return null;

  return (
    <div data-testid="secrets-setup" className="mb-4 rounded-md border border-warning bg-warning-subtle p-3 text-sm text-text">
      {missing.map((name) => {
        const line = generated[name] ? `${name}=${generated[name]}` : null;
        return (
          <div key={name} className="mb-2 last:mb-0">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-1.5 font-semibold text-warning"><TriangleAlert size={14} aria-hidden="true" className="shrink-0" />{name} is not set</div>
                <div>{DESCRIPTIONS[name]}</div>
              </div>
              {!line && (
                <button
                  type="button"
                  data-testid={`generate-${name}`}
                  onClick={() => setGenerated((g) => ({ ...g, [name]: randomHex(BYTES[name]) }))}
                  className="shrink-0 rounded bg-warning px-2 py-1 text-white hover:opacity-90"
                >
                  Generate
                </button>
              )}
            </div>
            {line && (
              <div data-testid={`generated-${name}`} className="mt-2">
                <div>Add this to the server&apos;s environment variables, then restart the server:</div>
                <code className="mt-1 block break-all rounded border border-border bg-background text-text p-2 font-mono text-xs select-all">{line}</code>
                <CopyButton text={line} className="mt-1 rounded border border-border bg-background px-2 py-0.5 text-xs hover:bg-hover" />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
