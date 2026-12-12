---
name: reqspace
description: Work with the reqSpace API client at {{REQSPACE_URL}} through its REST API - collections, folders, requests (REST, GraphQL, SOAP/WSDL), environments, scripts and tests, import (cURL, Postman, WSDL), find and replace, saved responses, history, recycle bin, share links, and running requests. Use when the user mentions reqSpace or their API collections, requests or environments there.
---

# reqSpace REST API

This skill talks to the reqSpace server at `{{REQSPACE_URL}}` as the user who created the access token, with that user's
current permissions: a **viewer** reads, an **editor** changes, an **owner** manages the workspace (members, deleting
for good).

## Credentials: the env file next to this file

The token lives in a file in the same folder as this `SKILL.md`, named `.env` or `reqspace.env` (the name the
reqSpace download uses, because browsers rename files that start with a dot):

```
REQSPACE_URL={{REQSPACE_URL}}
REQSPACE_TOKEN=rqs_...
```

Rules:

- Never ask the user to paste the token into the chat, and never print, echo, log or commit it. Do not `cat` the env file.
- Load it in the same shell command that uses it, from this skill's folder (replace `<skill-dir>` with this folder's
  path), and define the `rq` helper there too. Every example below assumes these two lines run first:

  ```bash
  set -a; for f in "<skill-dir>/.env" "<skill-dir>/reqspace.env"; do [ -f "$f" ] && . "$f"; done; set +a
  rq() { curl -sS -H "Authorization: Bearer $REQSPACE_TOKEN" -H "Content-Type: application/json" "$@"; }
  ```

- If neither file exists or `REQSPACE_TOKEN` is empty, stop and ask the user to open reqSpace, go to
  **Settings > Access tokens**, create a token, click **Download .env** and save the file in this folder
  (`.env.example` shows the format). Remind them to keep it out of git.

## How to work

- **Find things by name.** The user names a workspace, collection, folder or request; you need ids (`_id`, sometimes
  `id`). `rq "$REQSPACE_URL/api/workspaces"` then `rq "$REQSPACE_URL/api/workspaces/$WS/tree"` gives the whole tree in
  two calls. Match names case-insensitively; if two match, or none, ask. When the user names no workspace and they
  have several, ask (or use the only one).
- **Never create twice.** Before creating, look for an item with the same name in the same place; if one exists,
  update it instead. If a create call's answer is unclear (error, timeout, empty), list again before retrying.
- **Create what is missing** when the user asks to put something "under" a collection or folder that does not exist
  yet (create the collection, then the folder, then the request), and say what you created.
- **Read before you write.** `GET` the object, change only what the user asked for, send it back. `PUT` on a request,
  folder or collection changes only the fields you send; `PUT` on an environment replaces its whole `variables` list.
- **Check your work**: after a create or change, `GET` it again and confirm the fields are what you meant.
- **Ask before deleting** anything, and before sending a request that changes data on a real system.
- For a field or endpoint not shown here, read the OpenAPI document:
  `rq "$REQSPACE_URL/api/openapi.json" | jq '.paths | keys'` (one path: `jq '.paths["/api/requests/{id}"]'`).
  Swagger UI: `{{REQSPACE_URL}}/api/docs/`.
- Use `jq` to build JSON bodies (`jq -n --arg url "$URL" '{name:"x",method:"GET",url:$url}'`) instead of hand-escaping
  quotes; for long bodies or scripts write them to a temp file and send `-d @file.json`.

## Workspaces, collections, folders, requests

