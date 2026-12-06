import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const CONTRACTS_DIR = path.resolve(process.cwd(), "src/contracts");
const FORBIDDEN_PATTERNS = [
  /\bpixi\.js\b/,
  /from\s+["']@pixi\//,
  /from\s+["']gsap["']/,
  /\bdocument\b/,
  /\bwindow\b/,
];

describe("src/contracts purity", () => {
  it("contains zero Pixi, GSAP, or DOM references", () => {
    const files = fs
      .readdirSync(CONTRACTS_DIR, { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile() && /\.(?:[cm]?ts|tsx)$/.test(file.name));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const filePath = path.join(file.parentPath, file.name);
      const content = fs.readFileSync(filePath, "utf8");
      for (const pattern of FORBIDDEN_PATTERNS) {
        expect(
          pattern.test(content),
          `${path.relative(CONTRACTS_DIR, filePath)} matched forbidden pattern ${pattern}`,
        ).toBe(false);
      }
    }
  });
});
