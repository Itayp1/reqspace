# File variables: usability test (tester brief)

You are trying out an early version of reqSpace, an app for sending requests to web services (like Postman).
This version lets you keep files and reuse them in many requests. Nobody will explain how it works: find your own way.
**Think aloud** as you go: say what you look for, what you expect, and what surprises you.

## Open the prototype

It is a single HTML file with fake data. Nothing is sent anywhere. Drive it headless with Playwright (Chromium is installed):

```js
// node test.js   (run from /Users/itayp/projects/reqspace so require('playwright') resolves)
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  await page.goto('file:///Users/itayp/projects/reqspace/docs/plans/file-variables-prototype.html');
  await page.screenshot({ path: '/tmp/step-1.png' });      // look at the screen often
  // find things the way a user would: by visible text and role
  // await page.getByText('Upload logo').click();
  // await page.getByRole('button', { name: 'Send' }).click();
  await browser.close();
})();
```

- Look at screenshots after every step, and read the visible text (`await page.locator('body').innerText()`).
  Decide what to click from what you **see**, like a person would. Do not read the HTML source or the script to find the answer.
- Right-click works: `await locator.click({ button: 'right' })`.
- **Your computer's files are simulated.** When the app asks you to pick a file, a list appears with these files:
  `invoice.pdf`, `logo.png`, `contract.xml`, `contract-prod.xml`, `company-stamp.png`, `terms-2026.pdf`, `scan-big.tiff`,
  `backup.zip`, `screen-recording.mov`.
- **Dragging a file from your desktop onto the window** is also simulated: click the dark bar "Prototype tools" at the
  very bottom of the window, then a file name under "Drag a file onto the window" (the panel closes by itself). That bar
  is not part of the app. Use it only for that, and for "Reload the window" when a task asks you to. Do not use
  its "States" list.
- When you send a request, the response area shows what the server received, so you can check your work.
- If you get lost, reload the page: it starts again from the beginning.

## Tasks

Do them in order. The app keeps your changes until you reload.

1. **Send the invoice inside the request.** The request "SubmitInvoice" sends an old invoice written inside its message.
   Replace it with the file `invoice.pdf`, written inside the message as base64 text, and send the request.
2. **Send the logo as a file.** The request "Upload logo" must send the file `logo.png` as an attached file
   (not as text). Do it and send the request.
3. **Keep the contract in one place.** You want `contract.xml` kept in the "dev" environment so that any request can
   use it. In "prod", the same name must give a different file: `contract-prod.xml`.
   - 3.1 Some requests already have the contract written in directly ("Upload contract" and "SignContract").
     Change them so they use the contract you keep in the environment. Then switch to "prod" and send
     "SignContract": check that the prod contract was sent.
4. **Send a big recording.** The request "Raw upload" must send `screen-recording.mov` (1.2 GB) as its whole body.
   Send it, then save the request. Say in your own words what will happen to that file after you close the app.
   Then use "Reload the window" in the Prototype tools bar, open "Raw upload" again, and send it: was the
   app's message what you expected?

## Report

Write one block per task:

```
Task N: done / not done
Steps: what you did, in order (what you clicked or typed, by its visible text)
Hesitations: where you stopped, went back, or tried something that did not work, and why
Expected: what you expected to find or happen, where it was different
```

Then two lines at the end: the one thing that confused you most, and anything you liked.
