// sea/sbom.mjs, which the image build runs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

type Sbom = { components: { "bom-ref": string }[]; dependencies: { ref: string; dependsOn: string[] }[] };
const { bundledOnly } = createRequire(import.meta.url)("../sea/sbom.mjs") as {
  bundledOnly: (sbom: unknown, metafile: unknown, manifestOf: (directory: string) => { name: string; version: string }) => Sbom;
};

// as npm writes it: a component carries name and version, and no path
const component = (ref: string) => ({ "bom-ref": ref });
const sbom = {
  metadata: { component: component("app@1.0.0") },
  components: ["used@2.0.0", "used@1.0.0", "@scope/nested@3.0.0", "shaken@1.0.0", "unused@1.0.0"].map(component),
  dependencies: [
    { ref: "app@1.0.0", dependsOn: ["used@2.0.0", "unused@1.0.0"] },
    { ref: "used@2.0.0", dependsOn: ["@scope/nested@3.0.0", "shaken@1.0.0"] },
    { ref: "unused@1.0.0", dependsOn: ["used@1.0.0"] }
  ]
};
const manifests: Record<string, { name: string; version: string }> = {
  "node_modules/used": { name: "used", version: "2.0.0" },
  "node_modules/used/node_modules/@scope/nested": { name: "@scope/nested", version: "3.0.0" }
};
const manifestOf = (directory: string) => manifests[directory]!;
const metafile = {
  outputs: {
    "dist/bundle.mjs": {
      inputs: {
        "src/main.ts": { bytesInOutput: 10 },
        "node_modules/used/index.js": { bytesInOutput: 20 },
        "node_modules/used/node_modules/@scope/nested/dist/a.js": { bytesInOutput: 5 },
        "node_modules/shaken/index.js": { bytesInOutput: 0 }
      }
    }
  }
};

test("sbom: it lists the packages with bytes in the bundle in their bundled version, and no other", () => {
  const result = bundledOnly(sbom, metafile, manifestOf);
  assert.deepEqual(result.components.map((entry) => entry["bom-ref"]), ["used@2.0.0", "@scope/nested@3.0.0"]);
  assert.deepEqual(result.dependencies, [
    { ref: "app@1.0.0", dependsOn: ["used@2.0.0"] },
    { ref: "used@2.0.0", dependsOn: ["@scope/nested@3.0.0"] }
  ]);
});

test("sbom: a bundled package that npm does not list ends the build", () => {
  assert.throws(() => bundledOnly({ ...sbom, components: [] }, metafile, manifestOf), /lacks bundled packages: node_modules\/used/);
});
