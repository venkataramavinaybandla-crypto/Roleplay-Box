// Role: Supabase Storage adapter for uploading, resolving public URLs, and removing avatars.
// Inputs: Blob/File objects, validated bucket/key paths, and runtime config.
// Output: Public storage URLs from upload/getUrl and void on remove; ValidationError on bad input.
// Threats: Path traversal, oversized/disallowed MIME uploads, uploading into another user's folder.
// Stack: ../../config.js, ../../errors.js, ../db/supabase/client.js

import { config } from "../../config.js";
import { ValidationError } from "../../errors.js";
import { getClient, requireUser, toAppError } from "../db/supabase/client.js";

const PATH_RE = /^[a-zA-Z0-9/_.-]+$/;
const BUCKET_RE = /^[a-z0-9-]+$/;
const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_BYTES = 1024 * 1024;

function parsePath(path) {
  if (
    typeof path !== "string" ||
    !PATH_RE.test(path) ||
    path.includes("..") ||
    path.startsWith("/") ||
    path.endsWith("/")
  ) {
    throw new ValidationError(`Invalid storage path: "${String(path)}"`);
  }
  const slashIdx = path.indexOf("/");
  if (slashIdx === -1) {
    throw new ValidationError(`Storage path must include bucket and key: "${path}"`);
  }
  const bucket = path.slice(0, slashIdx);
  const key = path.slice(slashIdx + 1);
  if (!BUCKET_RE.test(bucket) || !key) {
    throw new ValidationError(`Invalid storage bucket or key: "${path}"`);
  }
  return { bucket, key };
}

function mapStorageError(err, ctx) {
  const status = Number(err?.statusCode ?? err?.status ?? 0);
  const msg = String(err?.message || "");
  if (status === 413) {
    return new ValidationError("Image must be 1 MB or smaller", { cause: err });
  }
  if (status === 400 && /mime|content.?type/i.test(msg)) {
    return new ValidationError(msg || "Unsupported file type", { cause: err });
  }
  return toAppError(err, ctx);
}

export default {
  getUrl(path, { config: cfg = config } = {}) {
    const base = typeof cfg?.SUPABASE_URL === "string" ? cfg.SUPABASE_URL.replace(/\/+$/, "") : "";
    if (!base.startsWith("https://") || !path) return "";
    let parsed;
    try {
      parsed = parsePath(path);
    } catch {
      return "";
    }
    const encodedKey = parsed.key.split("/").map(encodeURIComponent).join("/");
    return `${base}/storage/v1/object/public/${parsed.bucket}/${encodedKey}`;
  },

  async upload(file, path) {
    const { bucket, key } = parsePath(path);
    if (!file || typeof file.size !== "number" || typeof file.type !== "string") {
      throw new ValidationError("Upload requires a Blob or File");
    }
    if (!ALLOWED_TYPES.has(file.type)) {
      throw new ValidationError("Only PNG, JPEG, and WebP images are allowed");
    }
    if (file.size > MAX_BYTES) {
      throw new ValidationError("Image must be 1 MB or smaller");
    }

    const user = await requireUser({ config });
    const firstFolder = key.split("/")[0];
    if (firstFolder !== user.id) {
      throw new ValidationError("That path isn't yours");
    }

    const client = await getClient({ config });
    const { error } = await client.storage.from(bucket).upload(key, file, {
      upsert: true,
      contentType: file.type,
      cacheControl: "300",
    });
    if (error) throw mapStorageError(error, "Failed to upload file");
    return this.getUrl(path);
  },

  async remove(path) {
    const { bucket, key } = parsePath(path);
    const client = await getClient({ config });
    const { error } = await client.storage.from(bucket).remove([key]);
    if (!error) return;
    const status = Number(error?.statusCode ?? error?.status ?? 0);
    if (status === 404 || /not found/i.test(String(error?.message || ""))) {
      return;
    }
    throw mapStorageError(error, "Failed to remove file");
  },
};
