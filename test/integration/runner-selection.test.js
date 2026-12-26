const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("ipython interpreter selection", () => {
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-ipython");
  });
  it("selects real direct and env interpreters", () => {
    for (const runner of ["ipython", "ipython3", "ipython.exe"]) {
      for (const source of [
        "#!/usr/bin/" + runner,
        "#!/usr/bin/env " + runner,
        "#!/usr/bin/env.exe -S " + runner + " --version",
        "#!C:\\bin\\" + runner,
      ]) {
        assert.equal(
          lumine.grammars.selectGrammar("extensionless", source).scopeName,
          "source.python.ipy",
          source,
        );
      }
    }
  });
  it("rejects runner names appearing only in wrappers or arguments", () => {
    const runner = "ipython";
    for (const source of [
      "#!/usr/bin/" + runner + "-wrapper",
      "#!/usr/bin/env " + runner + "-wrapper",
      "#!/bin/sh -c 'echo " + runner + "'",
      "#!/usr/bin/env printf " + runner,
      "#!/usr/bin/other /tmp/" + runner,
    ]) {
      assert.notEqual(
        lumine.grammars.selectGrammar("extensionless", source).scopeName,
        "source.python.ipy",
        source,
      );
    }
  });
  it("honors an explicit user file association", () => {
    try {
      lumine.config.set("core.customFileTypes", { "source.python.ipy": ["custom-recheck"] });
      assert.equal(
        lumine.grammars.selectGrammar("script.custom-recheck", "#!/usr/bin/other").scopeName,
        "source.python.ipy",
      );
    } finally {
      lumine.config.unset("core.customFileTypes");
    }
  });
});
