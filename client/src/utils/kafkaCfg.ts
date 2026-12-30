import type { ConnectionSettings } from '../store/requestStore';

/** The settings the desktop app connects with, from a Kafka connection (tab or saved request), variables resolved. */
export function buildKafkaCfg(rawUrl: string, conn: ConnectionSettings, secrets: Record<string, string>, resolve: (text: string) => string) {
  return {
    brokers: resolve(rawUrl).replace(/^kafka:\/\//, ''),
    topic: resolve(conn.kafkaTopic ?? '').trim(),
    groupId: resolve(conn.kafkaGroup ?? '').trim() || undefined,
    clientId: resolve(conn.kafkaClientId ?? '').trim() || undefined,
    fromBeginning: !!conn.kafkaFromBeginning,
    partition: /^\d+$/.test((conn.kafkaPartition ?? '').trim()) ? Number(conn.kafkaPartition) : undefined,
    sasl: !!conn.kafkaSasl,
    mechanism: conn.kafkaMechanism ?? 'plain',
    username: resolve(conn.kafkaUsername ?? ''),
    password: resolve(secrets.kafkaPassword ?? ''),
    ssl: !!conn.kafkaSsl,
    rejectUnauthorized: conn.kafkaVerifySsl !== false,
    ca: secrets.kafkaCa || undefined,
    cert: secrets.kafkaCert || undefined,
    key: secrets.kafkaKey || undefined,
  };
}
export type KafkaCfg = ReturnType<typeof buildKafkaCfg>;
