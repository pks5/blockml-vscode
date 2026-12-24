import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const BLOCKS_ROOT = join(ROOT, "blocks/org/blockml/bml/vscode");
const CLI = join(ROOT, "node_modules/@blockml/cli/dist/cli.js");

function walkBmlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      return walkBmlFiles(full);
    }
    return entry.name.endsWith(".bml") ? [full] : [];
  });
}

describe("VS Code BML library", () => {
  it("is the library declared in package.json", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(join(ROOT, pkg.blockml.library)).toBe(join(BLOCKS_ROOT, "Library.bml"));
  });

  it("validates without errors or warnings", () => {
    const output = execFileSync(process.execPath, [CLI, "validate"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(output).toMatch(/Validation succeeded\. .* 0 with errors, 0 warnings/);
  }, 60_000);

  it("references every documentation block from another block", () => {
    const files = walkBmlFiles(BLOCKS_ROOT);
    const docs = files
      .filter((file) => file.includes("/documentation/"))
      .map((file) => file.split("/").pop()!.replace(/\.bml$/, ""));
    for (const doc of docs) {
      const referencedBy = files.filter(
        (file) => !file.endsWith(`/${doc}.bml`) && readFileSync(file, "utf8").includes(`type="doc:${doc}"`),
      );
      expect(referencedBy.length, `doc:${doc} is referenced`).toBeGreaterThan(0);
    }
  });
});
