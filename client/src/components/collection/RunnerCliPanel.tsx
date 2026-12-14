import React from 'react';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useToastStore } from '../../store/toastStore';
import { exportCollection } from '../../utils/exportFiles';
import { startEnvironmentExport } from '../environment/EnvTransfer';
import { useCanEditCollection } from '../../utils/collectionAccess';
import { runnerCommand } from '../../utils/runReport';

const DOCS_URL = 'https://reqspace-docs.aidigitalservices.org/command-line-runner';

const button = 'px-3 py-1 rounded border border-border text-text-muted hover:bg-background disabled:opacity-50';

/** The runner's settings the command follows: its environment, data file, iterations and Stop on first failure. */
interface RunnerSettings { envId?: string; dataFile?: string; iterations?: number; bail?: boolean }

export const RunnerCliPanel: React.FC<{ id: string; collectionId: string; collectionName: string } & RunnerSettings> = ({ id, collectionId, collectionName, envId, dataFile, iterations, bail }) => {
  const environment = useEnvironmentStore((s) => s.environments.find((e) => e._id === (envId ?? s.activeEnvironmentId)));
  const globals = useEnvironmentStore((s) => s.globalEnvironment);
  const hasGlobals = !!globals?.variables?.some((v) => v.enabled !== false && v.key);
  const canEdit = useCanEditCollection(collectionId);
  // The Docker image of this very version ships the command (README, "Command-line runner").
  const COMMAND = runnerCommand(__APP_VERSION__, { environment: !!environment, globals: hasGlobals, dataFile, iterations, bail });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(COMMAND);
      useToastStore.getState().addToast('success', 'Command copied');
    } catch {
      useToastStore.getState().addToast('error', 'Could not copy the command');
    }
  };
  return (
    <div id={id} data-testid="collection-runner-cli-panel" className="shrink-0 max-h-60 overflow-y-auto border-t border-border bg-surface p-3 text-xs space-y-2">
      <h3 className="font-semibold text-text">Run this collection without the browser</h3>
      <p className="text-text-muted">1. Export the collection{environment ? ', the environment' : ''}{hasGlobals ? ' and the globals' : ''}{dataFile ? ` (keep ${dataFile} next to them)` : ''}. 2. Run the command in that folder.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => void exportCollection(collectionId, collectionName, canEdit)}>Export collection</button>
        <button type="button" className={button} disabled={!environment} title={environment ? undefined : 'Select an environment first'}
          onClick={() => environment && startEnvironmentExport(environment.name, false, environment.variables)}>Export environment</button>
        {hasGlobals && <button type="button" data-testid="collection-runner-cli-export-globals" className={button}
          onClick={() => startEnvironmentExport(globals!.name || 'Globals', true, globals!.variables)}>Export globals</button>}
      </div>
      <div className="flex items-start gap-2">
        <code data-testid="collection-runner-cli-command" dir="ltr" className="flex-1 min-w-0 break-all rounded border border-border bg-background p-2 font-mono text-text">{COMMAND}</code>
        <button type="button" className={button} onClick={() => void copy()}>Copy</button>
      </div>
      <p className="text-text-muted">The exit code is 0 when every request passes and 1 when any fails. <code dir="ltr" className="font-mono">--bail</code> stops at the first failed request.</p>
      <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="inline-block underline text-primary-strong dark:text-primary">Command-line runner docs</a>
    </div>
  );
};
