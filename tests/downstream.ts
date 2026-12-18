import * as assert from "assert";
import { assertDownstream } from "./downstream-helpers.js";
import { createBundle, isFixtureSupported, isTsVersionAtLeast, loadFixtureMeta, withInput } from "./fixture-helpers.js";
import { forEachFixture, Harness } from "./utils.js";

// Downstream consumer tests use --module NodeNext which requires TS 4.7+
const supportsNodeNext = isTsVersionAtLeast("4.7");

export default (t: Harness) => {
  forEachFixture("testcases", (name, dir) => {
    t.test(`downstream/${name}`, async (bless) => {
      const meta = await loadFixtureMeta(dir);

      if (!meta.downstream?.length || meta.skip) {
        return;
      }

      if (!isFixtureSupported(meta) || !supportsNodeNext) {
        return;
      }

      const { output, warnings } = await createBundle(meta.options, { ...meta.rollupOptions, input: withInput(dir, meta.rollupOptions) });
      if (meta.expectedWarnings) {
        assert.deepStrictEqual([...warnings].sort(), [...meta.expectedWarnings].sort());
      }
      await assertDownstream(dir, output, meta.downstream, bless);
    });
  });
};
