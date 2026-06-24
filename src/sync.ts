import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import type { DataAdapter } from "obsidian";
import type {
  ConflictResolution,
  SyncAction,
  SyncFileEntry,
  SyncManifest,
  SyncResult,
} from "./types";
import { MANIFEST_VERSION } from "./types";
import { sha256Hex } from "./fileutils";
import {
  buildManifestFromEntries,
  loadRemoteManifest,
  pruneTombstones,
  saveRemoteManifest,
} from "./manifest";

function joinPrefix(prefix: string, key: string): string {
  if (!prefix) return key;
  const p = prefix.endsWith("/") ? prefix : prefix + "/";
  return `${p}${key}`;
}

function activeFile(entry: SyncFileEntry | undefined): SyncFileEntry | undefined {
  if (!entry || entry.deleted) return undefined;
  return entry;
}

function isTombstone(entry: SyncFileEntry | undefined): boolean {
  return !!entry && !!entry.deleted;
}

export function computeSyncActions(
  base: Record<string, SyncFileEntry>,
  local: Record<string, SyncFileEntry>,
  remote: Record<string, SyncFileEntry>,
): SyncAction[] {
  const paths = new Set<string>([
    ...Object.keys(base),
    ...Object.keys(local),
    ...Object.keys(remote),
  ]);

  const actions: SyncAction[] = [];

  for (const path of paths) {
    const b = base[path];
    const l = local[path];
    const r = remote[path];

    const localActive = activeFile(l);
    const remoteActive = activeFile(r);
    const baseActive = activeFile(b);

    const localExists = !!localActive;
    const remoteExists = !!remoteActive;
    const baseExists = !!baseActive;

    const remoteTomb = isTombstone(r);

    if (!localExists && !remoteExists) {
      continue;
    }

    if (!baseExists) {
      if (localExists && !remoteExists && !remoteTomb) {
        actions.push({ type: "push", path, localEntry: localActive });
        continue;
      }
      if (!localExists && remoteExists) {
        actions.push({ type: "pull", path, remoteEntry: remoteActive });
        continue;
      }
      if (localExists && remoteExists) {
        if (localActive!.contentHash === remoteActive!.contentHash) {
          continue;
        }
        actions.push({
          type: "conflict",
          path,
          localEntry: localActive,
          remoteEntry: remoteActive,
        });
        continue;
      }
      if (localExists && remoteTomb) {
        actions.push({
          type: "conflict",
          path,
          localEntry: localActive,
          remoteEntry: undefined,
        });
        continue;
      }
      continue;
    }

    const localChanged =
      localExists && localActive!.contentHash !== baseActive!.contentHash;
    const localDeleted = !localExists;
    const remoteChanged =
      remoteExists && remoteActive!.contentHash !== baseActive!.contentHash;
    const remoteDeleted = !remoteExists;

    if (!localChanged && !localDeleted && !remoteChanged && !remoteDeleted) {
      continue;
    }

    if (localChanged && !remoteChanged && !remoteDeleted) {
      actions.push({ type: "push", path, localEntry: localActive });
      continue;
    }
    if (remoteChanged && !localChanged && !localDeleted) {
      actions.push({ type: "pull", path, remoteEntry: remoteActive });
      continue;
    }
    if (localChanged && remoteChanged) {
      if (localActive!.contentHash === remoteActive!.contentHash) {
        continue;
      }
      actions.push({
        type: "conflict",
        path,
        localEntry: localActive,
        remoteEntry: remoteActive,
      });
      continue;
    }
    if (localDeleted && !remoteChanged && !remoteDeleted) {
      actions.push({ type: "delete-remote", path });
      continue;
    }
    if (remoteDeleted && !localChanged && !localDeleted) {
      actions.push({ type: "delete-local", path });
      continue;
    }
    if (localChanged && remoteDeleted) {
      actions.push({
        type: "conflict",
        path,
        localEntry: localActive,
        remoteEntry: undefined,
      });
      continue;
    }
    if (localDeleted && remoteChanged) {
      actions.push({
        type: "conflict",
        path,
        localEntry: undefined,
        remoteEntry: remoteActive,
      });
      continue;
    }
    if (localDeleted && remoteDeleted) {
      continue;
    }
  }

  return actions;
}

function conflictName(path: string, timestamp: number): string {
  const ts = new Date(timestamp).toISOString().replace(/[:.]/g, "-");
  const lastSlash = path.lastIndexOf("/");
  const dir = lastSlash >= 0 ? path.slice(0, lastSlash + 1) : "";
  const base = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) {
    return `${dir}${base}.conflict-${ts}`;
  }
  return `${dir}${base.slice(0, dot)}.conflict-${ts}${base.slice(dot)}`;
}

