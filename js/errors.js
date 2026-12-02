// Role: Defines custom error hierarchy for Roleplay Box business and adapter failures.
// Inputs: Error message and optional options object with code and cause.
// Output: Exported AppError base class and domain-specific error subclasses.
// Threats: Swallowed causes, broken instanceof checks, inconsistent error names or codes.
// Stack: ES module (standard Error)

export class AppError extends Error {
  constructor(message, { code = "APP_ERROR", cause } = {}) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

export class LlmError extends AppError {
  constructor(message, options = {}) {
    super(message, { code: "LLM_ERROR", ...options });
  }
}

export class GatewayDown extends AppError {
  constructor(message, options = {}) {
    super(message, { code: "GATEWAY_DOWN", ...options });
  }
}

export class Unauthorized extends AppError {
  constructor(message, options = {}) {
    super(message, { code: "UNAUTHORIZED", ...options });
  }
}

export class RateLimited extends AppError {
  constructor(message, options = {}) {
    super(message, { code: "RATE_LIMITED", ...options });
  }
}

export class DbError extends AppError {
  constructor(message, options = {}) {
    super(message, { code: "DB_ERROR", ...options });
  }
}

export class NotSupported extends AppError {
  constructor(message, options = {}) {
    super(message, { code: "NOT_SUPPORTED", ...options });
  }
}

export class ValidationError extends AppError {
  constructor(message, options = {}) {
    super(message, { code: "VALIDATION_ERROR", ...options });
  }
}
