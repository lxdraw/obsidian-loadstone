import {
  GetObjectCommand,
  PutObjectCommand,
  NoSuchKey,
  S3ServiceException,
  type S3Client,
} from "@aws-sdk/client-s3";
import {
  MANIFEST_KEY,
  MANIFEST_VERSION,
  TOMBSTONE_TTL_MS,
  type SyncFileEntry,
  type SyncManifest,
  type SyncResult,
} from "./types";

export function createEmptyManifest(vaultId: string): SyncManifest {
  return {
    version: MANIFEST_VERSION,
    vaultId,
    lastSyncTime: 0,
    files: {},
  };
}

function joinPrefix(prefix: string, key: string): string {
  if (!prefix) return key;
  const p = prefix.endsWith("/") ? prefix : prefix + "/";
  return `${p}${key}`;
}

async function streamToString(body: unknown): Promise<string> {
  if (!body) return "";
  if (typeof body === "string") return body;
  const anyBody = body as {
    transformToString?: () => Promise<string>;
    transformToByteArray?: () => Promise<Uint8Array>;
  };
  if (typeof anyBody.transformToString === "function") {
    return anyBody.transformToString();
  }
  if (typeof anyBody.transformToByteArray === "function") {
    const bytes = await anyBody.transformToByteArray();
    return new TextDecoder().decode(bytes);
  }
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
  throw new Error("Unsupported S3 response body type");
}

export interface RemoteManifest {
  manifest: SyncManifest | null;
  // ETag of the manifest object, or null when it doesn't exist yet. Used to
  // make the write-back conditional so concurrent syncs can't clobber each other.
  etag: string | null;
}

/** Another device wrote the remote manifest while this sync was running. */
export class ManifestConflictError extends Error {
  /** What the rejected attempt had already done, so it can still be logged. */
  result?: SyncResult;

  constructor() {
    super("Remote manifest changed during sync");
    this.name = "ManifestConflictError";
  }
}

function httpStatus(e: unknown): number | undefined {
  return (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
}

export async function loadRemoteManifest(
  s3: S3Client,
  bucket: string,
  prefix: string,
): Promise<RemoteManifest> {
  let result;
  try {
    result = await s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: joinPrefix(prefix, MANIFEST_KEY),
      }),
    );
  } catch (e) {
    if (e instanceof NoSuchKey) return { manifest: null, etag: null };
    if (
      e instanceof S3ServiceException &&
      (e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404)
    ) {
      return { manifest: null, etag: null };
    }
    if (httpStatus(e) === 404) return { manifest: null, etag: null };
    throw e;
  }
  const etag = result.ETag ?? null;
  // A manifest that exists but can't be parsed must not be treated as "empty":
  // that would make every file look new or deleted. Fail the sync instead.
  const text = await streamToString(result.Body);
  const parsed = JSON.parse(text) as SyncManifest;
  if (typeof parsed !== "object" || parsed === null || typeof parsed.version !== "number") {
    throw new Error("Remote manifest is malformed");
  }
  if (!parsed.files || typeof parsed.files !== "object") parsed.files = {};
  return { manifest: parsed, etag };
}

export async function saveRemoteManifest(
  s3: S3Client,
  bucket: string,
  prefix: string,
  manifest: SyncManifest,
  etag: string | null,
): Promise<void> {
  const body = JSON.stringify(manifest);
  try {
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: joinPrefix(prefix, MANIFEST_KEY),
        Body: body,
        ContentType: "application/json",
        ...(etag ? { IfMatch: etag } : { IfNoneMatch: "*" }),
      }),
    );
  } catch (e) {
    const status = httpStatus(e);
    if (status === 412 || status === 409) throw new ManifestConflictError();
    throw e;
  }
}

export function pruneTombstones(
  manifest: SyncManifest,
  now: number = Date.now(),
): void {
  for (const [path, entry] of Object.entries(manifest.files)) {
    if (entry.deleted && entry.deletedAt && now - entry.deletedAt > TOMBSTONE_TTL_MS) {
      delete manifest.files[path];
    }
  }
}

export function buildManifestFromEntries(
  vaultId: string,
  entries: Record<string, SyncFileEntry>,
): SyncManifest {
  return {
    version: MANIFEST_VERSION,
    vaultId,
    lastSyncTime: Date.now(),
    files: { ...entries },
  };
}