interface ExecuteContext {
  s3: S3Client;
  adapter: DataAdapter;
  bucket: string;
  prefix: string;
  conflictResolution: ConflictResolution;
  remoteFiles: Record<string, SyncFileEntry>;
  finalFiles: Record<string, SyncFileEntry>;
  result: SyncResult;
  now: number;
}

async function streamToArrayBuffer(body: unknown): Promise<ArrayBuffer> {
  if (!body) return new ArrayBuffer(0);
  const anyBody = body as {
    transformToByteArray?: () => Promise<Uint8Array>;
  };
  if (typeof anyBody.transformToByteArray === "function") {
    const bytes = await anyBody.transformToByteArray();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }
  if (body instanceof Uint8Array) {
    const copy = new Uint8Array(body.byteLength);
    copy.set(body);
    return copy.buffer;
  }
  if (body instanceof ArrayBuffer) return body;
  throw new Error("Unsupported S3 response body type");
}

async function pull(ctx: ExecuteContext, action: SyncAction): Promise<void> {
  const remote = action.remoteEntry;
  if (!remote) throw new Error(`Pull action missing remote entry for ${action.path}`);
  const obj = await ctx.s3.send(
    new GetObjectCommand({
      Bucket: ctx.bucket,
      Key: joinPrefix(ctx.prefix, action.path),
    }),
  );
  const bytes = await streamToArrayBuffer(obj.Body);
  await ctx.adapter.writeBinary(action.path, bytes);
  const stat = await ctx.adapter.stat(action.path);
  ctx.finalFiles[action.path] = {
    path: action.path,
    contentHash: remote.contentHash,
    mtime: stat?.mtime ?? Date.now(),
    size: stat?.size ?? bytes.byteLength,
  };
  ctx.result.pulled.push(action.path);
}

async function push(ctx: ExecuteContext, action: SyncAction): Promise<void> {
  const local = action.localEntry;
  if (!local) throw new Error(`Push action missing local entry for ${action.path}`);
  const data = await ctx.adapter.readBinary(action.path);
  await ctx.s3.send(
    new PutObjectCommand({
      Bucket: ctx.bucket,
      Key: joinPrefix(ctx.prefix, action.path),
      Body: new Uint8Array(data),
      ContentType: "application/octet-stream",
    }),
  );
  ctx.finalFiles[action.path] = {
    path: action.path,
    contentHash: local.contentHash,
    mtime: local.mtime,
    size: local.size,
  };
  ctx.result.pushed.push(action.path);
}

async function deleteLocal(ctx: ExecuteContext, action: SyncAction): Promise<void> {
  if (await ctx.adapter.exists(action.path)) {
    if (typeof ctx.adapter.trashSystem === "function") {
      const trashed = await ctx.adapter.trashSystem(action.path);
      if (!trashed) await ctx.adapter.remove(action.path);
    } else {
      await ctx.adapter.remove(action.path);
    }
  }
  ctx.finalFiles[action.path] = {
    path: action.path,
    contentHash: "",
    mtime: 0,
    size: 0,
    deleted: true,
    deletedAt: ctx.now,
  };
  ctx.result.deletedLocal.push(action.path);
}

async function deleteRemote(ctx: ExecuteContext, action: SyncAction): Promise<void> {
  await ctx.s3.send(
    new DeleteObjectCommand({
      Bucket: ctx.bucket,
      Key: joinPrefix(ctx.prefix, action.path),
    }),
  );
  ctx.finalFiles[action.path] = {
    path: action.path,
    contentHash: "",
    mtime: 0,
    size: 0,
    deleted: true,
    deletedAt: ctx.now,
  };
  ctx.result.deletedRemote.push(action.path);
}

