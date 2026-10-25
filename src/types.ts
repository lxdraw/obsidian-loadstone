export interface SyncFileEntry {
  path: string;
  contentHash: string;
  mtime: number;
  size: number;
  deleted?: boolean;
  deletedAt?: number;
}

export interface SyncManifest {
  version: number;
  vaultId: string;
  lastSyncTime: number;
  files: Record<string, SyncFileEntry>;
}

export type ConflictResolution = "keep-both" | "local-wins" | "remote-wins";
export type SyncTrigger = "manual" | "on-change" | "periodic";
export type LogLevel = "debug" | "info" | "warn" | "error";

export type SyncActionType =
  | "push"
  | "pull"
  | "delete-remote"
  | "delete-local"
  | "conflict";

export interface SyncAction {
  type: SyncActionType;
  path: string;
  localEntry?: SyncFileEntry;
  remoteEntry?: SyncFileEntry;
}

export interface SyncResult {
  pushed: string[];
  pulled: string[];
  deletedLocal: string[];
  deletedRemote: string[];
  conflicts: string[];
  /** Local versions saved aside by keep-both conflict resolution. */
  conflictCopies: string[];
  failed: { path: string; error: string }[];
  durationMs: number;
}

export interface CognitoTokens {
  idToken: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export const MANIFEST_VERSION = 1;
export const MANIFEST_KEY = ".sync-manifest.json";
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
