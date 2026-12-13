# Sending indicator: show that a slow request is still working

Prototype: `docs/plans/sending-indicator-prototype.html` (Prototype tools > States, "Server answers after", "Request timeout").
Date: 2026-12-13.

## Problem
User report: when a request takes long, the response pane shows "Sending…" with a circle that does not turn, and nothing
says the app is still working. The frozen circle (prefers-reduced-motion cut every animation to one 0.01 ms run) is
already fixed on `dev` (9ff0781, ca7ff39: `.animate-spin` is exempt). This spec covers the rest: even a turning circle
says nothing about *how long* it has been, and the indicator is invisible when the user is on another tab or on the
phone's Request view.

## Design decisions
1. **A seconds counter is the sign of life.** A number that changes every second works with Reduce motion, for screen
   readers on demand, and answers the real question ("how long has it been?"). No progress bar: the app cannot know the
   progress of a request, and a fake bar lies.
2. **Quiet for fast requests.** Under 1 s the pane shows only the spinner and "Sending…" (as today), so normal requests do
   not flash numbers or buttons.
3. **After 10 s, say it in words**: "Still waiting for the server to answer." This tells the user the delay is the server,
   not reqSpace.
4. **Cancel where the eyes are.** The red Cancel in the URL bar stays; from 1 s the pane also shows a "Cancel request"
   button (on the phone the URL bar is hidden on the Response view, so this is the only Cancel there).
5. **The URL bar Cancel turns too.** The invisible Activity icon that kept the button's width becomes a white turning
   spinner: same width, and the button itself now shows activity.
6. **The tab shows it.** A request tab that is sending shows a small turning spinner after the method, so a user who moved
   to another tab sees the request is still running (several tabs can send at once already).
7. **Phone**: Send switches to the Response view at once (today it only switches when the response arrives, so the user
   stays on the Request view and sees only the red button). The "Response" switch shows a small spinner while sending.
8. **Timeout set in Settings**: under the counter, "Stops after 30 s (Request timeout in Settings)", so a long wait has a
   known end. Nothing is shown when the timeout is 0 (no timeout).
9. **Accessibility**: "Sending…" and the slow message are in one `role="status"` region (announced once each, never per
   tick). The counter is a separate `role="timer"` (implicit `aria-live="off"`), so it is read on demand only. The tab
   spinner has `aria-label="Sending"`. The URL-bar Cancel has `aria-label="Cancel sending"`.
10. **Result** after the answer, cancel or timeout: unchanged.

## Exact strings
| Where | Text |
|---|---|
| Response pane, always while sending | `Sending…` |
| Response pane, from 1 s | counter, `0`-`59` s: `12 s`; then `1 min 05 s`; from one hour `1 h 02 min` |
| Response pane, from 1 s | button `Cancel request` |
| Response pane, from 1 s, only if Settings timeout > 0 | `Stops after 30 s (Request timeout in Settings)` (timeout shown with the same format as the counter; a timeout that is not whole seconds shows as `1500 ms`) |
| Response pane, from 10 s | `Still waiting for the server to answer.` |
| URL bar button | `Cancel` (unchanged), `aria-label="Cancel sending"` |
| Tab spinner | `aria-label="Sending"` |
| Counter | `aria-label="Time waiting"` |

## Timings
- Counter, pane Cancel and timeout line appear at 1000 ms after Send; slow message at 10 000 ms.
- Counter text updates once per second (from one `setInterval` of 1000 ms or less; whole seconds, floor).
- Start time = the moment `setSending(tabId, controller)` is called (includes pre-request scripts, which is also "waiting").

## Test ids
| Element | `data-testid` |
|---|---|
| Sending panel in the response pane (existing `role="status"` wrapper moves inside it) | `response-sending` |
| Counter | `response-sending-elapsed` |
| Slow message | `response-sending-slow` |
| Timeout line | `response-sending-timeout` |
| Pane Cancel button | `response-sending-cancel` |
| URL-bar Cancel button | `request-cancel-btn` |
| Tab spinner | `tab-sending-indicator` (inside `tab-<tabId>`) |
| Phone Response switch spinner | `mobile-view-response-sending` |

(The prototype uses shorter ids, `sending-elapsed` etc.; the app uses the ids in this table.)

## Implementation directions
- `client/src/store/requestStore.ts`: keep the start time per tab, e.g. `sendingSince: Record<string, number>` set and
  cleared inside `setSending` (`Date.now()` when a controller is set, delete when null). No other store change.
- New small hook in `client/src/hooks/` (e.g. `useElapsed(since?: number)`): returns `Date.now() - since`, re-rendering
  every 1000 ms while `since` is set; clears its interval when it is unset. Put `formatElapsed(ms)` next to it (pure
  function, vitest it in the matching existing client test file if one exists for hooks/utils; otherwise it is covered
  by e2e).