async function resolveConflict(
  ctx: ExecuteContext,
  action: SyncAction,
): Promise<void> {
  const strategy = ctx.conflictResolution;

  if (strategy === "local-wins") {
    if (action.localEntry) {
      await push(ctx, { ...action, type: "push" });
    } else {
      await deleteRemote(ctx, { ...action, type: "delete-remote" });
    }
    ctx.result.conflicts.push(action.path);
    return;
  }

  if (strategy === "remote-wins") {
    if (action.remoteEntry) {
      await pull(ctx, { ...action, type: "pull" });
    } else {
      await deleteLocal(ctx, { ...action, type: "delete-local" });
    }
    ctx.result.conflicts.push(action.path);
    return;
  }

  // keep-both
  if (action.localEntry) {
    const data = await ctx.adapter.readBinary(action.path);
    const renamed = conflictName(action.path, ctx.now);
    await ctx.adapter.writeBinary(renamed, data);
    const renameStat = await ctx.adapter.stat(renamed);
    ctx.finalFiles[renamed] = {
      path: renamed,
      contentHash: action.localEntry.contentHash,
      mtime: renameStat?.mtime ?? ctx.now,
      size: renameStat?.size ?? data.byteLength,
    };
    await ctx.s3.send(
      new PutObjectCommand({
        Bucket: ctx.bucket,
        Key: joinPrefix(ctx.prefix, renamed),
        Body: new Uint8Array(data),
        ContentType: "application/octet-stream",
      }),
    );
  }

  if (action.remoteEntry) {
    await pull(ctx, { ...action, type: "pull" });
  } else if (action.localEntry) {
    if (await ctx.adapter.exists(action.path)) {
      await ctx.adapter.remove(action.path);
    }
    ctx.finalFiles[action.path] = {
      path: action.path,
      contentHash: "",
      mtime: 0,
      size: 0,
      deleted: true,
      deletedAt: ctx.now,
    };
  }

  ctx.result.conflicts.push(action.path);
}

export async function executeSyncActions(
  ctx: ExecuteContext,
  actions: SyncAction[],
): Promise<void> {
  const order: SyncAction["type"][] = [
    "pull",
    "push",
    "delete-local",
    "delete-remote",
    "conflict",
  ];
  const grouped: Record<string, SyncAction[]> = {};
  for (const t of order) grouped[t] = [];
  for (const a of actions) grouped[a.type].push(a);

  for (const t of order) {
    for (const action of grouped[t]) {
      try {
        switch (t) {
          case "pull":
            await pull(ctx, action);
            break;
          case "push":
            await push(ctx, action);
            break;
          case "delete-local":
            await deleteLocal(ctx, action);
            break;
          case "delete-remote":
            await deleteRemote(ctx, action);
            break;
          case "conflict":
            await resolveConflict(ctx, action);
            break;
        }
      } catch (e) {
        ctx.result.failed.push({
          path: action.path,
          error: (e as Error).message ?? String(e),
        });
      }
    }
  }
}

export interface RunSyncCycleArgs {
  s3: S3Client;
  adapter: DataAdapter;
  bucket: string;
  prefix: string;
  vaultId: string;
  baseManifest: SyncManifest | null;
  localFiles: Record<string, SyncFileEntry>;
  conflictResolution: ConflictResolution;
}

export async function runSyncCycle(
  args: RunSyncCycleArgs,
): Promise<{ result: SyncResult; mergedManifest: SyncManifest }> {
  const start = Date.now();
  const result: SyncResult = {
    pushed: [],
    pulled: [],
    deletedLocal: [],
    deletedRemote: [],
    conflicts: [],
    failed: [],
    durationMs: 0,
  };

  const remoteManifest = await loadRemoteManifest(args.s3, args.bucket, args.prefix);
  const remoteFiles = remoteManifest?.files ?? {};
  const baseFiles = args.baseManifest?.files ?? {};

  const actions = computeSyncActions(baseFiles, args.localFiles, remoteFiles);

  const finalFiles: Record<string, SyncFileEntry> = {};
  for (const [path, entry] of Object.entries(args.localFiles)) {
    finalFiles[path] = { ...entry };
  }
  for (const [path, entry] of Object.entries(remoteFiles)) {
    if (entry.deleted && !finalFiles[path]) {
      finalFiles[path] = { ...entry };
    }
  }

  const ctx: ExecuteContext = {
    s3: args.s3,
    adapter: args.adapter,
    bucket: args.bucket,
    prefix: args.prefix,
    conflictResolution: args.conflictResolution,
    remoteFiles,
    finalFiles,
    result,
    now: Date.now(),
  };

  await executeSyncActions(ctx, actions);

  for (const path of Object.keys(finalFiles)) {
    const entry = finalFiles[path];
    if (entry.deleted) continue;
    if (!args.localFiles[path] && !ctx.result.pulled.includes(path)) {
      delete finalFiles[path];
    }
  }

  const merged: SyncManifest = {
    version: MANIFEST_VERSION,
    vaultId: args.vaultId,
    lastSyncTime: Date.now(),
    files: finalFiles,
  };
  pruneTombstones(merged);

  if (result.failed.length === 0) {
    await saveRemoteManifest(args.s3, args.bucket, args.prefix, merged);
  }

  result.durationMs = Date.now() - start;
  return { result, mergedManifest: merged };
}

export { buildManifestFromEntries };
export { sha256Hex };
