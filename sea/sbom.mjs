// Writes the SBOM of what the executable holds: of the list `npm sbom` makes of the production
// dependencies, the packages with bytes in the bundle, read from the metafile of esbuild. npm names a
// component by name and version, so both come from the package.json of each bundled directory.
// Usage: node sea/sbom.mjs <sbom of npm> <metafile of esbuild> <target>
import { readFileSync, writeFileSync } from "node:fs";

const json = (path) => JSON.parse(readFileSync(path, "utf8"));

/** the package directories, such as `node_modules/@scope/name`, that have bytes in an output of the bundle */
export function bundledPackages(metafile) {
  const directories = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
      const directory = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
      if (directory !== undefined && bytesInOutput > 0) directories.add(directory);
    }
  }
  return directories;
}

export function bundledOnly(sbom, metafile, manifestOf = (directory) => json(`${directory}/package.json`)) {
  const bundled = new Map(
    [...bundledPackages(metafile)].map((directory) => {
      const { name, version } = manifestOf(directory);
      return [directory, `${name}@${version}`];
    })
  );
  const wanted = new Set(bundled.values());
  const components = (sbom.components ?? []).filter((component) => wanted.has(component["bom-ref"]));
  const listed = new Set(components.map((component) => component["bom-ref"]));
  const missing = [...bundled].filter(([, reference]) => !listed.has(reference)).map(([directory]) => directory);
  if (missing.length > 0) throw new Error(`the SBOM of npm lacks bundled packages: ${missing.join(", ")}`);
  const references = new Set([sbom.metadata?.component?.["bom-ref"], ...listed]);
  const dependencies = (sbom.dependencies ?? [])
    .filter(({ ref }) => references.has(ref))
    .map((entry) => ({ ...entry, dependsOn: (entry.dependsOn ?? []).filter((ref) => references.has(ref)) }));
  return { ...sbom, components, dependencies };
}

if (process.argv[1] === import.meta.filename) {
  const [source, metafile, target] = process.argv.slice(2);
  writeFileSync(target, `${JSON.stringify(bundledOnly(json(source), json(metafile)), null, 2)}\n`);
}
