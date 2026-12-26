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
      const mode = editor.getBuffer().getLanguageMode();
      await mode.ready;
      await mode.atGrammarSettlement();
      const annotations = () =>
        mode
          .getAllInjectionLayers()
          .filter((layer) => ["text.hyperlink", "text.todo"].includes(layer.grammar.scopeName));
      assert.equal(annotations().length, 2);
      for (const name of ["language-hyperlink", "language-todo"]) {
        await lumine.packages.deactivatePackage(name);
      }
      await mode.atGrammarSettlement();
      assert.equal(annotations().length, 0);
      for (const name of ["language-hyperlink", "language-todo"]) {
        await lumine.packages.activatePackage(packagePath(name));
      }
      await mode.atGrammarSettlement();
      assert.equal(annotations().length, 2);
    } finally {
      editor.destroy();
    }
  });
});
