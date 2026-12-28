const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const packageRoot = path.resolve(__dirname, "../..");
const packagePath = (name) => {
  const sibling = path.resolve(__dirname, "../../..", name);
  return fs.existsSync(sibling) ? sibling : name;
};

describe("language-ipython package", () => {
  beforeEach(async () => {
    await lumine.packages.activatePackage(packagePath("language-python"));
    await lumine.packages.activatePackage("language-ipython");
  });

  it("owns .ipy files with a Tree-sitter grammar", () => {
    const grammar = lumine.grammars.selectGrammar("analysis.ipy", "");
    assert.equal(grammar.name, "IPython");
    assert.equal(grammar.scopeName, "source.python.ipy");
    assert.equal(grammar.constructor.name, "TreeSitterGrammar");
  });

  it("inherits Python style overrides and does not duplicate snippets", async () => {
    assert.equal(fs.existsSync(path.join(packageRoot, "snippets")), false);
    const options = { scopeSelector: ".source.python" };
    const editor = await lumine.workspace.open("analysis.ipy");
    try {
      await editor.whenGrammarSettled();
      lumine.config.set("editor.tabLength", 7, options);
      assert.equal(
        lumine.config.get("editor.tabLength", { scope: editor.getRootScopeDescriptor() }),
        7,
      );
    } finally {
      lumine.config.unset("editor.tabLength", options);
      editor.destroy();
    }
  });

  it("inherits scoped Python settings", async () => {
    const editor = await lumine.workspace.open("analysis.ipy");
    await editor.getBuffer().getLanguageMode().ready;

    assert.equal(editor.getGrammar().scopeName, "source.python.ipy");
    assert.equal(
      lumine.config.get("editor.tabLength", { scope: editor.getRootScopeDescriptor() }),
      4,
    );
    editor.destroy();
  });

  it("inherits scoped Python snippets", async () => {
    const { mainModule } = await lumine.packages.activatePackage(packagePath("snippets"));
    await mainModule.waitForSnippetsLoaded();
    const snippets = mainModule.provideSnippets().snippetsForScopes([".source.python.ipy"]);

    assert.equal(snippets.im.prefix, "im");
    assert.ok(snippets.im.body.includes("import"));
  });

  it("updates static title annotations when target grammars deactivate and reactivate", async () => {
    await lumine.packages.activatePackage(packagePath("language-hyperlink"));
    await lumine.packages.activatePackage(packagePath("language-todo"));
    const editor = await lumine.workspace.open("annotations.ipy");
    try {
      editor.setText(
        "# %% TODO https://example.com/title\nvalue = 1\n# %% ordinary title\nother = 2\n",
      );
      const annotations = async () => {
        await editor.whenGrammarSettled();
        const layers = await editor.analyzeSyntax(
          require.resolve("../helpers/content-edit-inspection"),
          "layers",
        );
        return layers
          .map((layer) => layer.scopeName)
          .filter((scope) => scope === "text.hyperlink" || scope === "text.todo")
          .sort();
      };
      assert.deepEqual(await annotations(), ["text.hyperlink", "text.todo"]);
      for (const name of ["language-hyperlink", "language-todo"]) {
        await lumine.packages.deactivatePackage(name);
      }
      assert.deepEqual(await annotations(), []);
      for (const name of ["language-hyperlink", "language-todo"]) {
        await lumine.packages.activatePackage(packagePath(name));
      }
      assert.deepEqual(await annotations(), ["text.hyperlink", "text.todo"]);
    } finally {
      editor.destroy();
    }
  });
});
