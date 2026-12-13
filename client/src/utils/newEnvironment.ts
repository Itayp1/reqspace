/** "New environment…" from the top bar's environment menu: the Environments panel opens with its name field ready. */
let pending = false;
export const NEW_ENV_EVENT = 'reqspace:new-environment';

export function requestNewEnvironment() {
  pending = true;
  window.dispatchEvent(new Event('reqspace:open-environments'));
  window.dispatchEvent(new Event(NEW_ENV_EVENT));
}

/** True once after requestNewEnvironment (for a panel that mounts after the event). */
export function takeNewEnvironmentRequest(): boolean {
  const was = pending;
  pending = false;
  return was;
}
