import React from 'react';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useToastStore } from '../../store/toastStore';
import { exportCollection } from '../../utils/exportFiles';
import { startEnvironmentExport } from '../environment/EnvTransfer';
import { useCanEditCollection } from '../../utils/collectionAccess';
import { useAuthStore } from '../../store/authStore';
import { environmentFileName } from '../../utils/collectionEnvironments';
import { asks } from '../../utils/envSettings';
import { ciVariable, collectionExportName, newmanCommand, newmanGaps, newmanUntested, reqSpaceOnlyScript, runnerCommand } from '../../utils/runReport';

const DOCS_URL = 'https://reqspace-docs.aidigitalservices.org/command-line-runner';

const button = 'px-3 py-1 rounded border border-border text-text-muted hover:bg-background disabled:opacity-50';

/** The runner's settings the command follows: its environment, data file, iterations and Stop on first failure. */
interface RunnerSettings { envId?: string; dataFile?: string; iterations?: number; bail?: boolean }

const secretKeys = (variables?: any[]) => (variables ?? []).filter((v) => v.isSecret && v.key && v.enabled !== false).map((v) => String(v.key));

const Command: React.FC<{ testId: string; command: string; name: string }> = ({ testId, command, name }) => {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      useToastStore.getState().addToast('success', 'Command copied');
    } catch {
      useToastStore.getState().addToast('error', 'Could not copy the command');
    }
  };
  return (
    <div className="flex items-start gap-2">
      <code data-testid={testId} dir="ltr" className="flex-1 min-w-0 break-all rounded border border-border bg-background p-2 font-mono text-text">{command}</code>
      <button type="button" className={button} aria-label={`Copy ${name}`} onClick={() => void copy()}>Copy</button>
    </div>
  );
};

