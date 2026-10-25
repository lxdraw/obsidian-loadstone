import type { DataAdapter } from "obsidian";
import type { SyncFileEntry } from "./types";
import { MANIFEST_KEY } from "./types";

export function normalizePath(path: string): string {
  let p = path.replace(/\\/g, "/");
  while (p.startsWith("/")) p = p.slice(1);
  return p.normalize("NFC");
}

function globToRegex(pattern: string): RegExp {
  let re = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        re += ".*";
        i += 2;
        if (pattern[i] === "/") i += 1;
      } else {
        re += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      re += "[^/]";
      i += 1;
    } else if (".+^${}()|[]\\".includes(ch)) {
      re += "\\" + ch;
      i += 1;
    } else {
      re += ch;
      i += 1;
    }
  }
  re += "$";
  return new RegExp(re);
}

export function matchesAnyPattern(path: string, patterns: string[]): boolean {
  if (path === MANIFEST_KEY) return true;
  for (const pat of patterns) {
    try {
      if (globToRegex(pat).test(path)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function listRecursive(
  adapter: DataAdapter,
  dir: string,
  out: string[],
): Promise<void> {
  const listing = await adapter.list(dir);
  for (const f of listing.files) out.push(f);
  for (const d of listing.folders) {
    const name = d.split("/").pop() ?? d;
    if (name === "node_modules" || name === ".git") continue;
    await listRecursive(adapter, d, out);
  }
}

export interface LocalListing {
  files: Record<string, SyncFileEntry>;
  // Paths that exist locally but couldn't be hashed (too large, unreadable).
  // They must not be mistaken for deletions.
  skipped: Set<string>;
}

export async function listLocalFiles(
  adapter: DataAdapter,
  isExcluded: (path: string) => boolean,
  maxFileSizeMB: number,
  prevManifestFiles: Record<string, SyncFileEntry> | undefined,
  onWarn?: (msg: string) => void,
): Promise<LocalListing> {
  const files: Record<string, SyncFileEntry> = {};
  const skipped = new Set<string>();
  const all: string[] = [];
  await listRecursive(adapter, "", all);

  const maxBytes = maxFileSizeMB * 1024 * 1024;

  for (const rawPath of all) {
    const path = normalizePath(rawPath);
    if (isExcluded(path)) continue;

    let stat;
    try {
      stat = await adapter.stat(rawPath);
    } catch (e) {
      onWarn?.(`stat failed for ${path}: ${(e as Error).message}`);
      skipped.add(path);
      continue;
    }
    if (!stat || stat.type !== "file") continue;

    if (stat.size > maxBytes) {
      onWarn?.(`Skipping ${path}: size ${stat.size} exceeds limit`);
      skipped.add(path);
      continue;
    }

    const prev = prevManifestFiles?.[path];
    const mtime = stat.mtime;

    let contentHash: string;
    if (prev && !prev.deleted && prev.mtime === mtime && prev.size === stat.size) {
      contentHash = prev.contentHash;
    } else {
      try {
        const data = await adapter.readBinary(rawPath);
        contentHash = await sha256Hex(data);
      } catch (e) {
        onWarn?.(`read failed for ${path}: ${(e as Error).message}`);
        skipped.add(path);
        continue;
      }
    }

    files[path] = {
      path,
      contentHash,
      mtime,
      size: stat.size,
    };
  }

  return { files, skipped };
}

export async function ensureParentFolder(
  adapter: DataAdapter,
  path: string,
): Promise<void> {
  const lastSlash = path.lastIndexOf("/");
  if (lastSlash <= 0) return;
  const dir = path.slice(0, lastSlash);
  if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
}
