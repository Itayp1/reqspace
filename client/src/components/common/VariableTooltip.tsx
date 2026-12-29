import { createPortal } from 'react-dom';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useRequestStore } from '../../store/requestStore';
import { fileVariables, resolveAllVariables, resolveWithSource, type VarScope } from '../../utils/variables';
import { base64Size, sizeLabel } from '../../utils/saveVariable';
import { useFloating } from './VariablePopover';

/** Hover tooltip of a {{variable}}: its value, what it resolves to, warnings and the source. Placed at the token's box. */
export function VariableTooltip({ name, anchor }: { name: string; anchor: DOMRect | null }) {
  // The tooltip is portalled to <body> with position: fixed, placed from the token's box: below it, or above it when
  // there is no room below, and always kept inside the viewport (a pane's overflow or a later sibling cannot hide it).
  const tip = useFloating(anchor, [name]);
  const envName = useEnvironmentStore((s) => s.environments.find((e) => e._id === s.activeEnvironmentId)?.name) || 'environment';
  const colId = useRequestStore((s) => s.activeRequest?.collectionId);
  const scopeLabel = (s: VarScope) => (s === 'environment' ? `Environment ${envName}` : s === 'profile' ? 'Personal' : s === 'collection' ? 'Collection' : 'Global');

  const dynamic = name.startsWith('$');
  const hits = dynamic ? [] : resolveWithSource(name, colId);
  const file = dynamic ? undefined : fileVariables(colId).get(name);
  // The fully resolved value (nested {{variables}}, secrets inside it stay {{name}}), shown only when it differs
  // from the raw value, plus warnings: a cycle or too-deep nesting, and nested names no scope defines.
  let resolved: string | null = null;
  const warnings = new Set<string>();
  if (!file && hits[0] && !hits[0].secret) {
    const isSecret = (n: string) => !!resolveWithSource(n, colId)[0]?.secret;
    const token = `{{${name}}}`;
    const r = resolveAllVariables(token, colId, undefined, undefined, { keep: isSecret, onWarn: (m) => warnings.add(m) });
    if (r !== hits[0].value && r !== token) resolved = r;
    for (const m of r.matchAll(/\{\{([^{}]+)\}\}/g)) {
      const n = m[1].trim();
      if (!n.startsWith('$') && resolveWithSource(n, colId).length === 0) warnings.add(`${n} is not defined in any scope`);
    }
  }
  const value = file
    ? (file.sha256 || file.temp ? `${file.name} · ${sizeLabel(file.size)} · ${file.mode === 'asis' ? 'as is' : `${sizeLabel(base64Size(file.size))} as base64`}` : 'No file chosen')
    : hits[0]?.secret ? '••••' : (hits[0]?.value || '(empty)');

  return createPortal(
    <div ref={tip.ref} role="tooltip" data-testid="variable-hover" style={tip.style}
      className="z-[9999] pointer-events-none bg-background text-text border border-border rounded-lg shadow-2xl px-3 py-2 text-xs flex flex-col gap-1">
      <div className="font-mono font-semibold break-all">{name}</div>
      {dynamic ? (
        <div data-testid="variable-hover-source" className="text-text-muted">Dynamic value</div>
      ) : hits.length === 0 && !file ? (
        <div data-testid="variable-hover-source" className="text-text-muted">Not defined in any scope</div>
      ) : (
        <>
          <div data-testid="variable-hover-value" className="font-mono break-all line-clamp-3">{value}</div>
          {resolved !== null && (
            <div className="font-mono break-all line-clamp-3"><span className="text-text-muted">Resolves to </span><span data-testid="variable-hover-resolved">{resolved}</span></div>
          )}
          {[...warnings].map((w) => <div key={w} data-testid="variable-hover-warning" className="text-warning break-all">{w}</div>)}
          <div data-testid="variable-hover-source" className="text-text-muted">
            Source: <b>{hits[0] ? scopeLabel(hits[0].scope) : 'Temporary · this window'}</b>
            {hits.length > 1 && ` · overrides ${hits.slice(1).map((h) => scopeLabel(h.scope)).join(', ')}`}
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
