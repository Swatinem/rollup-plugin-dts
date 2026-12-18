// Loads the TypeScript compiler API of the user's `typescript` package, and selects the backend
// for it:
//
// - TypeScript 4.5 - 6.x: the classic API (classic.ts)
// - TypeScript 7.1+: the new API in `typescript/ast`, `typescript/sync`, ... (native.ts)
// - TypeScript 7.0 only ships an unstable preview of the new API, which the plugin does not use, so
//   it needs the `@typescript/typescript6` compatibility package, which provides the classic API of
//   TypeScript 6.0
//
// `require` is used instead of static imports so that the API can be selected, and a missing or
// API-less `typescript` package detected, at runtime.
import { createRequire } from "node:module";
import type ts6 from "@typescript/typescript6";
import type { Backend } from "./backend.js";
import { createClassicBackend } from "./classic.js";
import { createNativeBackend, type NativeModules } from "./native.js";

export type * from "./backend.js";

const require = createRequire(import.meta.url);

/** Thrown when the installed TypeScript is too new for this plugin, which no fallback can fix */
class UnsupportedVersionError extends Error {}

/**
 * Loads the TypeScript 7.1+ compiler API of `packageName`. Returns `undefined` for TypeScript 7.0,
 * which only ships an unstable preview of its API under other entry points.
 */
export function loadNativeModules(version: string, packageName = "typescript"): NativeModules | undefined {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major === 7 && minor < 1) {
    return undefined;
  }
  const load = (entryPoint: string) => {
    try {
      return require(`${packageName}/${entryPoint}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_PACKAGE_PATH_NOT_EXPORTED") {
        throw new UnsupportedVersionError(
          `rollup-plugin-dts does not support typescript@${version}: it does not provide \`typescript/${entryPoint}\`.`,
          { cause: error },
        );
      }
      throw error;
    }
  };
  return { version, ast: load("ast"), sync: load("sync"), fs: load("fs") };
}

function loadBackend(): Backend {
  let typescript: Partial<typeof ts6> | undefined;
  try {
    typescript = require("typescript");
  } catch {
    // not installed
  }
  if (typescript && typeof typescript.createProgram === "function") {
    return createClassicBackend(typescript as typeof ts6);
  }

  // the new API is ESM-only, so loading it needs a Node.js version that can
  // `require` ES modules (20.19+ or 22.12+)
  let nativeModules: NativeModules | undefined;
  let nativeError: unknown;
  if (typescript) {
    try {
      nativeModules = loadNativeModules(typescript.version!);
    } catch (error) {
      if (error instanceof UnsupportedVersionError) {
        throw error;
      }
      nativeError = error;
    }
  }
  if (nativeModules) {
    return createNativeBackend(nativeModules);
  }

  let fallback: typeof ts6 | undefined;
  try {
    fallback = require("@typescript/typescript6");
  } catch {
    // not installed
  }
  if (fallback) {
    return createClassicBackend(fallback);
  }

  if (nativeError) {
    throw new Error(
      `rollup-plugin-dts failed to load the compiler API of the installed typescript@${typescript!.version}. ` +
        "Loading it requires Node.js 20.19+ or 22.12+. Alternatively, install the `@typescript/typescript6` compatibility package:\n" +
        "  npm install -D @typescript/typescript6",
      { cause: nativeError },
    );
  }
  if (typescript) {
    throw new Error(
      `rollup-plugin-dts requires the TypeScript compiler API. The installed typescript@${typescript.version} does not provide it, ` +
        "and the `@typescript/typescript6` fallback is not installed.\n" +
        "TypeScript 7.0 only ships an unstable preview of its compiler API, so please upgrade to TypeScript 7.1+, or additionally install the compatibility package:\n" +
        "  npm install -D @typescript/typescript6",
    );
  }
  throw new Error(
    "rollup-plugin-dts requires the TypeScript compiler API, but the `typescript` package could not be loaded.\n" +
      "Please install typescript 4.5 - 6.x or 7.1+, or typescript 7.0 together with the `@typescript/typescript6` compatibility package:\n" +
      "  npm install -D typescript",
  );
}

export const backend = loadBackend();

export const ast = backend.ast;
