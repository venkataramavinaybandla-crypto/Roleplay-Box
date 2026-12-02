// Role: Local Blob storage adapter persisting base64 data URLs in the local store.
// Inputs: Blob/File objects and validated relative storage paths.
// Output: Data URLs from upload/getUrl and void on remove; ValidationError on bad input.
// Threats: Oversized uploads (>1 MB), path traversal (".."), invalid path characters.
// Stack: ../../errors.js, ../db/local/store.js

import { ValidationError } from "../../errors.js";
import { createStore } from "../db/local/store.js";

const MAX_BYTES = 1024 * 1024;
const PATH_RE = /^[a-zA-Z0-9/_.-]+$/;
const storageStore = createStore("storage", {});

function validatePath(path) {
  if (typeof path !== "string" || !PATH_RE.test(path) || path.includes("..") || path.startsWith("/")) {
    throw new ValidationError(`Invalid storage path: "${String(path)}"`);
  }
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export default {
  async upload(file, path) {
    validatePath(path);
    if (!file || typeof file.arrayBuffer !== "function") {
      throw new ValidationError("Upload requires a Blob or File");
    }
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength > MAX_BYTES) {
      throw new ValidationError("File exceeds 1 MB limit");
    }
    const mime = file.type || "application/octet-stream";
    const dataUrl = `data:${mime};base64,${toBase64(buffer)}`;
    const files = storageStore.read();
    files[path] = dataUrl;
    storageStore.write(files);
    return dataUrl;
  },

  getUrl(path) {
    validatePath(path);
    const files = storageStore.read();
    return files[path] || "";
  },

  async remove(path) {
    validatePath(path);
    const files = storageStore.read();
    delete files[path];
    storageStore.write(files);
  },
};