```bash
rq "$REQSPACE_URL/api/workspaces"                                   # workspaces you can see (with myRole)
rq "$REQSPACE_URL/api/workspaces/$WS/tree"                          # collections, folders and request summaries
rq "$REQSPACE_URL/api/collections/$COL/folders"                     # folders (parentFolderId: null = top level)
rq "$REQSPACE_URL/api/collections/$COL/requests"                    # requests (?folderId=<id> or ?folderId=null for the root)
rq "$REQSPACE_URL/api/requests/$REQ"                                # one request, in full

rq -X POST "$REQSPACE_URL/api/workspaces" -d '{"name":"Team"}'                     # a workspace (you become its owner)
rq -X POST "$REQSPACE_URL/api/workspaces/$WS/collections" -d '{"name":"Orders API"}'
rq -X POST "$REQSPACE_URL/api/collections/$COL/folders" -d '{"name":"Admin","parentFolderId":null}'   # or a folder id for a subfolder
rq -X POST "$REQSPACE_URL/api/collections/$COL/requests" \
  -d '{"name":"List orders","method":"GET","url":"{{baseUrl}}/orders","folderId":"'"$FOLDER"'",
       "headers":[{"key":"Accept","value":"application/json","enabled":true}]}'
rq -X PUT "$REQSPACE_URL/api/requests/$REQ" -d '{"body":{"mode":"raw","raw":"{\"id\":1}","rawLanguage":"json"}}'
rq -X PUT "$REQSPACE_URL/api/requests/$REQ" -d '{"collectionId":"'"$COL2"'","folderId":null}'   # move a request
rq -X PUT "$REQSPACE_URL/api/folders/$FOLDER" -d '{"name":"Renamed"}'
```

**A request** has `name`, `method`, `url`, `params` and `headers` (lists of `{key, value, enabled}`), `auth`, `body`,
`preRequestScript`, `testScript`, `description` (Markdown), `settings`, `folderId`.

- `body.mode`: `none` | `raw` (`raw` text + `rawLanguage`: `json` | `text` | `xml` | `html` | `javascript`) |
  `urlencoded` / `form-data` (`urlencoded` / `formData`: lists of `{key, value, enabled}`; a form-data file row has
  `"type":"file"`) | `graphql` (`graphql: {query, variables}` where `variables` is a JSON **string**) | `binary`.
- Query parameters: put them in the `url` **and** in `params`, both the same (the app keeps them in step).
- Path variables: `/users/:id` in the url, values in `settings.pathVariables: [{key:"id", value:"42"}]`.
- `auth.type`: `inherit` (from the folder / collection; the default) | `none` | `bearer` (`bearer:{token}`) | `basic`
  (`basic:{username,password}`) | `apikey` (`apikey:{key,value,in:"header"|"query"}`) | `header` | `oauth2` | `ntlm`.
- Collections and folders also have `auth`, `preRequestScript`, `testScript` and `description` (set them with
  `PUT /api/collections/:id` or `PUT /api/folders/:id`); they apply to every request inside. A collection also has
  `variables`: `[{key, value, enabled}]`.
- Use `{{name}}` for variables anywhere in url, headers, params, auth and body. In a JSON body put quotes around a text
  variable (`"name": "{{name}}"`), none around a number or boolean (`"count": {{count}}`). Built-ins: `{{$guid}}`,
  `{{$timestamp}}`, `{{$randomInt}}`, `{{$randomEmail}}` and the other Postman `$random...` names.
