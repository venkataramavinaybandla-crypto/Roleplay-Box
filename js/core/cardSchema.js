// Role: Character card schema, validation, tag normalization, avatar helpers, and macro preview.
// Inputs: Raw card payloads, tag strings/arrays, character names, and template text.
// Output: Validation results ({ ok, value, errors }), normalized tags, initials, hues, preview text.
// Threats: Oversize fields, unknown property injection, path traversal in avatar_path, bad tags.
// Stack: ES module (no external imports)

export const CARD_LIMITS = Object.freeze({
  name: Object.freeze({ min: 1, max: 60 }),
  tagline: Object.freeze({ max: 120 }),
  persona: Object.freeze({ max: 4000 }),
  scenario: Object.freeze({ max: 2000 }),
  greeting: Object.freeze({ max: 1000 }),
  example_dialogue: Object.freeze({ max: 3000 }),
  tags: Object.freeze({ maxItems: 8, minLength: 1, maxLength: 24, pattern: /^[a-z0-9][a-z0-9-]*$/ }),
  avatar_path: Object.freeze({ max: 200, pattern: /^[a-zA-Z0-9/_.-]+$/ }),
  voice_id: Object.freeze({ max: 40 }),
  visibility: Object.freeze(["private", "public"]),
});

export const CARD_FIELDS = Object.freeze([
  "name",
  "tagline",
  "avatar_path",
  "persona",
  "scenario",
  "greeting",
  "example_dialogue",
  "tags",
  "visibility",
  "voice_id",
]);

const SYSTEM_FIELDS = new Set(["id", "owner_id", "created_at", "updated_at"]);
const STRING_FIELDS = ["name", "tagline", "persona", "scenario", "greeting", "example_dialogue", "voice_id"];

export function emptyCard() {
  return {
    name: "",
    tagline: "",
    avatar_path: "",
    persona: "",
    scenario: "",
    greeting: "",
    example_dialogue: "",
    tags: [],
    visibility: "private",
    voice_id: "",
  };
}

export function normalizeTags(stringOrArray) {
  const rawList =
    typeof stringOrArray === "string"
      ? stringOrArray.split(",")
      : Array.isArray(stringOrArray)
        ? stringOrArray
        : [];

  const seen = new Set();
  for (const item of rawList) {
    const tag = String(item ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-");
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      if (seen.size >= CARD_LIMITS.tags.maxItems) break;
    }
  }
  return [...seen];
}

export function validateCard(input, { partial = false } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, value: {}, errors: { _form: "Card must be an object" } };
  }

  const errors = {};
  const value = {};
  const allowed = new Set(CARD_FIELDS);

  for (const key of Object.keys(input)) {
    if (!SYSTEM_FIELDS.has(key) && !allowed.has(key)) {
      errors[key] = "unknown_field";
    }
  }

  for (const field of STRING_FIELDS) {
    if (partial && !(field in input)) continue;
    const trimmed = input[field] === undefined || input[field] === null ? "" : String(input[field]).trim();
    if (field === "name") {
      if (trimmed.length < CARD_LIMITS.name.min) {
        errors.name = "Name is required";
      } else if (trimmed.length > CARD_LIMITS.name.max) {
        errors.name = `Name must be at most ${CARD_LIMITS.name.max} characters`;
      }
    } else if (trimmed.length > CARD_LIMITS[field].max) {
      errors[field] = `${field} must be at most ${CARD_LIMITS[field].max} characters`;
    }
    value[field] = trimmed;
  }

  if (!partial || "avatar_path" in input) {
    const avatar = input.avatar_path === undefined || input.avatar_path === null ? "" : String(input.avatar_path).trim();
    if (
      avatar !== "" &&
      (avatar.length > CARD_LIMITS.avatar_path.max ||
        avatar.includes("..") ||
        !CARD_LIMITS.avatar_path.pattern.test(avatar))
    ) {
      errors.avatar_path = "Invalid avatar path";
    }
    value.avatar_path = avatar;
  }

  if (!partial || "tags" in input) {
    const tags = normalizeTags(input.tags);
    const invalidTag = tags.find(
      (t) =>
        t.length < CARD_LIMITS.tags.minLength ||
        t.length > CARD_LIMITS.tags.maxLength ||
        !CARD_LIMITS.tags.pattern.test(t),
    );
    if (invalidTag) {
      errors.tags = `Invalid tag "${invalidTag}"`;
    }
    value.tags = tags;
  }

  if (!partial || "visibility" in input) {
    const vis =
      input.visibility === undefined || input.visibility === null || input.visibility === ""
        ? "private"
        : String(input.visibility).trim();
    if (!CARD_LIMITS.visibility.includes(vis)) {
      errors.visibility = 'Visibility must be "private" or "public"';
    }
    value.visibility = vis;
  }

  return { ok: Object.keys(errors).length === 0, value, errors };
}

export function cardInitials(name) {
  const words = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export function avatarHue(name) {
  const str = String(name ?? "");
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 360;
}

export function previewText(text, charName) {
  return String(text ?? "")
    .replaceAll("{{char}}", String(charName || "Character"))
    .replaceAll("{{user}}", "you");
}
