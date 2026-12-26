const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("ipython modeline selection", () => {
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-ipython");
  });
  it("selects exact Vim aliases", () => {
    for (const field of ["ft", "filetype", "syntax"]) {
      const source = "# vim: set " + field + "=" + "ipython" + ":";
      assert.equal(
        lumine.grammars.selectGrammar("extensionless", source).scopeName,
        "source.python.ipy",
        source,
      );
    }
  });
  it("rejects aliases that only start with the language name", () => {
    for (const field of ["ft", "filetype", "syntax"])
      for (const suffix of ["ish", "_extra", "-extra", ".extra"]) {
        const source = "# vim: set " + field + "=" + "ipython" + suffix + ":";
        assert.notEqual(
          lumine.grammars.selectGrammar("extensionless", source).scopeName,
          "source.python.ipy",
          source,
        );
      }
  });
});
