# Pinned Engine public declarations

The public declaration closure comes from Marinara Engine **2.5.4**, Capability API **1.878**, at staging revision `2136be54ce56f9ebd5c3bc861fd137835313e228`. Source: https://github.com/Pasta-Devs/Marinara-Engine. Upstream AGPL-3.0 licensing is retained. Ordinary builds never refresh these files. The pin describes the host used for development. The manifest declares the minimum API for each build.

`sources/package-shared.ts` declares the public roots. The generator follows their public dependencies, including Scene origin types, into one closure. `pin.json` records exact upstream declaration input hashes, retained symbols and output hashes. There are no separately maintained supplemental declarations or private runtime dependencies.

To reproduce, export that exact Engine tree, install its frozen dependencies, and emit public declarations with its pinned TypeScript 6.0.3 (run from the exported Engine root):

```sh
node node_modules/typescript/bin/tsc --ignoreConfig --declaration --emitDeclarationOnly --skipLibCheck --target ESNext --module ESNext --moduleResolution Bundler --rootDir packages/shared/src --outDir <full-declaration-directory> packages/shared/src/types/capability-runtime.ts packages/shared/src/types/scene.ts
```

Then run from the Villages root:

```sh
node scripts/engine-public-declarations.mjs --refresh --from <full-declaration-directory> --revision 2136be54ce56f9ebd5c3bc861fd137835313e228 --engine-version 2.5.4 --capability-api 1.878
node scripts/engine-public-declarations.mjs --check --from <full-declaration-directory>
corepack npm run check:engine-types
```

No generated declarations are patched by hand. `privileged-access.json` records the legacy key from the host API client and the English refusal hint from the host locale with separate file hashes.

