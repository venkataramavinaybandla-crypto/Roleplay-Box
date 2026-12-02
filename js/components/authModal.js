// Role: Accessible sign-in and sign-up modal dialog with validation and error mapping.
// Inputs: DB adapter, initial mode ("signin" | "signup"), onSuccess callback, and form fields.
// Output: { close } modal handle and pure helpers (validateAuthForm, describeAuthError, displayNameOf, initialsOf).
// Threats: Password leakage in DOM/logs, double-submit, lost email on mode switch, focus trap escape.
// Stack: ../dom.js, ../errors.js, ../core/cardSchema.js, ./modal.js

import { clear, el, mount, on } from "../dom.js";
import { DbError, RateLimited, Unauthorized, ValidationError } from "../errors.js";
import { cardInitials } from "../core/cardSchema.js";
import { openModal } from "./modal.js";

export const styles = ["css/components/authModal.css"];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isGuest(user) {
  return !user || Boolean(user.guest) || !user.id || user.id === "local-user";
}

export function validateAuthForm({ mode = "signin", email = "", password = "", displayName } = {}) {
  const errors = {};
  const cleanEmail = typeof email === "string" ? email.trim() : "";
  if (!EMAIL_RE.test(cleanEmail)) {
    errors.email = "Enter a valid email address.";
  }

  const pwd = typeof password === "string" ? password : "";
  if (pwd.length < 6) {
    errors.password = "Password must be at least 6 characters.";
  } else if (pwd.length > 72) {
    errors.password = "Password must be at most 72 characters.";
  }

  if (mode === "signup" && displayName !== undefined && displayName !== null) {
    const cleanName = String(displayName).trim();
    if (cleanName.length > 60) {
      errors.displayName = "Display name must be at most 60 characters.";
    }
  }

  return { ok: Object.keys(errors).length === 0, errors };
}

export function describeAuthError(err) {
  if (err instanceof Unauthorized) {
    return err.message || "Wrong email or password.";
  }
  if (err instanceof ValidationError) {
    return err.message || "Please check your details.";
  }
  if (err instanceof RateLimited) {
    return "Too many attempts. Wait a minute and try again.";
  }
  if (err instanceof DbError && err.code === "network") {
    return "Can't reach the server. Check your connection.";
  }
  if (err instanceof DbError && err.code === "config") {
    return "Sign-in isn't set up yet.";
  }
  return "Something went wrong. Try again.";
}

export function displayNameOf(user) {
  if (isGuest(user)) return "Guest";
  const meta = typeof user.display_name === "string" ? user.display_name.trim() : "";
  if (meta) return meta;
  if (typeof user.email === "string" && user.email.includes("@")) {
    return user.email.split("@")[0] || "Guest";
  }
  return "Guest";
}

export function initialsOf(user) {
  if (isGuest(user)) return "G";
  return cardInitials(displayNameOf(user));
}