export const RunnerCliPanel: React.FC<{ id: string; collectionId: string; collectionName: string; requests?: any[] } & RunnerSettings> = ({ id, collectionId, collectionName, requests = [], envId, dataFile, iterations, bail }) => {
  const environment = useEnvironmentStore((s) => s.environments.find((e) => e._id === (envId ?? s.activeEnvironmentId)));
  const globals = useEnvironmentStore((s) => s.globalEnvironment);
  const collection = useCollectionStore((s) => s.collections.find((c) => c._id === collectionId));
  const hasGlobals = !!globals?.variables?.some((v) => v.enabled !== false && v.key);
  const canEdit = useCanEditCollection(collectionId);
  const envFile = environment ? environmentFileName(environment.name) : undefined;
  const isDefault = !!environment && collection?.environmentIds?.[0] === environment._id;
  // Viewers and limited members get secret values blank from the server: the exported file leaves them empty.
  const seesSecrets = useAuthStore((s) => !s.activeWorkspace || ['editor', 'owner'].includes(s.activeWorkspace.myRole) || !!s.user?.isSuperAdmin);
  const collectionFile = collectionExportName(collectionName);
  const settings = { collectionFile, environment: !!environment, environmentFile: envFile, globals: hasGlobals, dataFile, iterations, bail };
  const secrets = { environment: environment ? secretKeys(environment.variables) : [], globals: hasGlobals ? secretKeys(globals!.variables) : [] };
  const NEWMAN = newmanCommand({ ...settings, secrets });
  // The Docker image of this very version ships the command (README, "Command-line runner").
  const DOCKER = runnerCommand(__APP_VERSION__, settings);
  const fileVariables = [...(environment?.variables ?? []), ...(globals?.variables ?? [])].filter((v: any) => v.type === 'file' && v.key).map((v: any) => String(v.key));
  const gaps = [
    ...(collection ? reqSpaceOnlyScript(`${collection.preRequestScript ?? ''}\n${collection.testScript ?? ''}`).map((r) => ({ name: `${collectionName} (collection scripts)`, reasons: [r] })) : []),
    ...newmanGaps(requests, fileVariables),
  ];
  const untested = newmanUntested(requests, collection?.testScript ?? '');
  const ciNames = [...secrets.environment, ...secrets.globals].map((k) => `$${ciVariable(k)}`);
  return (
    <div id={id} data-testid="collection-runner-cli-panel" className="shrink-0 max-h-72 overflow-y-auto border-t border-border bg-surface p-3 text-xs space-y-2">
      <h3 className="font-semibold text-text">Run this collection without the browser</h3>
      <p className="text-text-muted">1. Export the collection{environment ? <>, the environment <bdi>{environment.name}</bdi>{isDefault ? ' (the default of this collection)' : ''}</> : ''}{hasGlobals ? ' and the Global variables' : ''} as <bdi>{collectionFile}</bdi>{envFile ? `, ${envFile}` : ''}{hasGlobals ? ', globals.json' : ''}{dataFile ? ` (keep ${dataFile} next to them)` : ''}. 2. Run the command in that folder.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => void exportCollection(collectionId, collectionName, canEdit)}>Export collection</button>
        <button type="button" data-testid="runner-cli-export-env" className={button} disabled={!environment} title={environment ? undefined : 'Select an environment first'}
          onClick={() => {
            if (!environment) return;
            startEnvironmentExport(environment.name, false, environment.variables, envFile, environment);
            if (!seesSecrets && environment.variables.some((v) => v.isSecret)) useToastStore.getState().addToast('info', 'Secret values are left empty: you can\'t see them.');
          }}>Export environment</button>
        {hasGlobals && <button type="button" data-testid="collection-runner-cli-export-globals" className={button}
          onClick={() => startEnvironmentExport(globals!.name || 'Global', true, globals!.variables)}>Export Global</button>}
      </div>
      <h4 className="font-semibold text-text">With Newman (Node.js), Postman's command-line runner</h4>
      {asks(environment) && <p data-testid="runner-cli-asks" className="text-text-muted">The command line never asks. It sends to <bdi>{environment!.name}</bdi> right away.</p>}
      <Command name="Newman command" testId="collection-runner-cli-newman" command={NEWMAN} />
      {ciNames.length > 0 && (
        <p data-testid="collection-runner-cli-secrets" className="text-text-muted">
          Secret variables come from your CI's secrets: set <code dir="ltr" className="font-mono">{ciNames.join(', ')}</code> there (<code dir="ltr" className="font-mono">--env-var</code> / <code dir="ltr" className="font-mono">--global-var</code> override the file), and you can leave their values out of the exported files.
        </p>
      )}
      <p className="text-text-muted">For an HTML report too: <code dir="ltr" className="font-mono">npm i -g newman-reporter-htmlextra</code>, then <code dir="ltr" className="font-mono">-r cli,junit,htmlextra</code>.</p>
      {gaps.length > 0 && (
        <div data-testid="collection-runner-cli-gaps" className="rounded border border-warning/40 bg-warning-subtle p-2 text-text">
          <p>These requests use reqSpace-only features and won't run under Newman (the Docker command below runs them):</p>
          <ul className="list-disc ps-5">
            {gaps.map((g, i) => <li key={i}><bdi>{g.name}</bdi>: {g.reasons.join(', ')}</li>)}
          </ul>
        </div>
      )}
      {untested.length > 0 && (
        <p data-testid="collection-runner-cli-untested" className="rounded border border-warning/40 bg-warning-subtle p-2 text-text">
          Newman does not fail a request without tests on a 4xx or 5xx status (the runner here does), so its exit code stays 0 for: <bdi>{untested.slice(0, 5).join(', ')}</bdi>{untested.length > 5 ? ` and ${untested.length - 5} more` : ''}. Add a <code dir="ltr" className="font-mono">pm.test</code> to make them fail there too.
        </p>
      )}
      <h4 className="font-semibold text-text">Without Node.js: Docker</h4>
      <Command name="Docker command" testId="collection-runner-cli-command" command={DOCKER} />
      <p className="text-text-muted">The exit code is 0 when every request passes and 1 when any fails (with Newman, a failed test). <code dir="ltr" className="font-mono">--bail</code> stops at the first failed request.</p>
      <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="inline-block underline text-primary-strong dark:text-primary">Command-line runner docs</a>
    </div>
  );
};
