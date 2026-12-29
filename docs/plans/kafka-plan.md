# Plan: Kafka in the desktop app, and a Kafka test server

Written 2026-12-29. Status: part A done (not pushed), parts B and C done, parts D and E not started.

## Current state (verified)
- Kafka runs only in the desktop app: `client/src/components/request/ConnectionEditor.tsx` -> `preload.js` -> `main.js` -> `electron/connections.js` (`kafkajs` 2.2.4). The computer connects straight to the broker; the reqSpace server is not involved.
- `kafkajs` 2.2.4 works against a real Kafka 4.4 (plain, no login): connect, send, receive, manual commit, topic and group lists.
- Reading with the consumer group of a live service and the default settings makes the service miss messages. Measured: the app read 3, the service then got 0. With "Commit offset when marked read" on and nothing marked, the service got all 3.
- SASL (SCRAM-SHA-512), SSL and ACLs work through `electron/connections.js` against the Oracle server (part B). Not tested yet: the Electron screen itself.

## A. Connection fixes (done: commit `84f11af5`)
- A partition the user did not choose is no longer committed.
- A failed open leaves nothing connected.
- A lost broker, and the reconnect, are shown on screen.

## B. Test server on Oracle
Purpose: what a plain local broker does not cover (SASL, SSL, ACLs), reachable from the Mac and from Windows. Test data only.

| Topic | Decision |
|---|---|
| Image | `apache/kafka`, version pinned, one node, KRaft (no ZooKeeper), arm64 |
| Where | Coolify on `oracle-coolify`, as a Docker Compose service |
| Access | Tailscale only: ports are published on the Tailscale address, never on `0.0.0.0`. No Cloudflare hostname (Kafka is TCP, not HTTP) |
| Port 19092 | Plain, no login. Anyone on our tailnet has full access, so no real data here |
| Port 19093 | SASL (SCRAM-SHA-512) over SSL, own CA, certificate valid for the Tailscale address |
| Users | `reqspace-admin` (everything); `reqspace-limited` (only topics and groups that start with `reqspace-`) |
| Memory | Java heap 512 MB, container limit 1 GB |
| Data | A named volume, kept 24 hours, size-limited per partition |
| Passwords | Generated on the server. Never in git, in chat or in command output |

Steps:
1. Check free memory and disk, used ports, the firewall, and that Docker can bind to the Tailscale address after a reboot. **Stop and report if any of these fails.**
2. Create the CA, the server certificate and the passwords on the server.
3. Create the service in Coolify and deploy it.
4. Create the two users, the ACLs, and the topics `reqspace-demo` (3 partitions) and `private-demo` (the limited user has no access).
5. Verify (below), then record the service in the `deployments` repo notes.

Done when:
- From the Mac: 19092 works; 19093 works with the CA and a correct password.
- A wrong password, a missing CA, and `private-demo` as the limited user each fail with a clear error.
- Both ports are closed on the server's public address.
- The broker comes back by itself, with its data, after a container restart.

Result (2026-12-29): all of the above verified. Service `reqspace-kafka-test`, notes in `deployments/kafka/README.md`. Not tested: a reboot of the whole server (Docker may start before Tailscale; Garage has the same risk).

Remove it: delete the service and its volume in Coolify (ask the owner first).

## C. Fixes from the review (done 2026-12-29, not pushed)
Tests go into `client/src/transport/httpRequest.test.ts`, "desktop Kafka connection".
1. A connection that failed for good while joining the group (e.g. no permission) must not show as connected. Reproduced on the Oracle server with `reqspace-limited` and group `billing-service`: open reports success right after the broker refused the group.
2. Temporary groups shared a name when opened in the same millisecond, and stayed on the broker. Solved by the next section: there are no groups any more.

## C2. Never take messages from a service (done 2026-12-29, not pushed; owner's top requirement)
- The app reads straight from the partitions and never joins a consumer group, even when a group ID is entered. It commits nothing. "Commit offset when marked read" is removed.
- A group ID only means "start where this group is". No permission for the group: the app says so and starts from the newest messages (or the beginning, if chosen). Reading needs permission for the topic only.
- Every Kafka connection closes by itself after 5 minutes (`KAFKA_MAX_MINUTES` in `electron/connections.js`).
- A missing topic is refused and no longer created by looking at it.
- An older desktop app still joins groups, so the page does not send it the group ID.
- Verified on both brokers: a live service and the app with the same group ID, 330 messages sent. The service got all 330, no duplicates, no rebalance; the app got all 300 sent while it was connected.
- It uses kafkajs internals (`src/cluster`, `src/consumer/batch`): re-check when kafkajs is upgraded.
- "Verify server certificate" is off when SSL is turned on in a new connection (owner, 2026-12-29). Connections saved earlier keep the check.
- Before release: update the Kafka section of the docs site (it still says you can commit on read).

## D. Screen (needs a prototype and the owner's approval first)
- Start from: Latest, Earliest, Offset, Timestamp, or a group's position, as one clear choice.
- Show the time left before the automatic disconnect; decide whether the 5 minutes can be changed or extended.

## E. Automatic test against a real broker
- One Actions job with Kafka in a container inside the job: send, receive, partition filter, a live service in the same group, failed open.
- It does not use the Oracle server, so CI does not depend on Tailscale or on that machine.
- The script lives in `scripts/`. Broker outage tests stay local, not on the shared server.
