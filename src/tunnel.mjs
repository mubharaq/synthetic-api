import { spawn, spawnSync } from "node:child_process";

export async function startTunnel({ port = 4010, provider = "auto" }) {
  const normalized = resolveProvider(provider);

  if (!normalized) {
    throw new Error("No supported tunnel client found. Install cloudflared or ngrok.");
  }

  const { command, args } = buildCommand(normalized, port);

  console.log(`Starting ${normalized} tunnel for http://localhost:${port}`);
  const child = spawn(command, args, {
    stdio: "inherit"
  });

  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${normalized} exited with code ${code}.`));
      }
    });
  });
}

function resolveProvider(provider) {
  if (provider === "cloudflared") {
    return hasBinary("cloudflared") ? "cloudflared" : null;
  }

  if (provider === "ngrok") {
    return hasBinary("ngrok") ? "ngrok" : null;
  }

  if (hasBinary("cloudflared")) {
    return "cloudflared";
  }

  if (hasBinary("ngrok")) {
    return "ngrok";
  }

  return null;
}

function buildCommand(provider, port) {
  if (provider === "cloudflared") {
    return {
      command: "cloudflared",
      args: ["tunnel", "--url", `http://localhost:${port}`]
    };
  }

  return {
    command: "ngrok",
    args: ["http", String(port)]
  };
}

function hasBinary(binary) {
  const result = spawnSync("which", [binary], { stdio: "ignore" });
  return result.status === 0;
}
