---
name: reqspace
description: Work with the reqSpace API client at {{REQSPACE_URL}} through its REST API - list workspaces, collections, folders and requests, create or edit saved requests, read and change environments, and run a saved request. Use when the user mentions reqSpace, their API collections, saved requests or environments there.
---

# reqSpace REST API

This skill talks to the reqSpace server at `{{REQSPACE_URL}}` as the user who created the access token, with that user's
current permissions (a viewer can read, an editor can change, an owner can manage the workspace).

## Credentials: the env file next to this file

The token lives in a file in the same folder as this `SKILL.md`, named `.env` or `reqspace.env` (the name the
reqSpace download uses, because browsers rename files that start with a dot):

```
REQSPACE_URL={{REQSPACE_URL}}
REQSPACE_TOKEN=rqs_...
```

Rules:

- Never ask the user to paste the token into the chat, and never print, echo, log or commit it. Do not `cat` the env file.
- Load it in the same shell command that uses it, from this skill's folder (replace `<skill-dir>` with this folder's path):

  ```bash
  set -a; for f in "<skill-dir>/.env" "<skill-dir>/reqspace.env"; do [ -f "$f" ] && . "$f"; done; set +a
  curl -sS -H "Authorization: Bearer $REQSPACE_TOKEN" "$REQSPACE_URL/api/workspaces"
  ```

  Below, "load the env file" means that first line.

- If neither file exists or `REQSPACE_TOKEN` is empty, stop and ask the user to open reqSpace, go to
  **Settings > Access tokens**, create a token, click **Download .env** and save the file in this folder
  (`.env.example` shows the format). Remind them to keep it out of git.

## API reference

- Interactive docs (Swagger UI): `{{REQSPACE_URL}}/api/docs/`
- Machine-readable OpenAPI 3.1 document (needs the token): `GET {{REQSPACE_URL}}/api/openapi.json`.
  Read it when you need an endpoint or a body field that is not shown below:

  ```bash
  # load the env file first
  curl -sS -H "Authorization: Bearer $REQSPACE_TOKEN" "$REQSPACE_URL/api/openapi.json" | jq '.paths | keys'
  ```

Every call below sends `-H "Authorization: Bearer $REQSPACE_TOKEN"`; calls with a body also send
`-H "Content-Type: application/json"`. Ids are in the `_id` field of each object.

## Common tasks

In the same shell command, load the env file and define a helper:

```bash
rq() { curl -sS -H "Authorization: Bearer $REQSPACE_TOKEN" -H "Content-Type: application/json" "$@"; }
```

### Workspaces, collections, folders, requests

```bash
rq "$REQSPACE_URL/api/workspaces"                                   # workspaces you can see (with myRole)
rq "$REQSPACE_URL/api/workspaces/$WS/tree"                          # collections, folders and request summaries in one call
rq "$REQSPACE_URL/api/workspaces/$WS/collections"                   # collections of a workspace
rq "$REQSPACE_URL/api/collections/$COL/folders"                     # folders of a collection
rq "$REQSPACE_URL/api/collections/$COL/requests"                    # requests of a collection (?folderId=<id> or ?folderId=null for the root)
rq "$REQSPACE_URL/api/requests/$REQ"                                # one request, in full
```

### Create and update

```bash
# a collection
rq -X POST "$REQSPACE_URL/api/workspaces/$WS/collections" -d '{"name":"Orders API"}'
# a request (folderId optional)
rq -X POST "$REQSPACE_URL/api/collections/$COL/requests" \
  -d '{"name":"List orders","method":"GET","url":"{{baseUrl}}/orders","headers":[{"key":"Accept","value":"application/json","enabled":true}]}'
# change only the fields you send
rq -X PUT "$REQSPACE_URL/api/requests/$REQ" \
  -d '{"method":"POST","url":"{{baseUrl}}/orders","body":{"mode":"raw","raw":"{\"id\":1}","rawLanguage":"json"}}'
```

A request has `name`, `method`, `url`, `params`, `headers` (lists of `{key, value, enabled}`), `auth`, `body`
(`mode`: `none` | `raw` | `urlencoded` | `form-data` | `binary` | `graphql`), `preRequestScript`, `testScript`,
`description`, `settings`, `folderId`. Always `GET` the request first and change only what the user asked for.
Ask before deleting anything (`DELETE /api/requests/:id`, `/api/folders/:id`, `/api/collections/:id`).

### Environments

```bash
rq "$REQSPACE_URL/api/workspaces/$WS/environments"                  # environments with their variables
rq "$REQSPACE_URL/api/workspaces/$WS/global-environment"            # the workspace's global variables
rq -X POST "$REQSPACE_URL/api/workspaces/$WS/environments" \
  -d '{"name":"dev","variables":[{"key":"baseUrl","initialValue":"https://api.dev.example.com","currentValue":"https://api.dev.example.com","enabled":true}]}'
# PUT replaces the whole variables list: GET it, change it, send all of it back
rq -X PUT "$REQSPACE_URL/api/environments/$ENV" \
  -d '{"variables":[{"key":"baseUrl","initialValue":"https://api.example.com","currentValue":"https://api.example.com","enabled":true}]}'
```

A variable is `{key, initialValue, currentValue, enabled}` (add `"isSecret":true` for a secret). Set `initialValue` and
`currentValue` to the same value: the editor shows them, and a variable with only a `value` field looks empty there.
Secret variable values may come back masked for viewers; do not write a masked value back.

### Run a saved request

The reqSpace server stores requests; it does not send them for you. To run one:

1. `GET /api/requests/:id` for the method, URL, headers, params and body.
2. Get the variables from the environment the user names (or the global environment) and replace each
   `{{name}}` in the URL, headers and body. Ask which environment to use when it is not clear. A name defined in
   several places takes the first of: personal (profile) variables, environment, collection variables, global.
3. Send it yourself with `curl` and show the status, the important headers and the body.
   Do not send the reqSpace token to the target API, and confirm with the user before a request that changes
   data (POST/PUT/PATCH/DELETE) on a real system.

Pre-request and test scripts are not run this way; say so when the request has them.

## Errors

Errors are JSON `{ "message": "...", "code": "..." }`.

| Status / code | Meaning | What to do |
| --- | --- | --- |
| 401 `TOKEN_EXPIRED` | the token's expiry date passed | Ask the user to create a new token (or **Regenerate** it) in **Settings > Access tokens** and download the new env file into this folder (replacing the old one). |
| 401 `TOKEN_REVOKED` | revoked, regenerated, or the user changed their password | Same as above. |
| 401 `TOKEN_INVALID` | unknown token, or the user is suspended or deleted | Check that the env file holds the full token (when both `.env` and `reqspace.env` exist, `reqspace.env` wins); otherwise same as above. |
| 403 `PASSWORD_CHANGE_REQUIRED` | the account must change its password first | Ask the user to sign in to reqSpace and change the password, then create a new token (the change revokes the old ones). |
| 403 `TOKEN_SUPERADMIN_FORBIDDEN` | super admin accounts cannot use tokens | Ask the user for a token from a regular account. |
| 403 `TOKEN_NOT_ALLOWED` | this endpoint only works from a signed-in browser session (tokens, password, personal settings) | Tell the user to do it in the reqSpace UI. |
| 403 (no code) | the user lacks the role for this workspace/collection | Explain which role is needed (viewer reads, editor changes); do not retry. |
| 404 | not found, or not visible to this user | Re-list to get the right id. |
| 400 | invalid body (`issues` lists the fields) | Fix the body using `/api/openapi.json`. |
| 429 | rate limit | Wait a minute and retry, sending fewer calls. |
