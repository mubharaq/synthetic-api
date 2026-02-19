import { readFile } from "node:fs/promises";
import path from "node:path";

export async function loadConfig(configPath) {
  const absolutePath = path.resolve(configPath);
  const rawText = await readFile(absolutePath, "utf8");
  const config = JSON.parse(rawText);

  return {
    config,
    configPath: absolutePath,
    configDir: path.dirname(absolutePath)
  };
}
