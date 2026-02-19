import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { watch } from "node:fs";
import { loadConfig } from "./config.mjs";
import { validateConfig, validateData } from "./validate.mjs";

const DEFAULT_CORS = {
  origin: "*",
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
  headers: ["content-type", "authorization", "x-api-key"],
  exposedHeaders: [],
  credentials: false,
  maxAge: 600
};

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

export async function startServer({ configPath, port = 4010, watchConfig = true }) {
  let runtime = await createRuntime(configPath);

  const server = http.createServer(async (req, res) => {
    try {
      await handleRequest(req, res, runtime);
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.statusCode, {
          error: "request_error",
          message: error.message
        });
      } else {
        sendJson(res, 500, {
          error: "internal_server_error",
          message: error.message
        });
      }
    }
  });

  await new Promise((resolve) => server.listen(port, resolve));
  const address = server.address();
  const activePort = typeof address === "object" && address ? address.port : port;
  console.log(`synthetic-api running at http://localhost:${activePort}`);

  let watcher;
  if (watchConfig) {
    watcher = watch(runtime.configPath, { persistent: true }, async () => {
      try {
        const nextRuntime = await createRuntime(runtime.configPath);
        runtime = nextRuntime;
        console.log("Reloaded config.");
      } catch (error) {
        console.error(`Config reload failed: ${error.message}`);
      }
    });
  }

  return {
    server,
    port: activePort,
    url: `http://localhost:${activePort}`,
    close: async () => {
      if (watcher) {
        watcher.close();
      }
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  };
}

export async function createRuntime(configPath) {
  const loaded = await loadConfig(configPath);
  const errors = validateConfig(loaded.config);

  if (errors.length > 0) {
    throw new Error(["Config validation failed:", ...errors.map((entry) => `- ${entry}`)].join("\n"));
  }

  return {
    ...loaded,
    routes: loaded.config.routes.map((route) => ({
      ...route,
      method: route.method.toUpperCase(),
      matcher: compilePath(route.path)
    })),
    fixtureCache: new Map()
  };
}

export async function handleRequest(req, res, runtime) {
  const requestUrl = new URL(req.url || "/", "http://localhost");
  const pathname = requestUrl.pathname;
  const method = (req.method || "GET").toUpperCase();
  const headers = normalizeHeaders(req.headers);
  const query = parseQuery(requestUrl.searchParams);
  const cors = getCorsSettings(runtime.config);

  if (cors) {
    applyCorsHeaders(res, headers, cors);
    if (method === "OPTIONS") {
      if (!isKnownPath(pathname, runtime)) {
        sendJson(res, 404, {
          error: "not_found",
          message: `${method} ${pathname} is not declared.`
        });
        return;
      }
      sendEmpty(res, 204);
      return;
    }
  }

  if (handleSystemRoute(method, pathname, runtime, res)) {
    return;
  }

  const route = matchRoute(runtime.routes, method, pathname);

  if (!route) {
    sendJson(res, 404, {
      error: "not_found",
      message: `${method} ${pathname} is not declared.`
    });
    return;
  }

  const params = extractParams(route.matcher, pathname);
  const body = await readJsonBody(req);

  const authError = evaluateAuth(route, runtime.config, headers, query);
  if (authError) {
    sendJson(res, 401, authError);
    return;
  }

  const validationErrors = [];
  if (route.querySchema) {
    validationErrors.push(...validateData(query, route.querySchema, "query"));
  }

  if (route.headersSchema) {
    validationErrors.push(...validateData(headers, route.headersSchema, "headers"));
  }

  if (route.bodySchema) {
    validationErrors.push(...validateData(body, route.bodySchema, "body"));
  }

  if (validationErrors.length > 0) {
    sendJson(res, 400, {
      error: "validation_error",
      details: validationErrors
    });
    return;
  }

  const simulatedError = pickError(route.errors);
  if (simulatedError) {
    await wait(getLatency(route, runtime.config));
    sendJson(res, simulatedError.status, {
      error: simulatedError.code || "simulated_error",
      message: simulatedError.message || `Simulated error (${simulatedError.status})`
    });
    return;
  }

  const responseBody = await buildResponseBody(route, runtime, {
    params,
    query,
    body,
    headers
  });

  await wait(getLatency(route, runtime.config));
  sendJson(res, route.response.status || 200, responseBody);
}

function handleSystemRoute(method, pathname, runtime, res) {
  if (method === "GET" && pathname === "/health") {
    sendJson(res, 200, {
      status: "ok",
      service: "synthetic-api",
      timestamp: new Date().toISOString()
    });
    return true;
  }

  if (method === "GET" && pathname === "/__routes") {
    sendJson(res, 200, {
      count: runtime.routes.length + 2,
      routes: [
        { method: "GET", path: "/health", auth: "none", system: true },
        { method: "GET", path: "/__routes", auth: "none", system: true },
        ...runtime.routes.map((route) => ({
          method: route.method,
          path: route.path,
          auth: route.auth?.mode || "none",
          pagination: route.pagination?.type || null,
          system: false
        }))
      ]
    });
    return true;
  }

  return false;
}

