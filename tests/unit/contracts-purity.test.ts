import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

const CONTRACTS_DIR = path.resolve(process.cwd(), "src/contracts");
const FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /["']pixi\.js(?:\/[^"']*)?["']/,
  /["']@pixi\/[^"']+["']/,
  /["']gsap(?:\/[^"']*)?["']/,
  /\bdocument\b/,
  /\bwindow\b/,
  /\bnavigator\b/,
  /\bHTMLElement\b/,
  /\brequestAnimationFrame\b/,
];

function collectTypeScriptFiles(rootDir: string): string[] {
  const entries = fs.readdirSync(rootDir, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile() && /\.(?:[cm]?ts|tsx)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

function findPurityViolations(content: string): RegExp[] {
  return FORBIDDEN_PATTERNS.filter((pattern) => pattern.test(content));
}

describe("src/contracts purity", () => {
  it("contains zero Pixi, GSAP, or DOM references (including nested files)", () => {
    const files = collectTypeScriptFiles(CONTRACTS_DIR);
    expect(files.length).toBeGreaterThan(0);

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, "utf8");
      const violations = findPurityViolations(content);
      expect(
        violations,
        `${path.relative(CONTRACTS_DIR, filePath)} matched forbidden pattern(s): ${violations.join(", ")}`,
      ).toEqual([]);
    }
  });

  it("flags deliberate Pixi, GSAP, and DOM references in fixture strings", () => {
    const badFixtures = [
      'import { Application } from "pixi.js";',
      'import "pixi.js/browser";',
      'import "@pixi/sound";',
      'import { gsap } from "gsap/all";',
      "export const d = document.body;",
      "export const w = window.innerWidth;",
      "export const ua = navigator.userAgent;",
      "export type El = HTMLElement;",
      "requestAnimationFrame(() => {});",
    ];

    for (const fixture of badFixtures) {
      expect(findPurityViolations(fixture).length).toBeGreaterThan(0);
    }
  });

  it("scans nested subdirectories for forbidden imports", () => {
    const tempRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "contracts-purity-"),
    );
    try {
      const nestedDir = path.join(tempRoot, "nested", "deep");
      fs.mkdirSync(nestedDir, { recursive: true });
      const nestedFile = path.join(nestedDir, "bad.ts");
      fs.writeFileSync(nestedFile, 'import "@pixi/ui";\n', "utf8");

      const files = collectTypeScriptFiles(tempRoot);
      expect(files).toEqual([nestedFile]);
      expect(
        findPurityViolations(fs.readFileSync(files[0], "utf8")).length,
      ).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
