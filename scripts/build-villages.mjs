import { acquireCheckoutOperation } from "./checkout-operation.mjs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "./esbuild.mjs";
import { villagesDefinition, phoneDefinition } from "../packages/villages/package-definition.mjs";
import { letterFontSources } from "../packages/villages/letter-font-assets.mjs";
import { assertPackagePrivateImportBoundary } from "./package-engine-boundary.mjs";
import { createDeterministicZip } from "./deterministic-zip.mjs";
import { writeEnglishPackageLocale } from "./package-locales.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const phone = process.argv[2] === "--phone";
if (process.argv.length !== (phone ? 4 : 2)) throw Error("Usage: build-villages.mjs [--phone <Engine checkout>]");
const feature = phone ? phoneDefinition : villagesDefinition;
const operation = await acquireCheckoutOperation(root);
try {
  const packageRoot = join(root, "packages/villages");
  const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const boundary = await assertPackagePrivateImportBoundary({
    sourceRoot: join(packageRoot, "src"),
    boundaryPath: join(packageRoot, "engine-boundary.json"),
    displayName: "Villages",
    capabilityApi: villagesDefinition.capabilityApi,
  });
  const common = {
    absWorkingDir: root,
    bundle: true,
    format: "esm",
    minify: true,
    target: "es2020",
    metafile: true,
    alias: { "@marinara-engine/shared": join(root, "sources/package-shared.ts") },
  };
  const output = phone ? join(root, ".build-tmp/phone") : packageRoot;
  const server = await build({
    ...common,
    stdin: {
      contents: `export { activate, selfCheck } from ${JSON.stringify(`./${feature.serverImport}`)};`,
      resolveDir: packageRoot,
      sourcefile: "villages-server-entry.mjs",
    },
    platform: "node",
    target: "node22",
    outfile: join(output, feature.entrypoints.server),
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
    external: ["@huggingface/transformers", "onnxruntime-node", "onnxruntime-web", "sharp", "pino", "pino-pretty"],
  });
  const phoneInputs = [];
  if (phone) {
    const engine = resolve(process.argv[3]);
    const git = (...args) => execFileSync("git", args, { cwd: engine, encoding: "utf8" }).trim();
    if (
      git("rev-parse", "HEAD") !== boundary.builtAgainst.engineCommit ||
      git("status", "--porcelain", "--untracked-files=no")
    )
      throw Error("Use a clean Engine checkout at the revision in engine-boundary.json.");
    const { buildPackagePhoneServer } = await import(
      pathToFileURL(join(engine, "scripts/build-package-phone-server.mjs")).href
    );
    const codec = "packages/villages/src/server/adapters/engine/image-codec.phone.ts";
    phoneInputs.push(codec);
    const { text } = await buildPackagePhoneServer({
      absWorkingDir: root,
      entry: join(packageRoot, feature.serverImport),
      alias: { "@marinara-engine/shared": join(engine, "packages/shared/src/index.ts") },
      plugins: [
        {
          name: "villages-phone",
          setup(builder) {
            builder.onResolve({ filter: /\/image-codec\.js$/ }, () => ({ path: join(root, codec) }));
            // The worker has no installed JS modules. Bundle only the two public exports it needs.
            builder.onLoad({ filter: /[\\/]adapters[\\/]engine[\\/]image-style-profiles\.ts$/ }, ({ path }) => ({
              resolveDir: dirname(path),
              contents: `import { normalizeImageStyleProfileSettings, compileImagePrompt } from "@marinara-engine/shared";
              export async function loadEngineImageStyleSupport() { return {normalizeImageStyleProfileSettings,compileImagePrompt}; }`,
            }));
          },
        },
      ],
    });
    await writeFile(join(output, feature.entrypoints.phoneServer), text);
  }
  const client = await build({
    ...common,
    entryPoints: [join(packageRoot, feature.clientImport)],
    platform: "browser",
    outfile: join(output, feature.entrypoints.client),
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": '"production"',
      VILLAGES_REPORT_VERSION: JSON.stringify(feature.version),
      VILLAGES_REPORT_SERVER_BUILD: JSON.stringify(
        sha256(await readFile(join(output, feature.entrypoints.server))).slice(0, 16),
      ),
    },
  });
  if (
    Object.keys(server.metafile.inputs).some((input) =>
      /services\/(?:decision\/|storage\/(?:connections|app-settings)\.storage\.)/.test(input),
    )
  ) {
    throw new Error("Private Engine Decisions implementations cannot be bundled.");
  }
  const agents = [
    {
      id: feature.id,
      name: feature.name,
      author: "Pasta Devs",
      phase: "pre_generation",
      enabledByDefault: false,
      category: "misc",
      defaultPromptTemplate: "",
      execution: "feature",
      ...feature.agent,
    },
  ];
  await writeFile(join(output, feature.entrypoints.agents), `${JSON.stringify(agents, null, 2)}\n`);
  const payloads = await Promise.all(
    [...Object.values(feature.entrypoints), ...(feature.assetPaths ?? [])].map(async (path) => {
      if (
        path.startsWith("/") ||
        path.includes("\\") ||
        path.split("/").some((part) => !part || part === "." || part === "..")
      )
        throw new Error(`Unsafe package path: ${path}`);
      const sources = letterFontSources[path];
      if (!sources)
        return {
          name: path,
          data: await readFile(join(Object.values(feature.entrypoints).includes(path) ? output : packageRoot, path)),
        };
      const faces = await Promise.all(
        sources.map(async (source) => [
          source.split("/").at(-1),
          (await readFile(join(packageRoot, source))).toString("base64"),
        ]),
      );
      const data = Buffer.from(JSON.stringify(Object.fromEntries(faces)));
      await mkdir(dirname(join(output, path)), { recursive: true });
      await writeFile(join(output, path), data);
      return { name: path, data };
    }),
  );
  const manifest = {
    schemaVersion: 2,
    capabilityApi: feature.capabilityApi,
    builtAgainst: boundary.builtAgainst,
    id: feature.id,
    name: feature.name,
    version: feature.version,
    description: feature.description,
    engine: { min: feature.minEngineVersion, maxExclusive: feature.maxEngineExclusive },
    kind: feature.kind,
    entrypoints: feature.entrypoints,
    ...(feature.contributions ? { contributions: feature.contributions } : {}),
    files: payloads.map(({ name, data }) => ({ path: name, sha256: sha256(data), bytes: data.byteLength })),
    permissions: feature.permissions,
    restartRequired: true,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(join(output, "manifest.json"), manifestBytes);
  if (!phone) await writeEnglishPackageLocale(packageRoot, manifest, agents);
  await mkdir(join(root, "artifacts"), { recursive: true });
  const archive = createDeterministicZip([{ name: "manifest.json", data: manifestBytes }, ...payloads]);
  const archivePath = join(root, "artifacts", `villages-${feature.version}${phone ? "-phone" : ""}.zip`);
  await writeFile(archivePath, archive);
  await mkdir(join(root, ".build-tmp"), { recursive: true });
  const inputPaths = [
    ...new Set([
      ...Object.keys(server.metafile.inputs),
      ...phoneInputs,
      ...Object.keys(client.metafile.inputs),
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "packages/villages/package-definition.mjs",
      "packages/villages/letter-font-assets.mjs",
      "packages/villages/engine-boundary.json",
      "scripts/build-villages.mjs",
      "scripts/esbuild.mjs",
      "scripts/deterministic-zip.mjs",
      "scripts/package-engine-boundary.mjs",
      "scripts/package-locales.mjs",
      ...(feature.assetPaths ?? []).flatMap((p) =>
        (letterFontSources[p] ?? [p]).map((source) => `packages/villages/${source}`),
      ),
    ]),
  ]
    .filter((p) => !p.includes("node_modules/") && !p.startsWith("<") && !p.endsWith("villages-server-entry.mjs"))
    .sort();
  const inputs = await Promise.all(
    inputPaths.map(async (path) => ({ path, sha256: sha256(await readFile(join(root, path))) })),
  );
  const sourceDigest = sha256(JSON.stringify(inputs));
  const archiveSha256 = sha256(archive);
  const retainedDirectory = join(root, "artifacts", feature.version, sourceDigest);
  await mkdir(retainedDirectory, { recursive: true });
  const retainedArchivePath = join(retainedDirectory, `${archiveSha256}.zip`);
  try {
    await writeFile(retainedArchivePath, archive, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST" || sha256(await readFile(retainedArchivePath)) !== archiveSha256) throw error;
  }
  const receipt = {
    version: feature.version,
    sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    sourceDigest,
    archivePath,
    retainedArchivePath,
    sha256: archiveSha256,
    inputs,
    serverInputs: Object.keys(server.metafile.inputs).sort(),
    clientInputs: Object.keys(client.metafile.inputs).sort(),
  };
  await writeFile(join(retainedDirectory, `${archiveSha256}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
  await writeFile(
    join(root, phone ? ".build-tmp/phone/package-build.json" : ".build-tmp/package-build.json"),
    `${JSON.stringify(receipt, null, 2)}\n`,
  );
  console.log(`Built Villages ${feature.version}; archive SHA-256 ${sha256(archive)}`);
} finally {
  await operation.release();
}