- Comments on a request: `POST /api/requests/:id/comments` `{"text":"..."}`.
- Saving over a newer version: send `baseVersion` (the request's `version`) to get a 409 instead of overwriting
  someone else's change.

### SOAP / WSDL

```bash
# Import a WSDL as a new collection (one folder per service and port, one POST request per operation, XML body ready)
jq -n --rawfile w service.wsdl --arg ws "$WS" '{workspaceId:$ws, wsdl:$w, name:"Calculator"}' > /tmp/wsdl.json
rq -X POST "$REQSPACE_URL/api/import/wsdl" -d @/tmp/wsdl.json
rq "$REQSPACE_URL/api/collections/$COL/schemas"                    # the WSDLs stored with a collection
rq "$REQSPACE_URL/api/schemas/$SCHEMA/operations"                  # their operations
rq -X POST "$REQSPACE_URL/api/schemas/$SCHEMA/requests" -d '{"operations":["<operation key>"],"folderId":"auto"}'
```

The server never downloads anything: when the user gives a WSDL URL, fetch it yourself (`curl -sS "$URL" > service.wsdl`)
and send the text. A WSDL that imports other files needs `files: [{id, name, url, content}]` plus `main` (the id of the
main file). For a hand-made SOAP request: `POST`, raw body with `rawLanguage:"xml"`, header
`Content-Type: text/xml; charset=utf-8` and a `SOAPAction` header (SOAP 1.1), or `application/soap+xml` (SOAP 1.2).

## Import and export

```bash
# cURL or raw HTTP text -> a request object (NOT saved): then POST it to a collection
rq -X POST "$REQSPACE_URL/api/requests/import/curl" -d "$(jq -n --arg c "$CURL" --arg ws "$WS" '{curl:$c,workspaceId:$ws}')"
rq -X POST "$REQSPACE_URL/api/requests/import/raw-http" -d "$(jq -n --arg r "$RAW" --arg ws "$WS" '{raw:$r,workspaceId:$ws}')"
# a Postman / reqSpace v2.0 or v2.1 collection file -> a new collection with its whole tree
jq -n --slurpfile c collection.json --arg ws "$WS" '{workspaceId:$ws, collection:$c[0]}' > /tmp/imp.json
rq -X POST "$REQSPACE_URL/api/collections/import" -d @/tmp/imp.json
rq "$REQSPACE_URL/api/collections/$COL/export" > collection.json  # Postman v2.1 + reqSpace extras
```

For an OpenAPI / Swagger file, build the requests yourself from its `paths` (one request per operation, folders per tag)
or ask the user to use **Import** in the app.

## Environments and variables

```bash
rq "$REQSPACE_URL/api/workspaces/$WS/environments"                  # environments with their variables
rq "$REQSPACE_URL/api/workspaces/$WS/global-environment"            # the workspace's global variables
rq -X POST "$REQSPACE_URL/api/workspaces/$WS/environments" \
  -d '{"name":"dev","variables":[{"key":"baseUrl","initialValue":"https://api.dev.example.com","currentValue":"https://api.dev.example.com","enabled":true}]}'
# PUT replaces the whole variables list: GET it, change it, send ALL of it back
rq -X PUT "$REQSPACE_URL/api/environments/$ENV" -d '{"variables":[ ...every variable... ]}'
rq -X PUT "$REQSPACE_URL/api/workspaces/$WS/global-environment" -d '{"variables":[ ...every variable... ]}'
rq -X POST "$REQSPACE_URL/api/environments/$ENV/duplicate" -d '{}'
```

A variable is `{key, initialValue, currentValue, enabled}`; add `"isSecret":true` for passwords, tokens and keys. Set
`initialValue` and `currentValue` to the same value (a variable with only a `value` looks empty in the app). Secret values
may come back masked for viewers; never write a masked value back.

When a name is defined in several places, the first wins: personal (profile) variables, environment, collection
variables, globals.

**File variables** (a file, up to 6 MB, used by name in a body): upload the bytes, then set the variable.

```bash
SHA=$(shasum -a 256 photo.png | cut -d' ' -f1)
curl -sS -X PUT -H "Authorization: Bearer $REQSPACE_TOKEN" -H "Content-Type: application/octet-stream" \
  --data-binary @photo.png "$REQSPACE_URL/api/workspaces/$WS/files/$SHA"
rq "$REQSPACE_URL/api/openapi.json" | jq '.paths["/api/environments/{id}/variables"]'   # the exact "set" shape
rq -X PATCH "$REQSPACE_URL/api/environments/$ENV/variables" -d '{"key":"photo","set":{ ... }}'   # or {"key":"photo","remove":true}
```

## Scripts and tests

`preRequestScript` runs before the request, `testScript` after the response, in Postman's `pm` API:

```js
pm.environment.set('token', pm.response.json().access_token);   // also pm.globals, pm.collectionVariables, pm.variables
pm.test('status is 200', () => pm.response.to.have.status(200));
pm.test('has id', () => pm.expect(pm.response.json()).to.have.property('id'));
pm.test('fast', () => pm.expect(pm.response.responseTime).to.be.below(1000));
pm.request.headers.upsert({ key: 'X-Trace', value: pm.variables.replaceIn('{{$guid}}') });  // pre-request
pm.sendRequest({ url: pm.environment.get('authUrl'), method: 'POST' }, (err, res) => { /* ... */ });
```

Also available: `axios` and `fetch` (async/await works), `require('lodash' | 'uuid' | 'crypto-js' | 'chai' | 'ajv')`,
`reqSpace.setNextRequest(name)`, `console.log`, `pm.visualizer.set(template, data)`, and for XML / SOAP responses
`xml2Json(pm.response.text())` and `xpath(pm.response.text(), '//ns:Item/ns:Name')`.

**Express-style middleware** is another way to write a script; on a collection or folder it runs for every request in it:

```js
// pre-request: change the request before it is sent
use((req, res, next) => { req.headers['x-request-id'] = '123'; req.query.debug = 'true'; next(); });
// test script: check the response
use((req, res, next) => { pm.test('ok', () => pm.expect(res.statusCode).to.equal(200)); next(); });
```

`req.headers`, `req.query`, `req.body` (parsed JSON) can be changed; after the response `res.statusCode`, `res.body`,
`res.get(header)`. Each middleware must call `next()`.

**Script hosts.** A script (`pm.sendRequest`, `axios`, `fetch`) may only call hosts on the workspace's list; the request
itself is not affected. When you write a script that calls a host, add it:

```bash
rq "$REQSPACE_URL/api/workspaces/$WS/script-hosts"                                  # the list
rq -X POST "$REQSPACE_URL/api/workspaces/$WS/script-hosts" -d '{"host":"auth.example.com"}'   # host, host:port or *.domain
rq -X DELETE "$REQSPACE_URL/api/workspaces/$WS/script-hosts/$HOST_ID"
```

## Find and replace (bulk edit)

Change many requests of a collection (or one folder) at once: preview, show the user what will change, then apply.

```bash
P=$(rq -X POST "$REQSPACE_URL/api/collections/$COL/find-replace/preview" -d '{
  "target":"url",
  "op":{"kind":"text","find":"http://old.example.com","replace":"{{baseUrl}}","matchCase":false,"wholeWord":false,"regex":false}}')
echo "$P" | jq '{totals, items: [.items[] | {name, id}]}'
rq -X POST "$REQSPACE_URL/api/collections/$COL/find-replace/apply" -d "$(echo "$P" | jq '{previewId}')"
```

`target`: `url` | `query` | `headers` | `auth` | `body` | `preRequestScript` | `testScript` | `all`; add
`"folderId":"<id>"` to limit it to a folder. `op.kind`: `text` (above) | `addOrSet` (`key`, `value`,
`mode:"orCreate"|"existingOnly"`, for headers / query) | `removeKey` (`key`) | `setAuth` (`auth`) | `clearScript` |
`addSnippet` (`code`, `position:"start"|"end"|"replace"`). The preview expires after a few minutes.

## Saved responses, history, recycle bin

```bash
rq "$REQSPACE_URL/api/workspaces/$WS/snapshots"          # saved responses (examples) of the workspace's requests
rq -X POST "$REQSPACE_URL/api/requests/$REQ/snapshots" -d '{"name":"200 OK","isSample":true,
  "request":{"method":"GET","url":"https://api.example.com/orders"},
  "response":{"status":200,"statusText":"OK","headers":{"content-type":"application/json"},"body":"[]","responseTime":120,"size":2}}'
rq "$REQSPACE_URL/api/workspaces/$WS/history"            # requests sent from the app, newest first
rq -X POST "$REQSPACE_URL/api/history/$H/save" -d '{"collectionId":"'"$COL"'","folderId":null,"name":"From history"}'
rq "$REQSPACE_URL/api/workspaces/$WS/trash"              # deleted collections, folders, requests (last 100)
rq -X POST "$REQSPACE_URL/api/workspaces/$WS/trash/$ID/restore" -d '{}'
```

A deleted item goes to the recycle bin and can be restored; emptying it (`DELETE .../trash`) is for good and needs the
owner. After you run a request for the user, offer to keep its response as a saved response.

## Sharing and documentation

```bash
rq -X POST "$REQSPACE_URL/api/share/collection/$COL" -d '{"expiresInDays":7,"accessCode":{"enabled":true}}'  # 1, 7 or 30 days
rq "$REQSPACE_URL/api/share/collection/$COL/links"      # existing links
rq "$REQSPACE_URL/api/share/collection/$COL/docs-export"  # the documentation data (JSON, not HTML)
```

The offline HTML documentation file is made by the app, not the API: tell the user to open the collection's (or a
folder's) **View Documentation** and click **Download HTML**. Do not save the JSON above as `.html`.

Keep the access code on (the default) unless the user asks for a link without one; give the user the link and the code
from the answer. A share link carries no secrets or files.

## Members

```bash
rq "$REQSPACE_URL/api/workspaces/$WS"                    # members and roles
rq "$REQSPACE_URL/api/openapi.json" | jq '.paths | keys[] | select(test("members|invite"))'
```

Adding members, changing roles and invite links need the owner role.

## Run a request

The reqSpace server stores requests; it never sends them. Two ways to run:

**1. With curl (one request, no scripts):**

1. `GET /api/requests/:id`; take the variables from the environment the user names (ask which, when unclear), then the
   collection variables and globals.
2. Replace each `{{name}}` in the URL, params, headers, auth and body (a `{{name}}` left over means a missing variable:
   ask, do not send it). Apply the auth (bearer -> `Authorization: Bearer ...`, basic -> `-u user:pass`, `inherit` -> the
   folder's or collection's auth).
3. Send it with `curl -sS -i` and show the status, the important headers and the body. Never send the reqSpace token
   to the target API. Confirm first if it changes data (POST/PUT/PATCH/DELETE) on a real system.

Pre-request and test scripts are not run this way; when the request has them, say so and offer the runner.

**2. With the reqSpace runner (scripts, tests, a whole collection):** `reqspace run` uses the same code as the app.

```bash
docker run --rm -e REQSPACE_TOKEN itayp/reqspace:<server version> \
  reqspace run --server "$REQSPACE_URL" --collection "Orders API" --workspace "Team" -e dev \
  --allow-host auth.example.com -r json
```

Flags: `-e` environment (name on the server or a file), `--env-var k=v`, `-d data.csv|json`, `-n` iterations,
`-r junit|html|json` with `-o <file>`, `--allow-host` (hosts scripts may call), `-k` (skip TLS checks). Exit code 0 =
all passed, 1 = a request or test failed, 2 = could not start. The server version is in
`rq "$REQSPACE_URL/api/openapi.json" | jq -r .info.version`. Without Docker, ask the user to run it in the app's
**Collection Runner**.

## Errors

Errors are JSON `{ "message": "...", "code": "..." }`.

| Status / code | Meaning | What to do |
| --- | --- | --- |
| 401 `TOKEN_EXPIRED` | the token's expiry date passed | Ask the user to create a new token (or **Regenerate** it) in **Settings > Access tokens** and download the new env file into this folder (replacing the old one). |
| 401 `TOKEN_REVOKED` | revoked, regenerated, or the user changed their password | Same as above. |
| 401 `TOKEN_INVALID` | unknown token, or the user is suspended or deleted | Check that the env file holds the full token (when both `.env` and `reqspace.env` exist, `reqspace.env` wins); otherwise same as above. |
| 403 `PASSWORD_CHANGE_REQUIRED` | the account must change its password first | Ask the user to sign in to reqSpace and change the password, then create a new token. |
| 403 `TOKEN_SUPERADMIN_FORBIDDEN` | super admin accounts cannot use tokens | Ask the user for a token from a regular account. |
| 403 `TOKEN_NOT_ALLOWED` | this endpoint only works from a signed-in browser session (tokens, password, personal settings) | Tell the user to do it in the reqSpace UI. |
| 403 (no code) | the user lacks the role for this workspace/collection | Explain which role is needed (viewer reads, editor changes, owner manages); do not retry. |
| 404 | not found, or not visible to this user | Re-list to get the right id. |
| 409 | a newer version exists (`baseVersion`), or the item already exists | `GET` again, re-apply the change, retry once. |
| 400 | invalid body (`issues` lists the fields) | Fix the body using `/api/openapi.json`. |
| 413 | body too large | Send less (files over the limits stay out). |
| 429 | rate limit | Wait a minute and retry, sending fewer calls. |
