import path from "node:path";
import { createRequire } from "node:module";
import { mkdir, writeFile, access, readFile } from "node:fs/promises";

const require = createRequire(import.meta.url);
const selfPackageJson = require("../package.json");
const TOOL_PACKAGE_NAME = "synthetic-api";
const TOOL_PACKAGE_VERSION = `^${selfPackageJson.version}`;

const SAMPLE_CONFIG = {
  version: 1,
  global: {
    latencyMs: [50, 250],
    cors: {
      enabled: true,
      origin: "*",
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
      headers: ["content-type", "authorization", "x-api-key"]
    }
  },
  auth: {
    tokens: ["demo-token"],
    apiKeys: ["demo-key"]
  },
  routes: [
    {
      method: "GET",
      path: "/",
      response: {
        status: 200,
        body: {
          name: "synthetic-api",
          message: "Welcome. Your mock API is running.",
          docs: [
            "GET /health",
            "GET /__routes",
            "GET /users?page=1&limit=5",
            "GET /users/:id (Authorization: Bearer demo-token)",
            "POST /auth/login",
            "GET /analytics?range=7d (x-api-key: demo-key)"
          ]
        }
      }
    },
    {
      method: "GET",
      path: "/users",
      querySchema: {
        page: "number?",
        limit: "number?"
      },
      pagination: {
        type: "offset",
        pageParam: "page",
        limitParam: "limit",
        defaultLimit: 5
      },
      response: {
        status: 200,
        bodyFrom: "fixtures/users.json"
      },
      errors: [
        {
          status: 500,
          code: "temporary_failure",
          message: "Temporary failure. Retry.",
          probability: 0.05
        }
      ]
    },
    {
      method: "GET",
      path: "/users/:id",
      auth: {
        mode: "bearer"
      },
      response: {
        status: 200,
        body: {
          userId: "{{params.id}}",
          message: "Secure endpoint response"
        }
      }
    },
    {
      method: "POST",
      path: "/auth/login",
      bodySchema: {
        email: "string",
        password: "string"
      },
      response: {
        status: 200,
        body: {
          token: "demo-token",
          expiresIn: 3600
        }
      }
    },
    {
      method: "GET",
      path: "/analytics",
      auth: {
        mode: "apiKey"
      },
      querySchema: {
        range: "string?"
      },
      response: {
        status: 200,
        body: {
          visitors: 1821,
          conversions: 77,
          conversionRate: 0.042,
          requestedRange: "{{query.range}}"
        }
      }
    }
  ]
};

const SAMPLE_USERS = Array.from({ length: 30 }, (_, index) => ({
  id: index + 1,
  name: `User ${index + 1}`,
  role: index % 4 === 0 ? "admin" : "member",
  email: `user${index + 1}@example.com`
}));

export async function initializeProject({ cwd = process.cwd(), force = false, configFile = "synthetic-api.config.json" }) {
  const configPath = path.resolve(cwd, configFile);
  const fixturesDir = path.resolve(cwd, "fixtures");
  const usersPath = path.resolve(fixturesDir, "users.json");
  const packagePath = path.resolve(cwd, "package.json");

  const deployFiles = buildDeployFiles(cwd);
  const fileWrites = [
    { filePath: configPath, content: formatJson(SAMPLE_CONFIG) },
    { filePath: usersPath, content: formatJson(SAMPLE_USERS) },
    ...deployFiles
  ];

  const filesCreated = [];
  const filesSkipped = [];
  for (const entry of fileWrites) {
    const exists = await pathExists(entry.filePath);
    if (exists && !force) {
      filesSkipped.push(entry.filePath);
      continue;
    }
    await writeText(entry.filePath, entry.content);
    filesCreated.push(entry.filePath);
  }

  const packageResult = await upsertPackageJson({ packagePath, cwd, force, configFile });

  return {
    configPath,
    usersPath,
    filesCreated,
    filesSkipped,
    filesWritten: filesCreated,
    packagePath,
    packageCreated: packageResult.created,
    packageUpdated: packageResult.updated,
    packageUnchanged: !packageResult.created && !packageResult.updated,
    installHint: packageResult.installHint
  };
}

