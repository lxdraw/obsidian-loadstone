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

export async function loadRemoteManifest(
  s3: S3Client,
  bucket: string,
  prefix: string,
): Promise<SyncManifest | null> {
  try {
    const result = await s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: joinPrefix(prefix, MANIFEST_KEY),
      }),
    );
    const text = await streamToString(result.Body);
    if (!text) return null;
    const parsed = JSON.parse(text) as SyncManifest;
    if (typeof parsed !== "object" || parsed === null) return null;
    if (typeof parsed.version !== "number") return null;
    if (!parsed.files || typeof parsed.files !== "object") parsed.files = {};
    return parsed;
  } catch (e) {
    if (e instanceof NoSuchKey) return null;
    if (
      e instanceof S3ServiceException &&
      (e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404)
    ) {
      return null;
    }
    const code = (e as { $metadata?: { httpStatusCode?: number } }).$metadata
      ?.httpStatusCode;
    if (code === 404) return null;
    throw e;
  }
}

export async function saveRemoteManifest(
  s3: S3Client,
  bucket: string,
  prefix: string,
  manifest: SyncManifest,
): Promise<void> {
  const body = JSON.stringify(manifest);
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: joinPrefix(prefix, MANIFEST_KEY),
      Body: body,
      ContentType: "application/json",
    }),
  );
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