- `client/src/components/response/ResponseViewer.tsx` (the `if (isLoading)` block ~line 363): render the panel per the
  table: `Loader2 animate-spin` (unchanged), `role="status"` wrapping `Sending…` and the slow message, the counter
  (`role="timer"`, `text-xl font-semibold tabular-nums text-text`), the timeout line (`text-xs`, from
  `useSettingsStore` `settings.timeout`), and a secondary button `Cancel request` that calls
  `sendingTabs[activeTabId].abort()`. Keep the existing `Sending…` text and `role=status` so the SENDING-SPINNER test
  still passes.
- `client/src/components/request/UrlBar.tsx` (~line 943): in the Cancel button replace
  `<Activity size={16} className="opacity-0" />` with `<Loader2 size={16} className="animate-spin" aria-hidden="true" />`,
  add `data-testid="request-cancel-btn"` and `aria-label="Cancel sending"`.
- `client/src/components/request/RequestTabBar.tsx`: subscribe to `sendingTabs`; when `sendingTabs[tab.tabId]`, render
  `<Loader2 data-testid="tab-sending-indicator" role="img" aria-label="Sending" className="w-3 h-3 animate-spin text-primary shrink-0" />`
  next to the method badge.
- `client/src/pages/AppScreen.tsx` (~line 45): on phone, when the active tab starts sending, `setMobileView('response')`
  (add `sending` to the existing effect or a second effect keyed on `sending && activeTabId`). In the
  request/response switch, the `response` button shows `<Loader2 data-testid="mobile-view-response-sending" … w-3 h-3 animate-spin />`
  while `sending`.
- No server change. No new strings elsewhere. `CHANGELOG.md` line (under the next version): "While a request is waiting
  for its answer you now see how many seconds it has been, a note when the server is slow, and a Cancel button right in
  the response area."

## E2E (add to `tests/e2e/requests/response-viewer.spec.ts`, next to `SENDING-SPINNER`; no new test files)
Use the same setup as SENDING-SPINNER (`registerUser`, `page.route('https://mock.com/slow', () => {})` never answers,
`emulateMedia({ reducedMotion: 'reduce' })`). Use `page.clock` (`await page.clock.install()` before navigation, then
`page.clock.fastForward(...)`) to avoid real waits.
1. `SENDING-ELAPSED: a slow request shows a seconds counter, then a slow message, and can be canceled from the pane`
   - right after Send: `response-sending` visible with `Sending…`; `response-sending-elapsed` and `response-sending-cancel`
     not visible.
   - fast-forward 3 s: counter shows `3 s` (allow `/^[34] s$/`), `response-sending-cancel` visible,
     `response-sending-slow` not visible.
   - fast-forward to 12 s: `response-sending-slow` has `Still waiting for the server to answer.`
   - fast-forward to 75 s: counter `1 min 15 s` (or match `/^1 min 1[56] s$/`).
   - the `role="status"` region does not contain the counter text (the counter is not announced each tick).
   - click `response-sending-cancel`: the response shows `Canceled` and `Request was canceled by user.`; the panel is gone.
2. `SENDING-WHERE: while sending, the Cancel button and the tab show a turning spinner, and a timeout is shown`
   - set Request timeout to 30000 in Settings (or via the settings store helper the spec file already uses).
   - Send: `request-cancel-btn` visible with a `svg` whose animation is `running`, `iterations: Infinity` (same check as
     SENDING-SPINNER); `tab-sending-indicator` visible inside the active tab.
   - fast-forward 2 s: `response-sending-timeout` has `Stops after 30 s (Request timeout in Settings)`.
   - open a second request tab: the first tab still has `tab-sending-indicator`; abort/finish: indicator gone.
3. `SENDING-PHONE: on a phone, Send switches to the Response view and shows Cancel there` (viewport 390x844)
   - Send: `mobile-view-response` has `aria-selected="true"`, `response-sending` visible; after 2 s
     `response-sending-cancel` visible; tap `mobile-view-request`: `mobile-view-response-sending` visible.
Run them in the browser and on Electron (`pnpm run test:e2e:electron -- tests/e2e/requests/response-viewer.spec.ts`).

## Usability tasks (plain words, for testers)
Open the prototype; in Prototype tools set "Server answers after" to Never.
1. Send the "Create order" request. The server is slow. How long have you been waiting so far?
2. You have waited long enough. Stop the request.
3. Send it again and, while it waits, look at another request. Then find out whether the first one is still running.
4. (Phone width, Prototype tools > Phone 390px) Send the request and stop it without going back to the request editor.
5. (Request timeout 30 s) Send the request. When will the app give up on its own?
Expected: 1 reads the counter; 2 uses either Cancel; 3 sees the tab spinner; 4 uses `Cancel request` in the pane;
5 reads "Stops after 30 s".

## Out of scope
Showing phases (pre-request script / connecting / waiting / downloading), download progress of large bodies, desktop
notifications when a long request ends.
