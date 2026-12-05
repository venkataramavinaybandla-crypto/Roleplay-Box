// Role: Character creation and editing page with live preview, avatar crop, and editor.extra slot.
// Inputs: Router context ({ params: { id }, navigate, setTitle, signal }), DB and storage adapters.
// Output: Editor section DOM node plus pure helpers (formToCard, diffCard, validateAvatarFile, avatarPathFor).
// Threats: Double submit, dirty state loss, oversized/SVG avatars, unauthorized edits, XSS in preview.
// Stack: ../dom.js, ../slots.js, ../adapters/index.js, ../core/cardSchema.js, ../components/characterCard.js, ../components/modal.js

import { clear, el, mount, on } from "../dom.js";
import { fill } from "../slots.js";
import { getAdapter } from "../adapters/index.js";
import {
  CARD_FIELDS,
  CARD_LIMITS,
  emptyCard,
  normalizeTags,
  previewText,
  validateCard,
} from "../core/cardSchema.js";
import { createCharacterCard, styles as cardStyles } from "../components/characterCard.js";
import { confirmModal } from "../components/modal.js";

export const styles = [...cardStyles, "css/pages/editor.css"];

const ALLOWED_AVATAR_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_AVATAR_INPUT_BYTES = 5 * 1024 * 1024;
const MAX_AVATAR_STORED_BYTES = 1024 * 1024;

export function readFieldRef(refs, name) {
  const ctrl = refs ? refs[name] : undefined;
  if (!ctrl) {
    console.warn(`editor: missing field ref "${name}"`);
    return "";
  }
  if (Array.isArray(ctrl)) {
    const checked = ctrl.find((radio) => radio && radio.checked);
    return checked ? checked.value : "";
  }
  return typeof ctrl.value === "string" ? ctrl.value : "";
}

export function formToCard(values = {}) {
  const trim = (v) => (v === undefined || v === null ? "" : String(v).trim());
  const vis = trim(values.visibility);
  return {
    name: trim(values.name),
    tagline: trim(values.tagline),
    avatar_path: trim(values.avatar_path),
    persona: trim(values.persona),
    scenario: trim(values.scenario),
    greeting: trim(values.greeting),
    example_dialogue: trim(values.example_dialogue),
    tags: normalizeTags(values.tags),
    visibility: vis || "private",
    voice_id: trim(values.voice_id),
  };
}

export function diffCard(original = {}, next = {}) {
  const diff = {};
  for (const field of CARD_FIELDS) {
    if (field === "tags") {
      const a = Array.isArray(original.tags) ? original.tags : [];
      const b = Array.isArray(next.tags) ? next.tags : [];
      if (a.length !== b.length || a.some((v, i) => v !== b[i])) {
        diff.tags = [...b];
      }
    } else {
      const prevVal = original[field] ?? "";
      const nextVal = next[field] ?? "";
      if (prevVal !== nextVal) {
        diff[field] = nextVal;
      }
    }
  }
  return diff;
}

export function validateAvatarFile(file) {
  if (!file || typeof file !== "object" || typeof file.size !== "number" || typeof file.type !== "string") {
    return { ok: false, error: "Please choose a valid image file." };
  }
  if (!ALLOWED_AVATAR_TYPES.has(file.type)) {
    return { ok: false, error: "Avatar must be PNG, JPEG, or WebP." };
  }
  if (file.size > MAX_AVATAR_INPUT_BYTES) {
    return { ok: false, error: "Image must be 5 MB or smaller." };
  }
  return { ok: true, error: "" };
}

export function avatarPathFor(userId, cardId, ext = "webp") {
  const safeUser = typeof userId === "string" && /^[a-zA-Z0-9_-]+$/.test(userId) ? userId : "u";
  const safeCard = typeof cardId === "string" && /^[a-zA-Z0-9_-]+$/.test(cardId) ? cardId : "c";
  const safeExt = String(ext || "webp").toLowerCase().replace(/[^a-z0-9]/g, "") || "webp";
  return `avatars/${safeUser}/${safeCard}.${safeExt}`;
}