export function openAuthModal({ db, mode = "signin", onSuccess } = {}) {
  let currentMode = mode === "signup" ? "signup" : "signin";
  let submitting = false;

  const root = el("div", { class: "stack" });
  const modal = openModal({ title: "Account", content: root });

  function renderForm(savedEmail = "") {
    clear(root);

    const signInTab = el(
      "button",
      {
        type: "button",
        class: "btn btn--sm auth-tab",
        "aria-pressed": String(currentMode === "signin"),
      },
      "Sign in",
    );
    const signUpTab = el(
      "button",
      {
        type: "button",
        class: "btn btn--sm auth-tab",
        "aria-pressed": String(currentMode === "signup"),
      },
      "Sign up",
    );

    const emailInput = el("input", {
      id: "auth-email",
      class: "input",
      type: "email",
      autocomplete: "email",
      value: savedEmail,
      required: "",
    });
    const emailErr = el("p", { id: "auth-err-email", class: "field-error" });
    emailErr.hidden = true;

    const pwdInput = el("input", {
      id: "auth-password",
      class: "input",
      type: "password",
      autocomplete: currentMode === "signup" ? "new-password" : "current-password",
      required: "",
    });
    const togglePwdBtn = el(
      "button",
      { type: "button", class: "btn btn--ghost btn--sm", "aria-pressed": "false" },
      "Show",
    );
    const pwdErr = el("p", { id: "auth-err-password", class: "field-error" });
    pwdErr.hidden = true;

    const nameInput = el("input", {
      id: "auth-display-name",
      class: "input",
      type: "text",
      autocomplete: "nickname",
      maxlength: "60",
    });
    const nameErr = el("p", { id: "auth-err-displayName", class: "field-error" });
    nameErr.hidden = true;

    const serverErr = el("p", { class: "field-error auth-alert", role: "alert" });
    serverErr.hidden = true;

    const submitBtn = el(
      "button",
      { type: "submit", class: "btn btn--primary auth-submit" },
      currentMode === "signup" ? "Create account" : "Sign in",
    );

    on(togglePwdBtn, "click", () => {
      const showing = pwdInput.type === "text";
      pwdInput.type = showing ? "password" : "text";
      togglePwdBtn.textContent = showing ? "Show" : "Hide";
      togglePwdBtn.setAttribute("aria-pressed", String(!showing));
    });

    on(signInTab, "click", () => {
      if (currentMode === "signin") return;
      currentMode = "signin";
      renderForm(emailInput.value);
    });
    on(signUpTab, "click", () => {
      if (currentMode === "signup") return;
      currentMode = "signup";
      renderForm(emailInput.value);
    });

    const form = el(
      "form",
      { class: "stack", novalidate: "" },
      el("div", { class: "auth-tabs", role: "group", "aria-label": "Auth mode" }, signInTab, signUpTab),
      el(
        "div",
        { class: "field" },
        el("label", { class: "label", for: "auth-email" }, "Email"),
        emailInput,
        emailErr,
      ),
      el(
        "div",
        { class: "field" },
        el("label", { class: "label", for: "auth-password" }, "Password"),
        el("div", { class: "auth-pwd-row" }, pwdInput, togglePwdBtn),
        currentMode === "signup" ? el("p", { class: "status-line" }, "At least 6 characters.") : null,
        pwdErr,
      ),
      currentMode === "signup"
        ? el(
            "div",
            { class: "field" },
            el("label", { class: "label", for: "auth-display-name" }, "Display name (optional)"),
            nameInput,
            nameErr,
          )
        : null,
      serverErr,
      submitBtn,
      el("p", { class: "status-line auth-note" }, "By continuing you agree to keep things respectful."),
    );

    const controls = { email: emailInput, password: pwdInput, displayName: nameInput };
    const errNodes = { email: emailErr, password: pwdErr, displayName: nameErr };

    function clearErrors() {
      serverErr.hidden = true;
      serverErr.textContent = "";
      for (const [k, node] of Object.entries(errNodes)) {
        node.hidden = true;
        node.textContent = "";
        controls[k]?.removeAttribute("aria-invalid");
        controls[k]?.removeAttribute("aria-describedby");
      }
    }

    on(form, "submit", async (e) => {
      e.preventDefault();
      if (submitting) return;
      clearErrors();

      const check = validateAuthForm({
        mode: currentMode,
        email: emailInput.value,
        password: pwdInput.value,
        displayName: currentMode === "signup" ? nameInput.value : undefined,
      });

      if (!check.ok) {
        let firstCtrl = null;
        for (const [key, msg] of Object.entries(check.errors)) {
          if (errNodes[key] && controls[key]) {
            errNodes[key].textContent = msg;
            errNodes[key].hidden = false;
            controls[key].setAttribute("aria-invalid", "true");
            controls[key].setAttribute("aria-describedby", errNodes[key].id);
            if (!firstCtrl) firstCtrl = controls[key];
          }
        }
        firstCtrl?.focus();
        return;
      }

      submitting = true;
      submitBtn.disabled = true;
      submitBtn.textContent = currentMode === "signup" ? "Creating account..." : "Signing in...";

      try {
        const cleanEmail = emailInput.value.trim();
        const result =
          currentMode === "signup"
            ? await db.auth.signUp(cleanEmail, pwdInput.value, nameInput.value.trim() || undefined)
            : await db.auth.signIn(cleanEmail, pwdInput.value);

        if (result?.needsConfirmation) {
          submitting = false;
          clear(root);
          const backBtn = el("button", { type: "button", class: "btn btn--secondary" }, "Back to sign in");
          on(backBtn, "click", () => {
            currentMode = "signin";
            renderForm(cleanEmail);
          });
          mount(
            root,
            el("h3", null, "Check your inbox"),
            el("p", { class: "status-line" }, cleanEmail),
            el("p", null, "Click the link we sent to finish creating your account."),
            backBtn,
          );
          return;
        }

        onSuccess?.(result);
        modal.close();
      } catch (err) {
        submitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = currentMode === "signup" ? "Create account" : "Sign in";
        serverErr.textContent = describeAuthError(err);
        serverErr.hidden = false;
        if (currentMode === "signin") {
          pwdInput.value = "";
        }
      }
    });

    mount(root, form);
    emailInput.focus();
  }

  renderForm();
  return { close: modal.close };
}
