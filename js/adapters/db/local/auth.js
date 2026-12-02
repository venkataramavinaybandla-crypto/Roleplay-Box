// Role: Local authentication provider storing user session without passwords.
// Inputs: Email/password credentials and auth state change listener callbacks.
// Output: User objects, unsubscribe functions, and null access token.
// Threats: Persisting plaintext passwords, invalid credentials, leaked auth listeners.
// Stack: ../../../errors.js, ./store.js

import { ValidationError } from "../../../errors.js";
import { createStore, currentUser, newId } from "./store.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const authStore = createStore("auth", null);
const usersStore = createStore("users", {});
const listeners = new Set();

function validateCredentials(email, password) {
  if (typeof email !== "string" || !EMAIL_RE.test(email.trim())) {
    throw new ValidationError("Valid email address is required");
  }
  if (typeof password !== "string" || password.length < 6) {
    throw new ValidationError("Password must be at least 6 characters");
  }
  return email.trim().toLowerCase();
}

function notify(user) {
  for (const cb of [...listeners]) {
    cb(user);
  }
}

function upsertUser(cleanEmail) {
  const users = usersStore.read();
  let user = users[cleanEmail];
  if (!user) {
    user = {
      id: newId(),
      email: cleanEmail,
      display_name: cleanEmail.split("@")[0],
    };
    users[cleanEmail] = user;
    usersStore.write(users);
  }
  authStore.write(user);
  notify({ ...user });
  return { ...user };
}

export default {
  async signUp(email, password) {
    const cleanEmail = validateCredentials(email, password);
    return upsertUser(cleanEmail);
  },

  async signIn(email, password) {
    const cleanEmail = validateCredentials(email, password);
    return upsertUser(cleanEmail);
  },

  async signOut() {
    authStore.write(null);
    notify(currentUser());
  },

  async getUser() {
    return currentUser();
  },

  onAuthChange(cb) {
    if (typeof cb !== "function") {
      throw new ValidationError("onAuthChange requires a callback function");
    }
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },

  async getAccessToken() {
    return null;
  },
};