function isKnownPath(pathname, runtime) {
  if (pathname === "/health" || pathname === "/__routes") {
    return true;
  }

  return runtime.routes.some((route) => route.matcher.regex.test(pathname));
}

function matchRoute(routes, method, pathname) {
  for (const route of routes) {
    if (route.method !== method) {
      continue;
    }

    if (route.matcher.regex.test(pathname)) {
      return route;
    }
  }

  return null;
}

function compilePath(routePath) {
  if (routePath === "/") {
    return {
      regex: /^\/$/,
      paramNames: []
    };
  }

  const paramNames = [];
  const escaped = routePath
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      if (segment.startsWith(":")) {
        paramNames.push(segment.slice(1));
        return "([^/]+)";
      }

      return escapeRegex(segment);
    })
    .join("/");

  return {
    regex: new RegExp(`^/${escaped}$`),
    paramNames
  };
}

function extractParams(matcher, pathname) {
  const match = pathname.match(matcher.regex);
  if (!match) {
    return {};
  }

  const params = {};
  matcher.paramNames.forEach((name, index) => {
    params[name] = decodeURIComponent(match[index + 1]);
  });

  return params;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeHeaders(headers) {
  const output = {};
  for (const [key, value] of Object.entries(headers)) {
    output[key.toLowerCase()] = Array.isArray(value) ? value.join(",") : value;
  }
  return output;
}

function parseQuery(searchParams) {
  const query = {};
  for (const [key, value] of searchParams.entries()) {
    query[key] = coerceValue(value);
  }
  return query;
}

function coerceValue(input) {
  if (input === "true") {
    return true;
  }

  if (input === "false") {
    return false;
  }

  const numeric = Number(input);
  if (!Number.isNaN(numeric) && input.trim() !== "") {
    return numeric;
  }

  return input;
}

async function readJsonBody(req) {
  if (["GET", "HEAD"].includes((req.method || "GET").toUpperCase())) {
    return {};
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw === "") {
    return {};
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

function evaluateAuth(route, config, headers, query) {
  const auth = route.auth || { mode: "none" };
  const mode = auth.mode || "none";

  if (mode === "none") {
    return null;
  }

  if (mode === "bearer") {
    const authorization = headers.authorization || "";
    const token = authorization.toLowerCase().startsWith("bearer ")
      ? authorization.slice(7).trim()
      : null;

    const allowed = auth.token
      ? [auth.token]
      : Array.isArray(config.auth?.tokens)
        ? config.auth.tokens
        : [];

    if (!token || !allowed.includes(token)) {
      return {
        error: "unauthorized",
        message: "Invalid bearer token."
      };
    }

    return null;
  }

  if (mode === "apiKey") {
    const keyFromHeader = headers["x-api-key"];
    const keyFromQuery = typeof query.apiKey === "string" ? query.apiKey : null;
    const candidate = keyFromHeader || keyFromQuery;
    const allowed = auth.key
      ? [auth.key]
      : Array.isArray(config.auth?.apiKeys)
        ? config.auth.apiKeys
        : [];

    if (!candidate || !allowed.includes(candidate)) {
      return {
        error: "unauthorized",
        message: "Invalid API key."
      };
    }

    return null;
  }

  return {
    error: "unauthorized",
    message: "Unsupported auth mode."
  };
}

function pickError(errors) {
  if (!Array.isArray(errors)) {
    return null;
  }

  for (const entry of errors) {
    if (Math.random() < entry.probability) {
      return entry;
    }
  }

  return null;
}

function getLatency(route, config) {
  const latency = route.latencyMs || config.global?.latencyMs;
  if (!Array.isArray(latency) || latency.length !== 2) {
    return 0;
  }

  const [min, max] = latency;
  if (max <= min) {
    return min;
  }

  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function buildResponseBody(route, runtime, context) {
  let body;
  if (Object.hasOwn(route.response, "body")) {
    body = deepClone(route.response.body);
  } else {
    body = await loadJsonFixture(route.response.bodyFrom, runtime);
  }

  if (!route.pagination) {
    return applyTemplate(body, context);
  }

  const source = Array.isArray(body) ? body : body?.data;
  if (!Array.isArray(source)) {
    return {
      error: "invalid_pagination_source",
      message: "Pagination requires an array response body or { data: [] }."
    };
  }

  const strategy = route.pagination.type;
  const limitParam = route.pagination.limitParam || "limit";
  const defaultLimit = route.pagination.defaultLimit || 10;
  const limit = clampPositiveInt(context.query[limitParam], defaultLimit);

  if (strategy === "offset") {
    const pageParam = route.pagination.pageParam || "page";
    const page = clampPositiveInt(context.query[pageParam], 1);
    const start = (page - 1) * limit;
    const end = start + limit;
    const sliced = source.slice(start, end);

    return {
      data: applyTemplate(deepClone(sliced), context),
      pagination: {
        type: "offset",
        page,
        limit,
        total: source.length,
        totalPages: Math.max(1, Math.ceil(source.length / limit))
      }
    };
  }

  const cursorParam = route.pagination.cursorParam || "cursor";
  const cursorRaw = context.query[cursorParam];
  const offset = typeof cursorRaw === "number" ? cursorRaw : Number(cursorRaw || 0);
  const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
  const sliced = source.slice(safeOffset, safeOffset + limit);
  const nextCursor = safeOffset + limit < source.length ? String(safeOffset + limit) : null;

  return {
    data: applyTemplate(deepClone(sliced), context),
    pagination: {
      type: "cursor",
      limit,
      nextCursor,
      total: source.length
    }
  };
}

function applyTemplate(payload, context) {
  if (typeof payload === "string") {
    return payload.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_, expression) => {
      const resolved = resolveTemplatePath(expression, context);
      if (resolved === undefined) {
        return "";
      }
      if (typeof resolved === "string") {
        return resolved;
      }
      return JSON.stringify(resolved);
    });
  }

  if (Array.isArray(payload)) {
    return payload.map((entry) => applyTemplate(entry, context));
  }

  if (payload && typeof payload === "object") {
    const output = {};
    for (const [key, value] of Object.entries(payload)) {
      output[key] = applyTemplate(value, context);
    }
    return output;
  }

  return payload;
}

function resolveTemplatePath(expression, context) {
  const segments = expression.split(".");
  let current = context;

  for (const segment of segments) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, segment)) {
      return undefined;
    }

    current = current[segment];
  }

  return current;
}

