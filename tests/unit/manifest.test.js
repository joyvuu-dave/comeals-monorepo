import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("web app manifest", () => {
  it("allows the app to turn with the device", () => {
    const manifestPath = path.join(
      __dirname,
      "..",
      "..",
      "public",
      "manifest.json",
    );
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    expect(manifest.orientation).toBe("any");
  });
});
