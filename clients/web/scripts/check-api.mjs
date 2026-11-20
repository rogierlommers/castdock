import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = resolve(process.cwd(), process.argv[2] ?? "../../api/openapi.yaml");
const generatedPath = resolve(webRoot, "src/api/generated.ts");
const cliPath = resolve(webRoot, "node_modules/openapi-typescript/bin/cli.js");
const temporaryDirectory = await mkdtemp(resolve(tmpdir(), "castdock-openapi-"));
const temporaryOutput = resolve(temporaryDirectory, "generated.ts");

try {
  const generation = spawnSync(
    process.execPath,
    [cliPath, schemaPath, "--output", temporaryOutput],
    { cwd: webRoot, encoding: "utf8" },
  );

  if (generation.status !== 0) {
    process.stderr.write(generation.stderr || generation.stdout);
    process.exitCode = generation.status ?? 1;
  } else {
    const [expected, actual] = await Promise.all([
      readFile(temporaryOutput, "utf8"),
      readFile(generatedPath, "utf8"),
    ]);

    if (expected !== actual) {
      console.error(
        "Generated API types are stale. Run `npm run generate:api` and commit src/api/generated.ts.",
      );
      process.exitCode = 1;
    } else {
      console.log("Generated API types match the OpenAPI contract.");
    }
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
