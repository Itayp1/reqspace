import { QueryInterface } from 'sequelize';
import { sealJsonColumnSecrets } from '../../utils/sealAtRest';

/**
 * Seals the connection-tab secrets (WebSocket token/password, Kafka password, Kafka mTLS key) that older
 * versions stored as plaintext inside requests.settings. Already sealed values are left alone, so re-running
 * is safe. Without a key nothing happens here; sealPendingSecrets() seals them at boot once a key exists.
 */
export async function up({ context: qi }: { context: QueryInterface }) {
  await sealJsonColumnSecrets(qi);
}

export async function down() {
  // Irreversible by design: secrets stay sealed.
}
