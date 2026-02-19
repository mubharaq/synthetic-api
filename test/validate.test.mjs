import test from "node:test";
import assert from "node:assert/strict";
import { validateConfig } from "../src/validate.mjs";

test("validateConfig passes for a minimal valid config", () => {
  const config = {
    routes: [
      {
        method: "GET",
        path: "/health",
        response: {
          status: 200,
          body: { ok: true }
        }
      }
    ]
  };

  const errors = validateConfig(config);
  assert.equal(errors.length, 0);
});

test("validateConfig reports invalid method and path", () => {
  const config = {
    routes: [
      {
        method: "FETCH",
        path: "health",
        response: {
          body: {}
        }
      }
    ]
  };

  const errors = validateConfig(config);
  assert.equal(errors.length >= 2, true);
});

test("validateConfig reports invalid cors shape", () => {
  const config = {
    global: {
      cors: {
        origin: 42,
        credentials: "yes"
      }
    },
    routes: [
      {
        method: "GET",
        path: "/health",
        response: {
          status: 200,
          body: { ok: true }
        }
      }
    ]
  };

  const errors = validateConfig(config);
  assert.equal(errors.some((entry) => entry.includes("global.cors.origin")), true);
  assert.equal(errors.some((entry) => entry.includes("global.cors.credentials")), true);
});