async function loadJsonFixture(relativePath, runtime) {
  if (runtime.fixtureCache.has(relativePath)) {
    return deepClone(runtime.fixtureCache.get(relativePath));
  }

  const filePath = path.resolve(runtime.configDir, relativePath);
  const raw = await readFile(filePath, "utf8");
  const parsed = JSON.parse(raw);
  runtime.fixtureCache.set(relativePath, parsed);
  return deepClone(parsed);
}

function clampPositiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function deepClone(input) {
  return JSON.parse(JSON.stringify(input));
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body, null, 2));
}

function wait(ms) {
  if (!ms || ms <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCorsSettings(config) {
  const declared = config.global?.cors;
  if (declared === undefined || declared === false) {
    return null;
  }

  if (declared === true) {
    return { ...DEFAULT_CORS };
  }

  if (!declared || typeof declared !== "object") {
    return null;
  }

  if (declared.enabled === false) {
    return null;
  }

  return {
    origin: declared.origin ?? DEFAULT_CORS.origin,
    methods: declared.methods ?? DEFAULT_CORS.methods,
    headers: declared.headers ?? DEFAULT_CORS.headers,
    exposedHeaders: declared.exposedHeaders ?? DEFAULT_CORS.exposedHeaders,
    credentials: declared.credentials ?? DEFAULT_CORS.credentials,
    maxAge: declared.maxAge ?? DEFAULT_CORS.maxAge
  };
}

function applyCorsHeaders(res, requestHeaders, cors) {
  const requestOrigin = requestHeaders.origin;
  const allowedOrigin = resolveAllowedOrigin(cors, requestOrigin);

  if (allowedOrigin) {
    res.setHeader("access-control-allow-origin", allowedOrigin);
    if (allowedOrigin !== "*") {
      appendVaryHeader(res, "Origin");
    }
  }

  if (Array.isArray(cors.methods) && cors.methods.length > 0) {
    res.setHeader("access-control-allow-methods", cors.methods.join(","));
  }

  const requestAllowHeaders = requestHeaders["access-control-request-headers"];
  const allowHeaders = Array.isArray(cors.headers) && cors.headers.length > 0
    ? cors.headers.join(",")
    : requestAllowHeaders || "";
  if (allowHeaders !== "") {
    res.setHeader("access-control-allow-headers", allowHeaders);
  }

  if (Array.isArray(cors.exposedHeaders) && cors.exposedHeaders.length > 0) {
    res.setHeader("access-control-expose-headers", cors.exposedHeaders.join(","));
  }

  if (cors.credentials) {
    res.setHeader("access-control-allow-credentials", "true");
  }

  if (Number.isInteger(cors.maxAge) && cors.maxAge >= 0) {
    res.setHeader("access-control-max-age", String(cors.maxAge));
  }
}

function resolveAllowedOrigin(cors, requestOrigin) {
  if (Array.isArray(cors.origin)) {
    if (!requestOrigin) {
      return null;
    }
    return cors.origin.includes(requestOrigin) ? requestOrigin : null;
  }

  if (typeof cors.origin === "string") {
    if (cors.origin === "*") {
      if (cors.credentials && requestOrigin) {
        return requestOrigin;
      }
      return "*";
    }

    return cors.origin;
  }

  return "*";
}

function appendVaryHeader(res, value) {
  const current = res.getHeader?.("vary");
  if (!current) {
    res.setHeader("vary", value);
    return;
  }

  const parts = String(current)
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.includes(value.toLowerCase())) {
    res.setHeader("vary", `${current}, ${value}`);
  }
}

function sendEmpty(res, status) {
  res.statusCode = status;
  res.end();
}
