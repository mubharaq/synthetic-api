import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { initializeProject } from "../src/init.mjs";

test("initializeProject scaffolds deploy-ready files", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "synthetic-api-init-"));

  try {
    const result = await initializeProject({ cwd });

    const expectedFiles = [
      path.resolve(cwd, "synthetic-api.config.json"),
      path.resolve(cwd, "fixtures/users.json"),
      path.resolve(cwd, "Dockerfile"),
      path.resolve(cwd, ".dockerignore"),
      path.resolve(cwd, "render.yaml"),
      path.resolve(cwd, "railway.json"),
      path.resolve(cwd, "Procfile")
    ];

    expectedFiles.forEach((entry) => {
      assert.equal(result.filesCreated.includes(entry), true);
    });
    assert.equal(result.filesSkipped.length, 0);

    const packagePath = path.resolve(cwd, "package.json");
    const pkg = JSON.parse(await readFile(packagePath, "utf8"));

    assert.equal(typeof pkg.scripts.start, "string");
    assert.equal(typeof pkg.scripts["start:cloud"], "string");
    assert.equal(typeof pkg.scripts.validate, "string");
    assert.equal(typeof pkg.dependencies["synthetic-api"], "string");
    assert.equal(pkg.dependencies["synthetic-api"].startsWith("^"), true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("initializeProject preserves existing scripts unless force is enabled", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "synthetic-api-init-existing-"));

  try {
    const packagePath = path.resolve(cwd, "package.json");
    await writeFile(
      packagePath,
      JSON.stringify(
        {
          name: "my-frontend-app",
          private: true,
          scripts: {
            start: "vite preview"
          }
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );

    await initializeProject({ cwd });

    const pkg = JSON.parse(await readFile(packagePath, "utf8"));
    assert.equal(pkg.scripts.start, "vite preview");
    assert.equal(pkg.scripts.dev, "synthetic-api dev --config ./synthetic-api.config.json --port 4010");
    assert.equal(typeof pkg.dependencies["synthetic-api"], "string");
    assert.equal(pkg.dependencies["synthetic-api"].startsWith("^"), true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("initializeProject uses custom config path in scripts", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "synthetic-api-init-config-"));

  try {
    await initializeProject({ cwd, configFile: "./mocks/api.json" });

    const pkg = JSON.parse(await readFile(path.resolve(cwd, "package.json"), "utf8"));
    assert.equal(pkg.scripts.dev, "synthetic-api dev --config ./mocks/api.json --port 4010");
    assert.equal(pkg.scripts.validate, "synthetic-api validate --config ./mocks/api.json");
    assert.equal(pkg.scripts["start:cloud"], "synthetic-api dev --config ./mocks/api.json --watch false");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("initializeProject skips existing files instead of failing", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "synthetic-api-init-skip-"));

  try {
    const first = await initializeProject({ cwd });
    const second = await initializeProject({ cwd });

    assert.equal(first.filesCreated.length > 0, true);
    assert.equal(second.filesCreated.length, 0);
    assert.equal(second.filesSkipped.length >= 7, true);
    assert.equal(second.packageUnchanged, true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
