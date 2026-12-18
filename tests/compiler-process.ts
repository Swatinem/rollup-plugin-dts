import * as assert from "assert";
import { execFileSync } from "child_process";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { loadNativeModules } from "../src/typescript/index.js";
import { createNativeBackend } from "../src/typescript/native.js";
import { Harness } from "./utils.js";

// With TypeScript 7.1+, the compiler runs in a separate process. If that process exits, e.g. because
// it crashed or was killed, the backend fails every later request with a clear error and never writes
// to the pipes of that process again: their file descriptors may already belong to files opened since.
// The test creates its own backend, so that killing its process leaves the process of the other
// tests running. Finding the process uses `pgrep`, so this only runs on POSIX systems.

const require = createRequire(import.meta.url);

function loadModules() {
  return loadNativeModules(require("@typescript/native").version, "@typescript/native")!;
}

function childProcesses() {
  try {
    return new Set(
      execFileSync("pgrep", ["-P", String(process.pid)], { encoding: "utf8" })
        .trim()
        .split("\n"),
    );
  } catch {
    // `pgrep` exits with 1 when there are none
    return new Set<string>();
  }
}

const input = path.resolve("tests/plugin-reuse-fixtures/a.ts");
const exited = /TypeScript compiler process exited unexpectedly\. Restart Rollup/;

export default (t: Harness) => {
  if (process.platform === "win32") {
    return;
  }

  t.test("compiler-process/exit", async () => {
    const backend = createNativeBackend(loadModules());

    const before = childProcesses();
    const program = backend.createProgram([input], {});
    const started = [...childProcesses()].filter((pid) => !before.has(pid));
    assert.strictEqual(started.length, 1);
    const sourceFile = program.getSourceFile(input);
    assert.ok(sourceFile);

    process.kill(Number(started[0]), "SIGKILL");
    // let Node.js handle the exit, which closes the file descriptors of the pipes for reuse
    await new Promise((resolve) => setTimeout(resolve, 100));

    // the emit is a request to the compiler process; source files and their names are cached
    assert.throws(() => program.emitDeclaration(sourceFile), exited);

    // releasing the program afterwards must not write to a file that reuses a file descriptor
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rollup-plugin-dts-")), "file");
    const fd = fs.openSync(file, "w+");
    try {
      program.dispose();
      backend.releaseCaches();
    } finally {
      fs.closeSync(fd);
    }
    assert.strictEqual(fs.readFileSync(file, "utf8"), "");
    fs.rmSync(path.dirname(file), { recursive: true });

    // later requests fail the same way, without starting a new process
    assert.throws(() => backend.createProgram([input], {}), exited);
    assert.throws(() => backend.parse(input, "export {};"), exited);
    assert.deepStrictEqual(
      [...childProcesses()].filter((pid) => !before.has(pid)),
      [],
    );
  });
};
