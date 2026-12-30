import { DataTypes, Model, Optional } from 'sequelize';
import { getSequelize } from '../sequelize';
import { v4 as uuidv4 } from 'uuid';
import { secretJsonAttribute } from '../../utils/fieldSecrets';

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// USERS
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlUser extends Model {
  declare id: string;
  declare name: string;
  declare email: string;
  declare passwordHash: string | null;
  declare authType: string;
  declare isSuperAdmin: boolean;
  declare status: string;
  declare avatar: string | null;
  declare settings: string; // JSON
  declare clientCertificates: string; // JSON
  declare historyUsedBytes: number;
  declare mustChangePassword: boolean;
  declare tempPasswordExpiresAt: Date | null;
  declare lastLoginAt: Date | null;
  declare tokenVersion: number;
  declare selfRegistered: boolean;
  declare createdAt: Date;
  declare updatedAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// WORKSPACES
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlWorkspace extends Model {
  declare id: string;
  declare name: string;
  declare description: string;
  declare ownerId: string;
  declare isPublic: boolean;
  declare isPersonal: boolean;
  declare filesUsedBytes: number;
  declare createdAt: Date;
  declare updatedAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// COLLECTIONS
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlFileBlob extends Model {}
export class SqlFileBlobData extends Model {}
export class SqlFileRef extends Model {}

export class SqlCollection extends Model {
  declare id: string;
  declare workspaceId: string;
  declare name: string;
  declare description: string;
  declare variables: string; // JSON
  declare auth: string; // JSON
  declare preRequestScript: string;
  declare testScript: string;
  declare roles: string; // JSON: the people list [{ userId | email, role: 'viewer' | 'editor' }]
  declare access: string; // always 'everyone' ('listed' was removed 2026-12-14; docs/plans/collection-access-spec.md)
  declare environmentIds: string | null; // JSON: attached environment ids, default first (collection-environment-spec)
  declare order: number;
  declare createdBy: string;
  declare updatedBy: string | null;
  declare updatedBySession: string | null;
  declare version: number;
  declare createdAt: Date;
  declare updatedAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// FOLDERS
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlFolder extends Model {
  declare id: string;
  declare collectionId: string;
  declare parentFolderId: string | null;
  declare name: string;
  declare description: string;
  declare auth: string; // JSON
  declare preRequestScript: string;
  declare testScript: string;
  declare roles: string; // JSON
  declare order: number;
  declare updatedBy: string | null;
  declare updatedBySession: string | null;
  declare version: number;
  declare createdAt: Date;
  declare updatedAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// REQUESTS
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlRequest extends Model {
  declare id: string;
  declare collectionId: string;
  declare folderId: string | null;
  declare name: string;
  declare method: string;
  declare url: string;
  declare params: string; // JSON
  declare headers: string; // JSON
  declare auth: string; // JSON
  declare body: string; // JSON
  declare settings: string; // JSON
  declare preRequestScript: string;
  declare testScript: string;
  declare description: string;
  declare order: number;
  declare comments: string; // JSON
  declare createdBy: string;
  declare updatedBy: string | null;
  declare updatedBySession: string | null;
  declare version: number;
  declare createdAt: Date;
  declare updatedAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// ENVIRONMENTS
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlEnvironment extends Model {
  declare id: string;
  declare workspaceId: string;
  declare name: string;
  declare variables: string; // JSON
  declare color: string | null;
  declare askBeforeSend: string | null;
  declare createdBy: string;
  declare updatedBy: string | null;
  declare updatedBySession: string | null;
  declare version: number;
  declare createdAt: Date;
  declare updatedAt: Date;
}

export class SqlGlobalEnvironment extends Model {
  declare id: string;
  declare workspaceId: string;
  declare variables: string; // JSON
  declare updatedBy: string | null;
  declare updatedBySession: string | null;
  declare version: number;
  declare updatedAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// HISTORY
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlHistory extends Model {
  declare id: string;
  declare userId: string;
  declare workspaceId: string;
  declare method: string;
  declare url: string;
  declare statusCode: number | null;
  declare duration: number | null;
  declare requestData: string; // JSON
  declare responseData: string; // JSON
  declare responseSizeBytes: number;
  declare createdAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// AUDIT LOGS
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlAuditLog extends Model {
  declare id: string;
  declare userId: string;
  declare action: string;
  declare targetType: string | null;
  declare targetId: string | null;
  declare ip: string | null;
  declare details: string | null; // JSON
  declare createdAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// SYSTEM CONFIG
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlSystemConfig extends Model {
  declare id: string;
  declare auth: string; // JSON
  declare history: string; // JSON
  declare proxy: string; // JSON
  declare server: string | null; // JSON
  declare updatedAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// SHARED LINKS
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlSharedLink extends Model {
  declare id: string;
  declare shortId: string;
  declare collectionId: string;
  declare workspaceId: string;
  declare token: string;
  declare createdBy: string;
  declare expiresAt: Date | null;
  declare createdAt: Date;
  declare variables: string | null; // JSON [{ key, value|null, secret, origin }]; values sealed at rest
  declare envMode: string | null; // 'none' | 'environment' | 'custom'
  declare sourceEnvironmentId: string | null;
  declare sourceEnvironmentName: string | null;
  declare servers: string | null; // JSON { hostVariable, items: [{ name, address, live, default }] }: Test / Production on one link
  declare label: string | null;
  declare showName: boolean;
  declare accessCount: number;
  declare lastAccessedAt: Date | null;
  declare codeHash: string | null;
  declare codeAttempts: number;
  declare lockedAt: Date | null;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// LOCAL VARIABLES
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
export class SqlLocalVariable extends Model {
  declare id: string;
  declare workspaceId: string;
  declare userId: string;
  declare variables: string; // JSON
  declare createdAt: Date;
  declare updatedAt: Date;
}

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€
// INIT ג€” define all models
// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

// -------------------------------------------------
// USER PROFILE VARIABLES (cross-workspace, per-user)
// -------------------------------------------------
export class SqlUserProfileVariable extends Model {
  declare id: string;
  declare userId: string;
  declare variables: string; // JSON
  declare updatedAt: Date;
}

// -------------------------------------------------
// COLLECTION FORKS
// -------------------------------------------------
export class SqlCollectionFork extends Model {
  declare id: string;
  declare sourceCollectionId: string;
  declare forkedCollectionId: string;
  declare forkedByUserId: string;
  declare forkedAt: Date;
  declare lastSyncAt: Date | null;
  declare lastSyncError: string | null;
}

// -------------------------------------------------
// FORK ITEM HASHES
// -------------------------------------------------
export class SqlForkItemHash extends Model {
  declare id: string;
  declare forkId: string;
  declare itemType: string;
  declare itemId: string;
  declare sourceItemId: string;
  declare baseHash: string;
}
// ──────────────────────────────────────────────────────────────────────────────
// FP ERRORS (client and server faults, reviewed in the admin screen)
// ──────────────────────────────────────────────────────────────────────────────
// -------------------------------------------------
// API SCHEMAS (imported WSDL: original documents + prepared validation set)
// -------------------------------------------------
/** Recycle bin: one row per deletion, and one `trash_items` row per record it removed. */
export class SqlTrashEntry extends Model {
  declare id: string;
  declare workspaceId: string;
  declare itemType: string;
  declare itemId: string;
  declare name: string;
  declare collectionId: string;
  declare location: string;
  declare requestCount: number;
  declare deletedBy: string;
  declare deletedAt: Date;
}

export class SqlTrashItem extends Model {
  declare id: number;
  declare entryId: string;
  declare kind: string;
  declare payload: string;
}

export class SqlApiSchema extends Model {
  declare id: string;
  declare collectionId: string;
  declare kind: string;
  declare name: string;
  declare sourceUrl: string | null;
  declare files: string;
  declare validation: string;
  declare sha256: string;
  declare sizeBytes: number;
  declare createdBy: string;
  declare refreshedAt: Date | null;
  declare refreshedBy: string | null;
  declare sourceKind: string | null;
  declare createdAt: Date;
  declare updatedAt: Date;
}
// -------------------------------------------------
// REQUEST SNAPSHOTS (a saved request + response under a request; secrets sealed when included)
// -------------------------------------------------
export class SqlRequestSnapshot extends Model {
  declare id: string;
  declare requestId: string;
  declare collectionId: string;
  declare workspaceId: string;
  declare name: string;
  declare description: string | null;
  declare request: string; // JSON (auth and secret header values sealed)
  declare responseStatus: number;
  declare responseStatusText: string | null;
  declare responseHeaders: string; // JSON
  declare responseBody: string | null;
  declare responseTime: number;
  declare responseSize: number;
  declare bodyTruncated: boolean;
  declare binary: boolean;
  declare isSample: boolean;
  declare secretsIncluded: boolean;
  declare createdBy: string;
  declare createdAt: Date;
  declare updatedAt: Date;
}
// -------------------------------------------------
// WORKSPACE INVITES (pending until the invitee next signs in or registers)
// -------------------------------------------------
export class SqlWorkspaceInvite extends Model {
  declare id: string;
  declare workspaceId: string;
  declare email: string;
  declare role: string;
  declare invitedBy: string;
  declare createdAt: Date;
}

export class SqlWorkspaceInviteLink extends Model {
  declare id: string;
  declare workspaceId: string;
  declare tokenHash: string;
  declare role: string;
  declare singleUse: boolean;
  declare expiresAt: Date;
  declare useCount: number;
  declare revokedAt: Date | null;
  declare createdBy: string;
  declare collectionId: string | null;
  declare access: string | null;
  declare createdAt: Date;
}

/** A link mailed for a waiting email invite (INVITE-MAIL). */
export class SqlInviteMail extends Model {
  declare id: string;
  declare inviteId: string;
  declare workspaceId: string;
  declare email: string;
  declare role: string;
  declare collectionId: string | null;
  declare tokenHash: string;
  declare expiresAt: Date;
  declare usedAt: Date | null;
  declare createdAt: Date;
}

/** A host the scripts of a workspace may call (spec: docs/plans/script-allowed-hosts-spec.md). */
export class SqlWorkspaceScriptHost extends Model {
  declare id: string;
  declare workspaceId: string;
  declare host: string;
  declare addedBy: string | null;
  declare source: string;
  declare createdAt: Date;
}

/** The result of a move of a guest's browser data into an account (POST /workspaces/:id/import-local), by the client's migration id: a retry gets the first answer back. */
export class SqlLocalImport extends Model {
  declare id: string;
  declare userId: string;
  declare workspaceId: string;
  declare result: string; // JSON
  declare createdAt: Date;
}

/** One row per (workspace, user). Sole store of workspace membership; see db/workspaceMembersSync.ts. */
export class SqlWorkspaceMember extends Model {
  declare workspaceId: string;
  declare userId: string;
  declare role: string;
  declare joinedAt: Date;
  declare invitedBy: string | null;
}

export class SqlAccessToken extends Model {
  declare id: string;
  declare userId: string;
  declare name: string;
  declare tokenHash: string;
  declare expiresAt: Date;
  declare revokedAt: Date | null;
  declare revokedReason: string | null;
  declare lastUsedAt: Date | null;
  declare createdAt: Date;
}

export class SqlFpError extends Model {
  declare id: string;
  declare source: string;
  declare kind: string;
  declare message: string;
  declare stack: string | null;
  declare componentStack: string | null;
  declare route: string | null;
  declare method: string | null;
  declare status: number | null;
  declare userId: string | null;
  declare userAgent: string | null;
  declare fingerprint: string;
  declare repeats: number;
  declare createdAt: Date;
}

export function initSqlModels() {
  const sq = getSequelize();

  SqlUser.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    name: { type: DataTypes.STRING(255), allowNull: false },
    email: { type: DataTypes.STRING(255), allowNull: false, unique: true },
    passwordHash: { type: DataTypes.TEXT, allowNull: true },
    authType: { type: DataTypes.STRING(20), defaultValue: 'password' },
    isSuperAdmin: { type: DataTypes.BOOLEAN, defaultValue: false },
    status: { type: DataTypes.STRING(20), defaultValue: 'active' },
    avatar: { type: DataTypes.STRING(255), allowNull: true },
    settings: { type: DataTypes.TEXT, defaultValue: '{}', ...secretJsonAttribute('settings', 'settings') },
    clientCertificates: { type: DataTypes.TEXT('long'), defaultValue: () => '[]' },
    historyUsedBytes: { type: DataTypes.INTEGER, defaultValue: 0 },
    mustChangePassword: { type: DataTypes.BOOLEAN, defaultValue: false },
    // Set by an admin's password reset; counts only while mustChangePassword is true. Null = no expiry.
    tempPasswordExpiresAt: { type: DataTypes.DATE, allowNull: true },
    lastLoginAt: { type: DataTypes.DATE, allowNull: true },
    tokenVersion: { type: DataTypes.INTEGER, defaultValue: 0, allowNull: false },
    selfRegistered: { type: DataTypes.BOOLEAN, defaultValue: false, allowNull: false },
  }, { sequelize: sq, tableName: 'users', timestamps: true });

  SqlWorkspace.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    name: { type: DataTypes.STRING(255), allowNull: false },
    description: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    ownerId: { type: DataTypes.STRING(36), allowNull: false },
    isPublic: { type: DataTypes.BOOLEAN, defaultValue: false },
    // The auto-created workspace every user gets on signup (see
    // createPersonalWorkspace) — the only valid fork *target*, per the fork
    // restriction in routes/forks.ts. Not user-editable.
    isPersonal: { type: DataTypes.BOOLEAN, defaultValue: false },
    // Bytes of attached files (file_blobs) held by this workspace.
    filesUsedBytes: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
  }, { sequelize: sq, tableName: 'workspaces', timestamps: true, indexes: [
    { fields: ['ownerId'] },
    { name: 'idx_workspaces_is_public', fields: ['isPublic'] },
    { name: 'idx_workspaces_created_id', fields: ['createdAt', 'id'] },
  ] });

  // Attached files: content-addressed per workspace, the bytes in their own table so metadata queries stay light.
  SqlFileBlob.init({
    id: { type: DataTypes.STRING(36), primaryKey: true },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    sha256: { type: DataTypes.STRING(64), allowNull: false },
    sizeBytes: { type: DataTypes.INTEGER, allowNull: false },
    contentType: { type: DataTypes.STRING(255), allowNull: false },
    createdBy: { type: DataTypes.STRING(36), allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  }, { sequelize: sq, tableName: 'file_blobs', timestamps: false, indexes: [{ unique: true, fields: ['workspaceId', 'sha256'] }] });
  SqlFileBlobData.init({
    blobId: { type: DataTypes.STRING(36), primaryKey: true },
    data: { type: DataTypes.BLOB('long'), allowNull: false },
  }, { sequelize: sq, tableName: 'file_blob_data', timestamps: false });
  SqlFileRef.init({
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    sha256: { type: DataTypes.STRING(64), allowNull: false },
    ownerType: { type: DataTypes.STRING(16), allowNull: false },
    ownerId: { type: DataTypes.STRING(36), allowNull: false },
  }, { sequelize: sq, tableName: 'file_refs', timestamps: false, indexes: [{ fields: ['ownerType', 'ownerId'] }, { fields: ['workspaceId', 'sha256'] }] });

  // No foreign keys on purpose: sync({ alter: true }) rebuilds SQLite tables and would cascade-delete these rows.
  SqlWorkspaceMember.init({
    workspaceId: { type: DataTypes.STRING(36), primaryKey: true },
    userId: { type: DataTypes.STRING(36), primaryKey: true },
    role: { type: DataTypes.STRING(20), allowNull: false },
    joinedAt: { type: DataTypes.DATE, allowNull: false },
    invitedBy: { type: DataTypes.STRING(36), allowNull: true },
  }, { sequelize: sq, tableName: 'workspace_members', timestamps: false,
    indexes: [{ name: 'idx_wsm_user_ws', fields: ['userId', 'workspaceId'] }] });

  SqlCollection.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    name: { type: DataTypes.STRING(255), allowNull: false },
    description: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    variables: { type: DataTypes.TEXT('long'), defaultValue: () => '[]', ...secretJsonAttribute('variables', 'variables') },
    // Ancestor auth for requests set to `inherit` — see migration 015.
    auth: { type: DataTypes.TEXT('long'), defaultValue: () => '{"type":"none"}', ...secretJsonAttribute('auth', 'auth') },
    preRequestScript: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    testScript: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    roles: { type: DataTypes.TEXT, defaultValue: '[]' },
    // Who can open it: everyone in the workspace (by workspace role) or only the people in `roles`. See migration 041.
    access: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'everyone' },
    // The environments attached to it, in order (the first is its default). See migration 042.
    environmentIds: { type: DataTypes.TEXT, allowNull: true, defaultValue: '[]' },
    order: { type: DataTypes.INTEGER, defaultValue: 0 },
    createdBy: { type: DataTypes.STRING(36), allowNull: false },
    updatedBy: { type: DataTypes.STRING(36), allowNull: true },
    updatedBySession: { type: DataTypes.STRING(64), allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  }, {
    sequelize: sq, tableName: 'collections', timestamps: true,
    // Index the FK + the field used for ordered listing (Sequelize emits the
    // dialect-correct CREATE INDEX for each backend on sync).
    indexes: [{ fields: ['workspaceId'] }, { fields: ['workspaceId', 'order'] }],
  });

  SqlFolder.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    collectionId: { type: DataTypes.STRING(36), allowNull: false },
    parentFolderId: { type: DataTypes.STRING(36), allowNull: true },
    name: { type: DataTypes.STRING(255), allowNull: false },
    description: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    // Pass-through by default so an untouched folder doesn't shadow its
    // collection's auth — see migration 015.
    auth: { type: DataTypes.TEXT('long'), defaultValue: () => '{"type":"inherit"}', ...secretJsonAttribute('auth', 'auth') },
    preRequestScript: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    testScript: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    roles: { type: DataTypes.TEXT, defaultValue: '[]' },
    order: { type: DataTypes.INTEGER, defaultValue: 0 },
    updatedBy: { type: DataTypes.STRING(36), allowNull: true },
    updatedBySession: { type: DataTypes.STRING(64), allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  }, {
    sequelize: sq, tableName: 'folders', timestamps: true,
    indexes: [{ fields: ['collectionId'] }, { fields: ['collectionId', 'parentFolderId'] }],
  });

  SqlRequest.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    collectionId: { type: DataTypes.STRING(36), allowNull: false },
    folderId: { type: DataTypes.STRING(36), allowNull: true },
    name: { type: DataTypes.STRING(255), allowNull: false },
    method: { type: DataTypes.STRING(10), defaultValue: 'GET' },
    url: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    params: { type: DataTypes.TEXT('long'), defaultValue: () => '[]' },
    headers: { type: DataTypes.TEXT('long'), defaultValue: () => '[]' },
    auth: { type: DataTypes.TEXT('long'), defaultValue: () => '{"type":"none"}', ...secretJsonAttribute('auth', 'auth') },
    body: { type: DataTypes.TEXT('long'), defaultValue: () => '{"mode":"none"}' },
    settings: { type: DataTypes.TEXT('long'), defaultValue: () => '{}', ...secretJsonAttribute('settings', 'settings') },
    preRequestScript: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    testScript: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    description: { type: DataTypes.TEXT('long'), defaultValue: () => '' },
    order: { type: DataTypes.INTEGER, defaultValue: 0 },
    comments: { type: DataTypes.TEXT('long'), defaultValue: () => '[]' },
    createdBy: { type: DataTypes.STRING(36), allowNull: false },
    updatedBy: { type: DataTypes.STRING(36), allowNull: true },
    // CONFLICT-SESSION (migration 035): the client session of the last content write, and the compare-and-set token.
    updatedBySession: { type: DataTypes.STRING(64), allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  }, {
    sequelize: sq, tableName: 'requests', timestamps: true,
    // A 20M-row requests table is unusable without these; the listing queries
    // filter by collectionId (+ folderId) and sort by order.
    indexes: [
      { fields: ['collectionId'] },
      { fields: ['folderId'] },
      { fields: ['collectionId', 'folderId', 'order'] },
    ],
  });

  SqlEnvironment.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    name: { type: DataTypes.STRING(255), allowNull: false },
    variables: { type: DataTypes.TEXT('long'), defaultValue: () => '[]', ...secretJsonAttribute('variables', 'variables') },
    color: { type: DataTypes.STRING(16), allowNull: true },
    askBeforeSend: { type: DataTypes.STRING(16), allowNull: true },
    createdBy: { type: DataTypes.STRING(36), allowNull: false },
    updatedBy: { type: DataTypes.STRING(36), allowNull: true },
    updatedBySession: { type: DataTypes.STRING(64), allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  }, { sequelize: sq, tableName: 'environments', timestamps: true, indexes: [{ fields: ['workspaceId'] }] });

  SqlGlobalEnvironment.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false, unique: true },
    variables: { type: DataTypes.TEXT('long'), defaultValue: () => '[]', ...secretJsonAttribute('variables', 'variables') },
    updatedBy: { type: DataTypes.STRING(36), allowNull: true },
    updatedBySession: { type: DataTypes.STRING(64), allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // Stamped by EnvironmentRepository on every write (migration 036); NULL on rows not saved since.
    updatedAt: { type: DataTypes.DATE, allowNull: true },
  }, { sequelize: sq, tableName: 'global_environments', timestamps: false, updatedAt: 'updatedAt', createdAt: false });

  SqlHistory.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    userId: { type: DataTypes.STRING(36), allowNull: false },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    method: { type: DataTypes.STRING(10) },
    url: { type: DataTypes.TEXT('long') },
    statusCode: { type: DataTypes.INTEGER, allowNull: true },
    duration: { type: DataTypes.INTEGER, allowNull: true },
    requestData: { type: DataTypes.TEXT('long'), defaultValue: () => '{}', ...secretJsonAttribute('requestData', 'historyRequest') },
    responseData: { type: DataTypes.TEXT('long'), defaultValue: () => '{}' },
    responseSizeBytes: { type: DataTypes.INTEGER, defaultValue: 0 },
  }, { sequelize: sq, tableName: 'history', timestamps: true, updatedAt: false, indexes: [{ fields: ['userId', 'workspaceId'] }, { fields: ['createdAt'] }, { fields: ['userId', 'workspaceId', 'createdAt'], name: 'idx_history_user_ws_created' }, { fields: ['userId', 'createdAt'], name: 'idx_history_user_created' }] });

  SqlAuditLog.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    userId: { type: DataTypes.STRING(36), allowNull: false },
    action: { type: DataTypes.STRING(50), allowNull: false },
    targetType: { type: DataTypes.STRING(50), allowNull: true },
    targetId: { type: DataTypes.STRING(36), allowNull: true },
    ip: { type: DataTypes.STRING(45), allowNull: true },
    details: { type: DataTypes.TEXT, allowNull: true },
  }, { sequelize: sq, tableName: 'audit_logs', timestamps: true, createdAt: 'createdAt', updatedAt: false, indexes: [{ fields: ['userId'] }, { fields: ['targetId'] }, { fields: ['createdAt'], name: 'idx_audit_logs_created' }, { fields: ['targetId', 'createdAt'], name: 'idx_audit_logs_target_created' }] });

  SqlSystemConfig.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    auth: { type: DataTypes.TEXT, allowNull: false },
    history: { type: DataTypes.TEXT, allowNull: false },
    proxy: { type: DataTypes.TEXT, allowNull: false },
    server: { type: DataTypes.TEXT, allowNull: true },
  }, { sequelize: sq, tableName: 'system_config', timestamps: false, updatedAt: 'updatedAt', createdAt: false });

  SqlSharedLink.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    shortId: { type: DataTypes.STRING(20), allowNull: false, unique: true },
    collectionId: { type: DataTypes.STRING(36), allowNull: false },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    token: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    createdBy: { type: DataTypes.STRING(36), allowNull: false },
    expiresAt: { type: DataTypes.DATE, allowNull: true },
    variables: { type: DataTypes.TEXT('long'), allowNull: true, ...secretJsonAttribute('variables', 'shareVariables') },
    envMode: { type: DataTypes.STRING(16), allowNull: true },
    sourceEnvironmentId: { type: DataTypes.STRING(36), allowNull: true },
    sourceEnvironmentName: { type: DataTypes.STRING(255), allowNull: true },
    servers: { type: DataTypes.TEXT, allowNull: true },
    label: { type: DataTypes.STRING(120), allowNull: true },
    showName: { type: DataTypes.BOOLEAN, allowNull: true, defaultValue: true },
    accessCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    lastAccessedAt: { type: DataTypes.DATE, allowNull: true },
    codeHash: { type: DataTypes.STRING(200), allowNull: true },
    codeAttempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    lockedAt: { type: DataTypes.DATE, allowNull: true },
  }, {
    sequelize: sq, tableName: 'shared_links', timestamps: true, updatedAt: false,
    indexes: [{ fields: ['createdBy'], name: 'idx_shared_links_created_by' }, { fields: ['expiresAt'], name: 'idx_shared_links_expires' }],
  });

  SqlLocalVariable.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    userId: { type: DataTypes.STRING(36), allowNull: false },
    variables: { type: DataTypes.TEXT('long'), defaultValue: () => '[]', ...secretJsonAttribute('variables', 'variables') },
  }, { sequelize: sq, tableName: 'local_variables', timestamps: true, indexes: [{ fields: ['workspaceId', 'userId'], unique: true }] });

  SqlUserProfileVariable.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    userId: { type: DataTypes.STRING(36), allowNull: false, unique: true },
    variables: { type: DataTypes.TEXT('long'), defaultValue: () => '[]', ...secretJsonAttribute('variables', 'variables') },
  }, { sequelize: sq, tableName: 'user_profile_variables', timestamps: false, updatedAt: 'updatedAt', createdAt: false });

  SqlCollectionFork.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    sourceCollectionId: { type: DataTypes.STRING(36), allowNull: false },
    forkedCollectionId: { type: DataTypes.STRING(36), allowNull: false, unique: true },
    forkedByUserId: { type: DataTypes.STRING(36), allowNull: false },
    forkedAt: { type: DataTypes.DATE, allowNull: false },
    lastSyncAt: { type: DataTypes.DATE, allowNull: true },
    lastSyncError: { type: DataTypes.TEXT, allowNull: true },
  }, { sequelize: sq, tableName: 'collection_forks', timestamps: false, createdAt: false, updatedAt: false,
    indexes: [{ fields: ['sourceCollectionId'] }] }); // forkedCollectionId: unique via the column

  SqlForkItemHash.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    forkId: { type: DataTypes.STRING(36), allowNull: false },
    itemType: { type: DataTypes.STRING(20), allowNull: false },
    itemId: { type: DataTypes.STRING(36), allowNull: false },
    sourceItemId: { type: DataTypes.STRING(36), allowNull: false },
    baseHash: { type: DataTypes.STRING(32), allowNull: false },
  }, { sequelize: sq, tableName: 'fork_item_hashes', timestamps: false, createdAt: false, updatedAt: false,
    indexes: [{ fields: ['forkId'] }, { fields: ['itemId'] }, { fields: ['forkId', 'sourceItemId'], unique: true, name: 'uniq_fork_item_hashes_fork_source' }] });

  SqlApiSchema.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    collectionId: { type: DataTypes.STRING(36), allowNull: false },
    kind: { type: DataTypes.STRING(16), allowNull: false },
    name: { type: DataTypes.STRING(255), allowNull: false },
    sourceUrl: { type: DataTypes.TEXT, allowNull: true },
    files: { type: DataTypes.TEXT('long'), allowNull: false },
    validation: { type: DataTypes.TEXT('long'), allowNull: false },
    sha256: { type: DataTypes.STRING(64), allowNull: false },
    sizeBytes: { type: DataTypes.INTEGER, allowNull: false },
    createdBy: { type: DataTypes.STRING(36), allowNull: false },
    // Refresh WSDL (migration 034): last fetched again (when, by whom) and the source kind (url | file | paste).
    refreshedAt: { type: DataTypes.DATE, allowNull: true },
    refreshedBy: { type: DataTypes.STRING(36), allowNull: true },
    sourceKind: { type: DataTypes.STRING(16), allowNull: true },
  }, { sequelize: sq, tableName: 'api_schemas', timestamps: true,
    indexes: [{ fields: ['collectionId'], name: 'api_schemas_collection_id' }] });

  SqlTrashEntry.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    itemType: { type: DataTypes.STRING(16), allowNull: false },
    itemId: { type: DataTypes.STRING(36), allowNull: false },
    name: { type: DataTypes.STRING(255), allowNull: false },
    collectionId: { type: DataTypes.STRING(36), allowNull: false },
    location: { type: DataTypes.TEXT, allowNull: false },
    requestCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    deletedBy: { type: DataTypes.STRING(36), allowNull: false },
    deletedAt: { type: DataTypes.DATE(3), allowNull: false },
  }, { sequelize: sq, tableName: 'trash_entries', timestamps: false, indexes: [{ fields: ['workspaceId', 'deletedAt'] }] });

  SqlTrashItem.init({
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    entryId: { type: DataTypes.STRING(36), allowNull: false },
    kind: { type: DataTypes.STRING(16), allowNull: false },
    payload: { type: DataTypes.TEXT('long'), allowNull: false },
  }, { sequelize: sq, tableName: 'trash_items', timestamps: false, indexes: [{ fields: ['entryId'] }] });

  SqlRequestSnapshot.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    requestId: { type: DataTypes.STRING(36), allowNull: false },
    collectionId: { type: DataTypes.STRING(36), allowNull: false },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    name: { type: DataTypes.STRING(120), allowNull: false },
    description: { type: DataTypes.TEXT('long'), allowNull: true },
    request: { type: DataTypes.TEXT('long'), allowNull: false, ...secretJsonAttribute('request', 'snapshotRequest') },
    responseStatus: { type: DataTypes.INTEGER, allowNull: false },
    responseStatusText: { type: DataTypes.STRING(200), allowNull: true },
    responseHeaders: { type: DataTypes.TEXT('long'), allowNull: false },
    responseBody: { type: DataTypes.TEXT('long'), allowNull: true },
    responseTime: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    responseSize: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    bodyTruncated: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    binary: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    isSample: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    secretsIncluded: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdBy: { type: DataTypes.STRING(36), allowNull: false },
  }, { sequelize: sq, tableName: 'request_snapshots', timestamps: true,
    indexes: [{ fields: ['requestId'], name: 'request_snapshots_request_id' }, { fields: ['collectionId'], name: 'request_snapshots_collection_id' }, { fields: ['workspaceId'], name: 'request_snapshots_workspace_id' }] });

  SqlFpError.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    source: { type: DataTypes.STRING(10), allowNull: false },
    kind: { type: DataTypes.STRING(40), allowNull: false },
    message: { type: DataTypes.TEXT, allowNull: false },
    stack: { type: DataTypes.TEXT, allowNull: true },
    componentStack: { type: DataTypes.TEXT, allowNull: true },
    route: { type: DataTypes.STRING(500), allowNull: true },
    method: { type: DataTypes.STRING(10), allowNull: true },
    status: { type: DataTypes.INTEGER, allowNull: true },
    userId: { type: DataTypes.STRING(36), allowNull: true },
    userAgent: { type: DataTypes.STRING(500), allowNull: true },
    fingerprint: { type: DataTypes.STRING(64), allowNull: false },
    // Occurrences swallowed by the dedupe window after this row was stored.
    repeats: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  }, { sequelize: sq, tableName: 'fperrors', timestamps: true, createdAt: 'createdAt', updatedAt: false,
    indexes: [{ fields: ['createdAt'] }, { fields: ['fingerprint'] }] });

  SqlLocalImport.init({
    id: { type: DataTypes.STRING(36), primaryKey: true },
    userId: { type: DataTypes.STRING(36), allowNull: false },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    result: { type: DataTypes.TEXT, allowNull: false },
  }, { sequelize: sq, tableName: 'local_imports', timestamps: true, updatedAt: false });

  SqlWorkspaceInvite.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    email: { type: DataTypes.STRING(255), allowNull: false },
    role: { type: DataTypes.STRING(20), allowNull: false },
    invitedBy: { type: DataTypes.STRING(36), allowNull: false },
  }, { sequelize: sq, tableName: 'workspace_invites', timestamps: true, updatedAt: false,
    indexes: [{ fields: ['email'] }, { fields: ['workspaceId', 'email'], unique: true }] });

  SqlWorkspaceInviteLink.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    role: { type: DataTypes.STRING(20), allowNull: false },
    singleUse: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    useCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    revokedAt: { type: DataTypes.DATE, allowNull: true },
    createdBy: { type: DataTypes.STRING(36), allowNull: false },
    collectionId: { type: DataTypes.STRING(36), allowNull: true },
    access: { type: DataTypes.STRING(20), allowNull: true },
  }, { sequelize: sq, tableName: 'workspace_invite_links', timestamps: true, updatedAt: false,
    indexes: [{ fields: ['workspaceId'] }] });

  SqlInviteMail.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    inviteId: { type: DataTypes.STRING(36), allowNull: false },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    email: { type: DataTypes.STRING(255), allowNull: false },
    role: { type: DataTypes.STRING(20), allowNull: false },
    collectionId: { type: DataTypes.STRING(36), allowNull: true },
    tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    usedAt: { type: DataTypes.DATE, allowNull: true },
  }, { sequelize: sq, tableName: 'workspace_invite_mails', timestamps: true, updatedAt: false,
    indexes: [{ fields: ['inviteId'] }] });

  SqlWorkspaceScriptHost.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    workspaceId: { type: DataTypes.STRING(36), allowNull: false },
    host: { type: DataTypes.STRING(255), allowNull: false },
    addedBy: { type: DataTypes.STRING(36), allowNull: true },
    source: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'manual' },
  }, { sequelize: sq, tableName: 'workspace_script_hosts', timestamps: true, updatedAt: false,
    indexes: [{ fields: ['workspaceId', 'host'], unique: true, name: 'workspace_script_hosts_ws_host' }] });

  SqlAccessToken.init({
    id: { type: DataTypes.STRING(36), primaryKey: true, defaultValue: () => uuidv4() },
    userId: { type: DataTypes.STRING(36), allowNull: false },
    name: { type: DataTypes.STRING(100), allowNull: false },
    tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    revokedAt: { type: DataTypes.DATE, allowNull: true },
    revokedReason: { type: DataTypes.STRING(40), allowNull: true },
    lastUsedAt: { type: DataTypes.DATE, allowNull: true },
  }, { sequelize: sq, tableName: 'access_tokens', timestamps: true, updatedAt: false,
    indexes: [{ fields: ['userId'] }] });
}



