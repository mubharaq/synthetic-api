import path from "node:path";
import { loadConfig } from "./config.mjs";
import { validateConfig } from "./validate.mjs";
import { startServer } from "./server.mjs";
import { initializeProject } from "./init.mjs";
import { startTunnel } from "./tunnel.mjs";

export async function runCli(argv) {
  const args = argv.slice(2);
  const command = args[0];

  switch (command) {
    case "init":
      await commandInit(args.slice(1));
      return;
    case "dev":
      await commandDev(args.slice(1));
      return;
    case "validate":
      await commandValidate(args.slice(1));
      return;
    case "tunnel":
      await commandTunnel(args.slice(1));
      return;
    case "help":
    case "--help":
    case "-h":
    case undefined:
      printHelp();
      return;
    default:
      throw new Error(`Unknown command '${command}'. Run 'synthetic-api help'.`);
  }
}

async function commandInit(args) {
  const parsed = parseArgs(args);
  const force = Boolean(parsed.flags.force);
  const configFile = typeof parsed.flags.config === "string" ? parsed.flags.config : "synthetic-api.config.json";
  const result = await initializeProject({
    cwd: process.cwd(),
    force,
    configFile
  });

  result.filesCreated.forEach((filePath) => {
    console.log(`Created: ${filePath}`);
  });

  result.filesSkipped.forEach((filePath) => {
    console.log(`Skipped: ${filePath}`);
  });

  if (result.packageCreated) {
    console.log(`Created: ${result.packagePath}`);
  } else if (result.packageUpdated) {
    console.log(`Updated: ${result.packagePath}`);
  } else {
    console.log(`Unchanged: ${result.packagePath}`);
  }

  if (result.installHint) {
    console.log("Next step: run npm install to install synthetic-api dependency.");
  }
}

async function commandDev(args) {
  const parsed = parseArgs(args);
  const port = parseInteger(parsed.flags.port, parseInteger(process.env.PORT, 4010));
  const configPath = resolveConfigPath(parsed.flags.config);
  await startServer({
    configPath,
    port,
    watchConfig: parsed.flags.watch !== "false"
  });
}

async function commandValidate(args) {
  const parsed = parseArgs(args);
  const configPath = resolveConfigPath(parsed.flags.config);
  const { config } = await loadConfig(configPath);
  const errors = validateConfig(config);

  if (errors.length > 0) {
    console.log("Config invalid:\n");
    errors.forEach((entry) => console.log(`- ${entry}`));
    process.exitCode = 1;
    return;
  }

  console.log(`Config valid: ${path.resolve(configPath)}`);
}

async function commandTunnel(args) {
  const parsed = parseArgs(args);
  const port = parseInteger(parsed.flags.port, 4010);
  const provider = typeof parsed.flags.provider === "string" ? parsed.flags.provider : "auto";
  await startTunnel({
    port,
    provider
  });
}

function resolveConfigPath(value) {
  if (typeof value === "string" && value.trim() !== "") {
    return value;
  }

  return "synthetic-api.config.json";
}

function parseInteger(value, fallback) {
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isInteger(parsed)) {
      return parsed;
    }
  }

  return fallback;
}

function parseArgs(args) {
  const result = {
    positional: [],
    flags: {}
  };

  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];

    if (!token.startsWith("--")) {
      result.positional.push(token);
      continue;
    }

    const key = token.slice(2);
    const next = args[index + 1];

    if (!next || next.startsWith("--")) {
      result.flags[key] = true;
      continue;
    }

    result.flags[key] = next;
    index += 1;
  }

  return result;
}

function printHelp() {
  const lines = [
    "synthetic-api - declarative mock API server",
    "",
    "Usage:",
    "  synthetic-api init [--config synthetic-api.config.json] [--force]",
    "  synthetic-api dev [--config synthetic-api.config.json] [--port 4010] [--watch true|false]",
    "  synthetic-api validate [--config synthetic-api.config.json]",
    "  synthetic-api tunnel [--port 4010] [--provider auto|cloudflared|ngrok]",
    "",
    "Notes:",
    "  - Define routes declaratively in a JSON config file.",
    "  - 'init' scaffolds config, fixtures, package scripts, and cloud deploy files.",
    "  - 'init' skips existing files by default; use --force to overwrite.",
    "  - 'dev' hot-reloads config changes by default.",
    "  - Port resolution: --port > PORT env var > 4010."
  ];

  console.log(lines.join("\n"));
}
