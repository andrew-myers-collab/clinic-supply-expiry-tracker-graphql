'use strict';

// A rule failure. GraphQL copies `extensions` into the error it returns.
class CseError extends Error {
  constructor(code, message, exitCode = 2) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
    this.extensions = { code, exitCode };
  }
}

module.exports = { CseError };
