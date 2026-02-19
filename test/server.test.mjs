import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Readable } from "node:stream";
import { createRuntime, handleRequest } from "../src/server.mjs";

const configPath = path.resolve(process.cwd(), "synthetic-api.config.json");

async function buildRuntime() {
  return createRuntime(configPath);
}

async function invoke(runtime, { method = "GET", url = "/", headers = {}, body = "" }) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  req.method = method;
  req.url = url;
  req.headers = headers;

  const response = {
    statusCode: 200,
    headers: {},
    payload: "",
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value;
    },
    end(chunk) {
      this.payload = chunk ? String(chunk) : "";
    }
  };

  await handleRequest(req, response, runtime);
  return {
    status: response.statusCode,
    headers: response.headers,
    body: response.payload ? JSON.parse(response.payload) : null
  };
}

test("serves paginated data", async () => {
  const runtime = await buildRuntime();

  let response = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    response = await invoke(runtime, {
      url: "/users?page=2&limit=3"
    });

    if (response.status === 200) {
      break;
    }
  }

  assert.equal(response.status, 200);
  assert.equal(Array.isArray(response.body.data), true);
  assert.equal(response.body.data.length, 3);
  assert.equal(response.body.pagination.page, 2);
  assert.equal(response.body.pagination.limit, 3);
});

test("serves a friendly root route", async () => {
  const runtime = await buildRuntime();

  const response = await invoke(runtime, {
    url: "/"
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.name, "synthetic-api");
  assert.equal(typeof response.body.message, "string");
  assert.equal(Array.isArray(response.body.docs), true);
});

test("serves health endpoint", async () => {
  const runtime = await buildRuntime();

  const response = await invoke(runtime, {
    url: "/health"
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.status, "ok");
  assert.equal(response.body.service, "synthetic-api");
  assert.equal(typeof response.body.timestamp, "string");
});

test("serves routes index endpoint", async () => {
  const runtime = await buildRuntime();

  const response = await invoke(runtime, {
    url: "/__routes"
  });

  assert.equal(response.status, 200);
  assert.equal(Array.isArray(response.body.routes), true);
  assert.equal(response.body.routes.some((entry) => entry.path === "/health"), true);
  assert.equal(response.body.routes.some((entry) => entry.path === "/__routes"), true);
  assert.equal(response.body.routes.some((entry) => entry.path === "/users"), true);
});

test("applies CORS headers to normal and preflight requests", async () => {
  const runtime = await buildRuntime();

  const normal = await invoke(runtime, {
    url: "/health",
    headers: {
      origin: "https://frontend.example"
    }
  });

  assert.equal(normal.status, 200);
  assert.equal(normal.headers["access-control-allow-origin"], "*");
  assert.equal(typeof normal.headers["access-control-allow-methods"], "string");

  const preflight = await invoke(runtime, {
    method: "OPTIONS",
    url: "/users",
    headers: {
      origin: "https://frontend.example",
      "access-control-request-method": "GET",
      "access-control-request-headers": "content-type,authorization"
    }
  });

  assert.equal(preflight.status, 204);
  assert.equal(preflight.body, null);
  assert.equal(preflight.headers["access-control-allow-origin"], "*");
  assert.equal(typeof preflight.headers["access-control-allow-methods"], "string");
});

test("returns not_found for preflight on undeclared route", async () => {
  const runtime = await buildRuntime();

  const response = await invoke(runtime, {
    method: "OPTIONS",
    url: "/does-not-exist",
    headers: {
      origin: "https://frontend.example",
      "access-control-request-method": "GET"
    }
  });

  assert.equal(response.status, 404);
  assert.equal(response.body.error, "not_found");
  assert.equal(response.headers["access-control-allow-origin"], "*");
});

test("enforces bearer auth and supports params template", async () => {
  const runtime = await buildRuntime();

  const unauthorized = await invoke(runtime, {
    url: "/users/5"
  });

  assert.equal(unauthorized.status, 401);

  const authorized = await invoke(runtime, {
    url: "/users/5",
    headers: {
      authorization: "Bearer demo-token"
    }
  });

  assert.equal(authorized.status, 200);
  assert.equal(authorized.body.userId, "5");
});

test("validates request body", async () => {
  const runtime = await buildRuntime();

  const response = await invoke(runtime, {
    method: "POST",
    url: "/auth/login",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({ email: "dev@example.com" })
  });

  assert.equal(response.status, 400);
  assert.equal(response.body.error, "validation_error");
  assert.equal(Array.isArray(response.body.details), true);
});

test("rejects invalid json input", async () => {
  const runtime = await buildRuntime();

  await assert.rejects(
    invoke(runtime, {
      method: "POST",
      url: "/auth/login",
      headers: {
        "content-type": "application/json"
      },
      body: "{broken-json"
    }),
    /Request body is not valid JSON/,
  );
});