async function processAvatarFile(file) {
  const extFromType = (type) => (type === "image/png" ? "png" : type === "image/jpeg" ? "jpg" : "webp");
  if (typeof document === "undefined" || typeof createImageBitmap !== "function") {
    return { blob: file, ext: extFromType(file.type) };
  }
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) {
      bitmap.close?.();
      return { blob: file, ext: extFromType(file.type) };
    }
    const size = Math.min(bitmap.width, bitmap.height);
    const sx = (bitmap.width - size) / 2;
    const sy = (bitmap.height - size) / 2;
    ctx2d.drawImage(bitmap, sx, sy, size, size, 0, 0, 256, 256);
    bitmap.close?.();

    const toBlob = (mime) => new Promise((res) => canvas.toBlob(res, mime, 0.88));
    let blob = await toBlob("image/webp");
    let ext = "webp";
    if (!blob || blob.type !== "image/webp") {
      blob = await toBlob("image/jpeg");
      ext = "jpg";
    }
    return blob ? { blob, ext } : { blob: file, ext: extFromType(file.type) };
  } catch {
    return { blob: file, ext: extFromType(file.type) };
  }
}

export default async function render(ctx) {
  const db = await getAdapter("db");
  const storage = await getAdapter("storage");
  const user = await db.auth.getUser();

  let mode = ctx.params?.id ? "edit" : "create";
  let card = emptyCard();

  if (mode === "edit") {
    try {
      card = await db.characters.get(ctx.params.id);
    } catch (err) {
      if (err?.code === "not_found") {
        ctx.setTitle("Character not found");
        return el(
          "section",
          { class: "empty-state" },
          el("h1", null, "Character not found"),
          el("p", { class: "status-line" }, "This character could not be found."),
          el("a", { class: "btn btn--primary", href: "#/library" }, "Back to My characters"),
        );
      }
      throw err;
    }
    if (card.owner_id !== user.id) {
      ctx.setTitle("Access denied");
      return el(
        "section",
        { class: "empty-state" },
        el("h1", null, "You can only edit your own characters"),
        el("p", { class: "status-line" }, "Public characters created by others are read-only."),
        el("a", { class: "btn btn--primary", href: "#/explore" }, "Explore characters"),
      );
    }
    ctx.setTitle(`Edit ${card.name}`);
  } else {
    ctx.setTitle("New character");
  }

  let dirty = false;
  let saving = false;
  let pendingAvatar = null;
  let avatarRemoved = false;
  let previewObjectUrl = "";
  let voiceIdValue = card.voice_id || "";
  let previewTimer = null;

  const beforeUnloadHandler = (e) => {
    if (!dirty) return;
    e.preventDefault();
    e.returnValue = "";
  };

  function setDirty(flag) {
    dirty = flag;
    if (typeof window !== "undefined") {
      if (dirty) {
        window.addEventListener("beforeunload", beforeUnloadHandler);
      } else {
        window.removeEventListener("beforeunload", beforeUnloadHandler);
      }
    }
  }

  function cleanup() {
    clearTimeout(previewTimer);
    if (previewObjectUrl && typeof URL !== "undefined") {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = "";
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("beforeunload", beforeUnloadHandler);
    }
  }

  ctx.signal?.addEventListener("abort", cleanup, { once: true });

  const errorSummary = el("div", { class: "error-state", role: "alert", tabindex: "-1" });
  errorSummary.hidden = true;

  const fieldControls = {};
  const fieldErrors = {};

  function createField({ name, label, hint, multiline = false, maxLength, initial = "", required = false, softEmptyHint = "" }) {
    const id = `ed-${name}`;
    const errId = `ed-err-${name}`;
    const hintId = `ed-hint-${name}`;
    const counter = el("span", { class: "editor-counter" }, `${initial.length} / ${maxLength}`);
    const input = multiline
      ? el("textarea", { id, class: "textarea", maxlength: String(maxLength), "aria-describedby": hintId })
      : el("input", { id, class: "input", type: "text", maxlength: String(maxLength), "aria-describedby": hintId });
    input.value = initial;
    if (required) input.setAttribute("required", "");

    const softHintEl = softEmptyHint
      ? el("p", { class: "status-line" }, softEmptyHint)
      : null;
    if (softHintEl) softHintEl.hidden = initial.trim().length > 0;

    const errEl = el("p", { id: errId, class: "field-error" });
    errEl.hidden = true;

    on(input, "input", () => {
      counter.textContent = `${input.value.length} / ${maxLength}`;
      if (softHintEl) softHintEl.hidden = input.value.trim().length > 0;
      setDirty(true);
      schedulePreview();
    });

    fieldControls[name] = input;
    fieldErrors[name] = errEl;

    return el(
      "div",
      { class: "field" },
      el("div", { class: "editor-label-row" }, el("label", { class: "label", for: id }, label), counter),
      input,
      hint ? el("p", { id: hintId, class: "status-line" }, hint) : null,
      softHintEl,
      errEl,
    );
  }

  const avatarInput = el("input", {
    id: "ed-avatar",
    class: "input",
    type: "file",
    accept: "image/png,image/jpeg,image/webp",
  });
  const avatarPreviewWrap = el("div", { class: "editor-avatar-preview" });
  const removeAvatarBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Remove");
  const avatarErrEl = el("p", { id: "ed-err-avatar_path", class: "field-error" });
  avatarErrEl.hidden = true;
  fieldControls.avatar_path = avatarInput;
  fieldErrors.avatar_path = avatarErrEl;

  function activeAvatarUrl() {
    if (previewObjectUrl) return previewObjectUrl;
    if (!avatarRemoved && card.avatar_path) return storage.getUrl(card.avatar_path);
    return "";
  }

  function renderAvatarThumb() {
    clear(avatarPreviewWrap);
    const url = activeAvatarUrl();
    if (url) {
      mount(avatarPreviewWrap, el("img", { class: "avatar editor-avatar-img", src: url, alt: "Avatar preview" }));
      removeAvatarBtn.hidden = false;
    } else {
      mount(avatarPreviewWrap, el("span", { class: "status-line" }, "No avatar selected"));
      removeAvatarBtn.hidden = true;
    }
  }

  on(avatarInput, "change", async () => {
    avatarErrEl.hidden = true;
    const file = avatarInput.files?.[0];
    if (!file) return;
    const check = validateAvatarFile(file);
    if (!check.ok) {
      avatarErrEl.textContent = check.error;
      avatarErrEl.hidden = false;
      avatarInput.value = "";
      return;
    }
    const processed = await processAvatarFile(file);
    if (processed.blob.size > MAX_AVATAR_STORED_BYTES) {
      avatarErrEl.textContent = "Processed image exceeds 1 MB limit.";
      avatarErrEl.hidden = false;
      avatarInput.value = "";
      return;
    }
    if (previewObjectUrl && typeof URL !== "undefined") {
      URL.revokeObjectURL(previewObjectUrl);
    }
    previewObjectUrl = typeof URL !== "undefined" ? URL.createObjectURL(processed.blob) : "";
    pendingAvatar = processed;
    avatarRemoved = false;
    setDirty(true);
    renderAvatarThumb();
    schedulePreview();
  });

  on(removeAvatarBtn, "click", () => {
    if (previewObjectUrl && typeof URL !== "undefined") {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = "";
    }
    pendingAvatar = null;
    avatarRemoved = true;
    avatarInput.value = "";
    setDirty(true);
    renderAvatarThumb();
    schedulePreview();
  });

  renderAvatarThumb();

  const tagsInput = el("input", {
    id: "ed-tags",
    class: "input",
    type: "text",
    value: Array.isArray(card.tags) ? card.tags.join(", ") : "",
    placeholder: "fantasy, cozy, mystery",
  });
  const tagsErr = el("p", { id: "ed-err-tags", class: "field-error" });
  tagsErr.hidden = true;
  fieldControls.tags = tagsInput;
  fieldErrors.tags = tagsErr;
  on(tagsInput, "input", () => {
    setDirty(true);
    schedulePreview();
  });

  const radioPrivate = el("input", { type: "radio", name: "visibility", value: "private", id: "ed-vis-private" });
  const radioPublic = el("input", { type: "radio", name: "visibility", value: "public", id: "ed-vis-public" });
  radioPrivate.checked = (card.visibility || "private") !== "public";
  radioPublic.checked = card.visibility === "public";
  fieldControls.visibility = [radioPrivate, radioPublic];
  on(radioPrivate, "change", () => {
    setDirty(true);
    schedulePreview();
  });
  on(radioPublic, "change", () => {
    setDirty(true);
    schedulePreview();
  });

  function readRawValues() {
    return {
      name: readFieldRef(fieldControls, "name"),
      tagline: readFieldRef(fieldControls, "tagline"),
      avatar_path: avatarRemoved ? "" : card.avatar_path || "",
      persona: readFieldRef(fieldControls, "persona"),
      scenario: readFieldRef(fieldControls, "scenario"),
      greeting: readFieldRef(fieldControls, "greeting"),
      example_dialogue: readFieldRef(fieldControls, "example_dialogue"),
      tags: readFieldRef(fieldControls, "tags"),
      visibility: readFieldRef(fieldControls, "visibility") || "private",
      voice_id: voiceIdValue,
    };
  }

  const extraSlot = el("div", { class: "slot-box" });

  const previewMount = el("div", { class: "stack" });

  function renderPreview() {
    clear(previewMount);
    const current = formToCard(readRawValues());
    const previewCard = {
      ...current,
      id: card.id || "preview",
      name: current.name || "Unnamed",
    };
    const cardNode = createCharacterCard(previewCard, {
      avatarUrl: activeAvatarUrl(),
      showVisibility: true,
    });
    const greetingBlock = current.greeting
      ? el(
          "div",
          { class: "card stack" },
          el("span", { class: "label" }, "Greeting preview"),
          el("p", { class: "status-line" }, previewText(current.greeting, previewCard.name)),
        )
      : null;
    mount(previewMount, cardNode, greetingBlock);
  }

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, 150);
  }

  const saveBtn = el("button", { type: "submit", class: "btn btn--primary" }, "Save character");
  const cancelBtn = el("button", { type: "button", class: "btn btn--ghost" }, "Cancel");

  on(cancelBtn, "click", async () => {
    if (dirty) {
      const ok = await confirmModal({
        title: "Discard changes?",
        message: "You have unsaved changes on this character.",
        confirmLabel: "Discard",
      });
      if (!ok) return;
    }
    cleanup();
    ctx.navigate(mode === "edit" ? `#/character/${encodeURIComponent(card.id)}` : "#/library");
  });

  const actionRow = el("div", { class: "row" }, saveBtn, cancelBtn);

  if (mode === "edit") {
    const deleteBtn = el("button", { type: "button", class: "btn btn--ghost editor-delete" }, "Delete");
    on(deleteBtn, "click", async () => {
      const ok = await confirmModal({
        title: "Delete character?",
        message: `Delete ${card.name}? Existing chats keep their history.`,
        confirmLabel: "Delete",
      });
      if (!ok) return;
      await db.characters.remove(card.id);
      cleanup();
      ctx.navigate("#/library");
    });
    actionRow.appendChild(deleteBtn);
  }

  function clearValidationErrors() {
    errorSummary.hidden = true;
    clear(errorSummary);
    for (const [key, errEl] of Object.entries(fieldErrors)) {
      errEl.hidden = true;
      errEl.textContent = "";
      fieldControls[key]?.removeAttribute("aria-invalid");
    }
  }

  const form = el(
    "form",
    { class: "stack", novalidate: "" },
    errorSummary,
    createField({
      name: "name",
      label: "Name",
      maxLength: CARD_LIMITS.name.max,
      initial: card.name || "",
      required: true,
    }),
    createField({
      name: "tagline",
      label: "Tagline",
      maxLength: CARD_LIMITS.tagline.max,
      initial: card.tagline || "",
    }),
    el(
      "div",
      { class: "field" },
      el("label", { class: "label", for: "ed-avatar" }, "Avatar"),
      el("div", { class: "row" }, avatarPreviewWrap, removeAvatarBtn),
      avatarInput,
      el("p", { class: "status-line" }, "PNG, JPEG, or WebP up to 5 MB. Cropped to 256x256 on save."),
      avatarErrEl,
    ),
    createField({
      name: "persona",
      label: "Persona",
      hint: "Describe who they are, how they speak, what they want. {{char}} and {{user}} are replaced when the chat runs.",
      softEmptyHint: "Tip: adding a persona helps the character stay consistent.",
      multiline: true,
      maxLength: CARD_LIMITS.persona.max,
      initial: card.persona || "",
    }),
    createField({
      name: "scenario",
      label: "Scenario",
      multiline: true,
      maxLength: CARD_LIMITS.scenario.max,
      initial: card.scenario || "",
    }),
    createField({
      name: "greeting",
      label: "Greeting",
      hint: "{{char}} and {{user}} are replaced when the chat runs.",
      softEmptyHint: "Tip: a greeting sets the opening tone of a new chat.",
      multiline: true,
      maxLength: CARD_LIMITS.greeting.max,
      initial: card.greeting || "",
    }),
    createField({
      name: "example_dialogue",
      label: "Example dialogue",
      multiline: true,
      maxLength: CARD_LIMITS.example_dialogue.max,
      initial: card.example_dialogue || "",
    }),
    el(
      "div",
      { class: "field" },
      el("label", { class: "label", for: "ed-tags" }, "Tags"),
      tagsInput,
      el("p", { class: "status-line" }, "Comma-separated, up to 8 tags."),
      tagsErr,
    ),
    el(
      "fieldset",
      { class: "editor-fieldset" },
      el("legend", { class: "label" }, "Visibility"),
      el(
        "div",
        { class: "row" },
        el("label", { class: "editor-radio", for: "ed-vis-private" }, radioPrivate, "Private"),
        el("label", { class: "editor-radio", for: "ed-vis-public" }, radioPublic, "Public"),
      ),
    ),
    extraSlot,
    actionRow,
  );

  fill("editor.extra", extraSlot, {
    mode,
    card,
    getValue: (field) => formToCard(readRawValues())[field],
    setValue: (field, value) => {
      if (field !== "voice_id") {
        console.warn(`editor.extra setValue is allowed only for "voice_id", got "${String(field)}"`);
        return;
      }
      voiceIdValue = String(value ?? "");
      setDirty(true);
    },
    markDirty: () => setDirty(true),
  });
  renderPreview();

  on(form, "submit", async (e) => {
    e.preventDefault();
    if (saving) return;
    clearValidationErrors();

    const next = formToCard(readRawValues());
    const diff = mode === "edit" ? diffCard(card, next) : next;

    if (mode === "edit" && Object.keys(diff).length === 0 && !pendingAvatar && !avatarRemoved) {
      cleanup();
      ctx.navigate(`#/character/${encodeURIComponent(card.id)}`);
      return;
    }

    const validation = validateCard(diff, { partial: mode === "edit" });
    if (!validation.ok) {
      const entries = Object.entries(validation.errors);
      mount(
        errorSummary,
        el("h2", { class: "error-state__title" }, "Please fix the highlighted fields"),
        el("ul", { class: "editor-err-list" }, ...entries.map(([k, msg]) => el("li", null, `${k}: ${msg}`))),
      );
      errorSummary.hidden = false;
      let firstCtrl = null;
      for (const [key, msg] of entries) {
        if (fieldErrors[key]) {
          fieldErrors[key].textContent = msg;
          fieldErrors[key].hidden = false;
        }
        if (fieldControls[key]) {
          fieldControls[key].setAttribute("aria-invalid", "true");
          if (!firstCtrl) firstCtrl = fieldControls[key];
        }
      }
      (firstCtrl || errorSummary).focus();
      return;
    }

    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";

    let saved = card;
    try {
      if (mode === "create") {
        saved = await db.characters.create(validation.value);
      } else if (Object.keys(validation.value).length > 0) {
        saved = await db.characters.update(card.id, validation.value);
      }
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = "Save character";
      mount(errorSummary, el("p", { class: "error-state__title" }, err?.message || "Could not save character."));
      errorSummary.hidden = false;
      errorSummary.focus();
      return;
    }

    if (pendingAvatar) {
      try {
        const path = avatarPathFor(user.id, saved.id, pendingAvatar.ext);
        await storage.upload(pendingAvatar.blob, path);
        saved = await db.characters.update(saved.id, { avatar_path: path });
        pendingAvatar = null;
      } catch {
        mode = "edit";
        card = saved;
        saving = false;
        saveBtn.disabled = false;
        saveBtn.textContent = "Save character";
        ctx.setTitle(`Edit ${saved.name}`);
        if (typeof history !== "undefined" && typeof history.replaceState === "function") {
          history.replaceState(null, "", `#/editor/${encodeURIComponent(saved.id)}`);
        }
        mount(
          errorSummary,
          el("p", { class: "error-state__title" }, "Saved, but the avatar upload failed. Try again."),
        );
        errorSummary.hidden = false;
        errorSummary.focus();
        return;
      }
    }

    setDirty(false);
    cleanup();
    ctx.navigate(`#/character/${encodeURIComponent(saved.id)}`);
  });

  return el(
    "section",
    { class: "stack" },
    el("header", { class: "page-head" }, el("h1", null, mode === "edit" ? `Edit ${card.name}` : "New character")),
    el(
      "div",
      { class: "editor-layout" },
      form,
      el("aside", { class: "editor-preview stack", "aria-label": "Live preview" }, el("h2", null, "Preview"), previewMount),
    ),
  );
}
