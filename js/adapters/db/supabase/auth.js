// Role: Supabase authentication adapter mirroring local auth contract with PKCE session.
// Inputs: Email, password, displayName, and auth state change listener callbacks.
// Output: Mapped user objects (never null), unsubscribe functions, and access tokens.
// Threats: Calling Supabase APIs inside onAuthStateChange, exposing null user, unvalidated input.
// Stack: ../../../errors.js, ./client.js

import { RateLimited, Unauthorized, ValidationError } from "../../../errors.js";
import { getClient, getSession, toAppError } from "./client.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateCredentials(email, password) {
  if (typeof email !== "string" || !EMAIL_RE.test(email.trim())) {
    throw new ValidationError("Valid email address is required");
  }
  if (typeof password !== "string" || password.length < 6) {
    throw new ValidationError("Password must be at least 6 characters");
  }
  return email.trim().toLowerCase();
}

function mapUser(session) {
  const u = session?.user;
  if (!u) {
    return { id: null, email: "", display_name: "Guest", guest: true };
  }
  const metaName = u.user_metadata?.display_name;
  const emailPart = u.email ? u.email.split("@")[0] : "";
  const display_name =
    (typeof metaName === "string" && metaName.trim()) || emailPart || "Player";
  return {
    id: u.id,
    email: u.email || "",
    display_name,
  };
}

function mapAuthError(err) {
  const msg = String(err?.message || "");
  if (Number(err?.status) === 429) {
    return new RateLimited(msg || "Too many attempts", { cause: err });
  }
  if (/invalid login credentials/i.test(msg)) {
    return new Unauthorized("Wrong email or password.", { cause: err });
  }
  if (/already registered|weak|password/i.test(msg) || Number(err?.status) === 400 || Number(err?.status) === 422) {
    return new ValidationError(msg || "Invalid auth request", { cause: err });
  }
  return toAppError(err, msg || "Authentication failed");
}

export default {
  async signUp(email, password, displayName) {
    const cleanEmail = validateCredentials(email, password);
    const client = await getClient();
    const options = {
      data: {
        display_name:
          typeof displayName === "string" && displayName.trim()
            ? displayName.trim().slice(0, 60)
            : cleanEmail.split("@")[0],
      },
    };
    if (typeof location !== "undefined" && location?.origin) {
      options.emailRedirectTo = `${location.origin}${location.pathname || "/"}`;
    }

    const { data, error } = await client.auth.signUp({
      email: cleanEmail,
      password,
      options,
    });
    if (error) throw mapAuthError(error);

    const user = mapUser(data?.session || (data?.user ? { user: data.user } : null));
    if (!data?.session) {
      return { ...user, needsConfirmation: true };
    }
    return user;
  },

  async signIn(email, password) {
    const cleanEmail = validateCredentials(email, password);
    const client = await getClient();
    const { data, error } = await client.auth.signInWithPassword({
      email: cleanEmail,
      password,
    });
    if (error) throw mapAuthError(error);
    return mapUser(data?.session || (data?.user ? { user: data.user } : null));
  },

  async signOut() {
    const client = await getClient();
    const { error } = await client.auth.signOut();
    if (error) throw mapAuthError(error);
  },

  async getUser() {
    const session = await getSession();
    return mapUser(session);
  },

  async onAuthChange(cb) {
    if (typeof cb !== "function") {
      throw new ValidationError("onAuthChange requires a callback function");
    }
    const client = await getClient();
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      cb(mapUser(session));
    });
    return () => {
      data?.subscription?.unsubscribe?.();
    };
  },

  async getAccessToken() {
    const session = await getSession();
    return session?.access_token ?? null;
  },
};
