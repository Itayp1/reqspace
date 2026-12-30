// Desktop-only live connections (Kafka, and WebSocket with auth headers / SSL options).
// Browsers can do neither, so they run in the Electron main process. No Electron
// imports: `emit(id, event)` is injected so this can run under plain Node.
const { Kafka, logLevel } = require('kafkajs');
const Batch = require('kafkajs/src/consumer/batch');
const WebSocket = require('ws');

const sessions = new Map(); // id -> { close(), send(payload), commit?(m) }
const opening = new Map(); // id -> the Kafka open still on its way; close() forgets it, and it then closes itself

const lines = (s) => String(s || '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

function kafkaClient(cfg) {
  const ssl = cfg.ssl
    ? {
        rejectUnauthorized: cfg.rejectUnauthorized !== false,
        ...(cfg.ca ? { ca: [cfg.ca] } : {}),
        ...(cfg.cert ? { cert: cfg.cert } : {}),
        ...(cfg.key ? { key: cfg.key } : {}),
      }
    : false;
  const sasl = cfg.sasl
    ? { mechanism: cfg.mechanism || 'plain', username: cfg.username || '', password: cfg.password || '' }
    : undefined;
  return new Kafka({
    clientId: cfg.clientId || 'reqspace',
    brokers: lines(cfg.brokers),
    ssl,
    sasl,
    logLevel: logLevel.NOTHING,
    connectionTimeout: 8000,
    retry: { retries: 2 },
  });
}

// Reads a topic the way a bystander does: straight from its partitions, without a consumer group.
// A kafkajs consumer always joins a group, and in the group of a live service it takes messages away from that
// service. Fetching by partition joins nothing and commits nothing, so nobody else can miss a message because of us.
// kafkajs has no public API for it, hence its internal Cluster and Batch.
async function kafkaRead(kafka, cfg, emit) {
  const { topic } = cfg;
  const createCluster = kafka[Object.getOwnPropertySymbols(kafka).find((s) => s.description === 'private:Kafka:createCluster')];
  const next = new Map(); // partition -> offset to read from
  let cluster;
  let stopped = false;

  const connect = async () => {
    // allowAutoTopicCreation off: looking at a topic must not create it. isolationLevel 1: committed messages only.
    cluster = createCluster({ metadataMaxAge: 300000, allowAutoTopicCreation: false, isolationLevel: 1 });
    await cluster.connect();
    await cluster.addTargetTopic(topic);
  };
  const offsetsAt = async (partitions, fromBeginning) => {
    const [t] = await cluster.fetchTopicsOffset([{ topic, fromBeginning, partitions: partitions.map((partition) => ({ partition })) }]);
    return new Map(t.partitions.map((p) => [p.partition, BigInt(p.offset)]));
  };
  // Old messages are deleted and topics are recreated: keep every position inside what the broker has.
  const clamp = async () => {
    const [first, last] = await Promise.all([true, false].map((b) => offsetsAt([...next.keys()], b)));
    for (const [p, o] of next) next.set(p, o < first.get(p) ? first.get(p) : o > last.get(p) ? last.get(p) : o);
  };
  // Where a group is, read from the outside.
  const groupPositions = async () => {
    const admin = kafka.admin();
    try {
      await admin.connect();
      const [t] = await admin.fetchOffsets({ groupId: cfg.groupId, topics: [topic] });
      return new Map(t.partitions.map((p) => [p.partition, BigInt(p.offset)]).filter(([, o]) => o >= 0n));
    } catch (err) {
      emit({ type: 'info', text: `Could not read the position of group ${cfg.groupId} (${err.message}). Starting from the ${cfg.fromBeginning ? 'beginning' : 'newest messages'}.` });
      return new Map();
    } finally {
      await admin.disconnect().catch(() => {});
    }
  };

  const fetchFrom = async (nodeId, partitions) => {
    const broker = await cluster.findBroker({ nodeId });
    const { responses } = await broker.fetch({
      maxWaitTime: 500, minBytes: 1, maxBytes: 10485760, isolationLevel: 1,
      topics: [{ topic, partitions: partitions.map((partition) => ({ partition, fetchOffset: String(next.get(partition)), maxBytes: 1048576 })) }],
    });
    for (const data of responses.flatMap((r) => r.partitions)) {
      if (stopped) return;
      const { partition } = data;
      const batch = new Batch(topic, String(next.get(partition)), data);
      for (const message of batch.messages) {
        emit({
          type: 'message',
          partition,
          offset: message.offset,
          key: message.key ? message.key.toString() : null,
          value: message.value ? message.value.toString() : '',
          headers: Object.fromEntries(Object.entries(message.headers || {}).map(([k, v]) => [k, v == null ? '' : v.toString()])),
          timestamp: message.timestamp,
        });
      }
      if (batch.rawMessages.length) next.set(partition, BigInt(batch.lastOffset()) + 1n);
    }
  };
  const loop = async () => {
    let lost = false; // told once per outage
    while (!stopped) {
      try {
        if (lost) {
          await cluster.disconnect().catch(() => {});
          await connect();
          await clamp();
          if (stopped) { await cluster.disconnect().catch(() => {}); return; }
        }
        await cluster.refreshMetadataIfNecessary();
        const leaders = cluster.findLeaderForPartitions(topic, [...next.keys()]);
        if (lost) { lost = false; emit({ type: 'info', text: 'Reconnected to Kafka' }); }
        await Promise.all(Object.entries(leaders).map(([nodeId, partitions]) => fetchFrom(nodeId, partitions)));
      } catch (err) {
        if (stopped) return;
        const why = String(err.message || '').replace(/[:\s]+$/, '');
        if (!lost) emit({ type: 'error', error: `Kafka connection lost${why ? ` (${why})` : ''}. Reconnecting…` });
        lost = true;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  };

  const stop = async () => { stopped = true; if (cluster) await cluster.disconnect().catch(() => {}); };
  try {
    await connect();
    const all = cluster.findTopicPartitionMetadata(topic).map((p) => p.partitionId);
    const only = Number.isInteger(cfg.partition) ? cfg.partition : null;
    if (only !== null && !all.includes(only)) throw new Error(`Partition ${only} does not exist in topic ${topic}`);
    const partitions = only === null ? all : [only];
    const start = await offsetsAt(partitions, !!cfg.fromBeginning);
    const group = cfg.groupId ? await groupPositions() : new Map();
    for (const p of partitions) next.set(p, group.has(p) ? group.get(p) : start.get(p));
    await clamp();
  } catch (err) {
    await stop();
    throw err;
  }
  void loop();
  return stop;
}

// Nobody should find out days later that a forgotten tab is still reading a topic.
const KAFKA_MAX_MINUTES = 5;

// How long "send and wait for a message" waits for the broker before it gives up (the request is then not sent).
const KAFKA_WAIT_CONNECT_MS = 15_000;

// `waitOnly`: the reader behind "send and wait for a message": no producer, no group, newest messages only.
async function kafkaOpen(id, cfg, emit, waitOnly, stillWanted) {
  if (!lines(cfg.brokers).length) throw new Error('Brokers are required (host:port)');
  if (!cfg.topic) throw new Error('Topic is required');
  const kafka = kafkaClient(cfg);
  const producer = waitOnly ? null : kafka.producer();
  const quit = async () => { if (producer) await producer.disconnect().catch(() => {}); };
  let stopReading;
  try {
    if (producer) await producer.connect();
    stopReading = await kafkaRead(kafka, waitOnly ? { ...cfg, groupId: undefined, fromBeginning: false } : cfg, (ev) => emit(id, ev));
  } catch (err) {
    await quit();
    throw err;
  }
  // Cancel (or a closed window) while it was connecting.
  if (!stillWanted()) {
    await Promise.all([stopReading(), quit()]);
    throw new Error('Canceled');
  }
  const timer = setTimeout(() => {
    if (sessions.get(id) !== session) return;
    void close(id);
    emit(id, { type: 'closed', reason: `Disconnected after ${KAFKA_MAX_MINUTES} minutes, so a forgotten tab does not keep reading. Connect again to go on.` });
  }, KAFKA_MAX_MINUTES * 60_000);
  const session = {
    async close() { clearTimeout(timer); await Promise.all([stopReading(), quit()]); },
    async send({ key, value, headers }) {
      if (!producer) throw new Error('reqSpace only reads while it waits for a message');
      await producer.send({ topic: cfg.topic, messages: [{ key: key || null, value: String(value ?? ''), headers: headers || {} }] });
    },
    // Moving a group's position makes its service skip messages. An older page may still ask for it.
    async commit() { throw new Error('reqSpace only reads: it does not move the position of a group'); },
  };
  sessions.set(id, session);
}

/** Topics and consumer groups of the broker, for the pickers. */
async function kafkaList(cfg) {
  if (!lines(cfg.brokers).length) throw new Error('Brokers are required (host:port)');
  const admin = kafkaClient(cfg).admin();
  await admin.connect();
  try {
    const topics = (await admin.listTopics()).filter((t) => !t.startsWith('__')).sort();
    const groups = (await admin.listGroups()).groups.map((g) => g.groupId).sort();
    return { topics, groups };
  } finally {
    await admin.disconnect().catch(() => {});
  }
}

function wsOpen(id, cfg, emit) {
  return new Promise((resolve, reject) => {
    const protocols = lines(cfg.protocols);
    const ws = new WebSocket(cfg.url, protocols.length ? protocols : undefined, {
      headers: cfg.headers || {},
      rejectUnauthorized: cfg.rejectUnauthorized !== false,
    });
    let opened = false;
    ws.on('open', () => {
      opened = true;
      sessions.set(id, { close: () => ws.close(), send: ({ value }) => ws.send(String(value)) });
      resolve(ws.protocol || '');
    });
    // Binary frames keep their bytes (the renderer formats them like the browser does); text frames stay strings.
    ws.on('message', (data, isBinary) => emit(id, isBinary ? { type: 'message', value: '', binary: new Uint8Array(data) } : { type: 'message', value: data.toString() }));
    // A non-101 upgrade answer: reject and drop the socket, or the open request leaks.
    ws.on('unexpected-response', (req, res) => { reject(new Error(`HTTP ${res.statusCode} ${res.statusMessage || ''}`.trim())); res.socket.destroy(); req.destroy(); });
    ws.on('error', (err) => (opened ? emit(id, { type: 'error', error: err.message }) : reject(err)));
    ws.on('close', () => { sessions.delete(id); if (opened) emit(id, { type: 'closed' }); });
  });
}

async function open(id, kind, cfg, emit) {
  await close(id);
  if (kind === 'ws') return wsOpen(id, cfg, emit);
  if (kind !== 'kafka' && kind !== 'kafka-wait') throw new Error(`Unknown connection kind: ${kind}`);
  const attempt = {};
  opening.set(id, attempt);
  const work = kafkaOpen(id, cfg, emit, kind === 'kafka-wait', () => opening.get(id) === attempt);
  let timer;
  try {
    if (kind === 'kafka') await work;
    else {
      await Promise.race([work, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('The broker did not answer within 15 seconds')), KAFKA_WAIT_CONNECT_MS);
      })]);
    }
  } catch (err) {
    work.catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
    if (opening.get(id) === attempt) opening.delete(id);
  }
  return '';
}

async function close(id) {
  opening.delete(id);
  const s = sessions.get(id);
  sessions.delete(id);
  if (s) await s.close();
}

/** Closes every live session (the page that owned them reloaded or went away). */
async function closeAll() {
  opening.clear();
  await Promise.all([...sessions.keys()].map((id) => close(id).catch(() => {})));
}

async function send(id, payload) {
  const s = sessions.get(id);
  if (!s) throw new Error('Not connected');
  await s.send(payload);
}

async function commit(id, m) {
  const s = sessions.get(id);
  if (!s || !s.commit) throw new Error('Not connected');
  await s.commit(m);
}

module.exports = { open, close, closeAll, send, commit, kafkaList };