function buildDeployFiles(cwd) {
  const serviceName = sanitizeServiceName(path.basename(cwd) || "synthetic-api-service");

  return [
    {
      filePath: path.resolve(cwd, "Dockerfile"),
      content: [
        "FROM node:20-alpine",
        "",
        "WORKDIR /app",
        "",
        "COPY package.json ./",
        "RUN npm install --omit=dev",
        "",
        "COPY . .",
        "",
        "ENV NODE_ENV=production",
        "ENV PORT=8080",
        "",
        "EXPOSE 8080",
        "",
        "CMD [\"npm\", \"run\", \"start:cloud\"]",
        ""
      ].join("\n")
    },
    {
      filePath: path.resolve(cwd, ".dockerignore"),
      content: ["node_modules", "npm-debug.log", ".DS_Store", ".git", ".gitignore", ""].join("\n")
    },
    {
      filePath: path.resolve(cwd, "render.yaml"),
      content: [
        "services:",
        "  - type: web",
        `    name: ${serviceName}`,
        "    env: node",
        "    plan: free",
        "    buildCommand: npm install --omit=dev",
        "    startCommand: npm run start:cloud",
        "    envVars:",
        "      - key: NODE_VERSION",
        "        value: 20",
        ""
      ].join("\n")
    },
    {
      filePath: path.resolve(cwd, "railway.json"),
      content: [
        "{",
        "  \"$schema\": \"https://railway.app/railway.schema.json\",",
        "  \"build\": {",
        "    \"builder\": \"NIXPACKS\"",
        "  },",
        "  \"deploy\": {",
        "    \"startCommand\": \"npm run start:cloud\",",
        "    \"restartPolicyType\": \"ON_FAILURE\",",
        "    \"restartPolicyMaxRetries\": 10",
        "  }",
        "}",
        ""
      ].join("\n")
    },
    {
      filePath: path.resolve(cwd, "Procfile"),
      content: ["web: npm run start:cloud", ""].join("\n")
    }
  ];
}

async function upsertPackageJson({ packagePath, cwd, force, configFile }) {
  let pkg = await readJsonIfExists(packagePath);
  let created = false;
  const scriptConfig = normalizeScriptConfigPath(configFile);

  if (!pkg) {
    created = true;
    pkg = {
      name: sanitizePackageName(path.basename(cwd) || "synthetic-api-project"),
      version: "1.0.0",
      private: true
    };
  }

  let changed = false;
  pkg.scripts = pkg.scripts || {};

  changed = ensureField(pkg.scripts, "start", `synthetic-api dev --config ${scriptConfig} --port 4010`, force) || changed;
  changed = ensureField(pkg.scripts, "dev", `synthetic-api dev --config ${scriptConfig} --port 4010`, force) || changed;
  changed = ensureField(pkg.scripts, "validate", `synthetic-api validate --config ${scriptConfig}`, force) || changed;
  changed = ensureField(pkg.scripts, "start:cloud", `synthetic-api dev --config ${scriptConfig} --watch false`, force) || changed;
  changed = ensureField(pkg.scripts, "help", "synthetic-api --help", force) || changed;

  let installHint = false;
  if (pkg.name !== TOOL_PACKAGE_NAME) {
    pkg.dependencies = pkg.dependencies || {};
    if (force || !pkg.dependencies[TOOL_PACKAGE_NAME]) {
      pkg.dependencies[TOOL_PACKAGE_NAME] = TOOL_PACKAGE_VERSION;
      changed = true;
      installHint = true;
    }
  }

  if (changed || created) {
    await writeText(packagePath, formatJson(pkg));
  }

  return {
    created,
    updated: changed,
    installHint
  };
}

function ensureField(target, key, value, force) {
  if (force || !Object.hasOwn(target, key)) {
    target[key] = value;
    return true;
  }

  return false;
}

function normalizeScriptConfigPath(configFile) {
  if (!configFile || configFile === "synthetic-api.config.json") {
    return "./synthetic-api.config.json";
  }

  return configFile;
}

async function readJsonIfExists(filePath) {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }

    if (error instanceof SyntaxError) {
      throw new Error(`Invalid JSON in existing file: ${filePath}`);
    }

    throw error;
  }
}

function sanitizePackageName(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .slice(0, 214)
    || "synthetic-api-project";
}

function sanitizeServiceName(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    || "synthetic-api-service";
}

function formatJson(input) {
  return `${JSON.stringify(input, null, 2)}\n`;
}

async function writeText(filePath, content) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}

async function pathExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") {
      return false;
    }

    throw error;
  }
}
