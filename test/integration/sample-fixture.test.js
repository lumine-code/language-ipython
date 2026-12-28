const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const inspectSample = (editor) =>
  editor.analyzeSyntax(require.resolve("../helpers/content-edit-inspection"), "sample");
const packagePath = (name) => {
  const sibling = path.resolve(__dirname, "../../..", name);
  return fs.existsSync(sibling) ? sibling : name;
};

// The fixture beside this file is a plain sample of the language — the file to
// open when you want to look at the highlighting rather than assert on it. This
// spec is only what stops the sample quietly rotting: the grammar still claims
// it, and it still parses.

describe("IPython sample fixture", () => {
  beforeEach(async () => {
    await lumine.packages.activatePackage(packagePath("language-python"));
    await lumine.packages.activatePackage("language-ipython");
  });

  it("parses sample.ipy without error", async () => {
    const editor = await lumine.workspace.open(path.join(__dirname, "../fixtures", "sample.ipy"));
    try {
      await editor.whenGrammarSettled();
      assert.equal(editor.getGrammar().scopeName, "source.python.ipy");
      assert.equal((await inspectSample(editor)).hasError, false);
    } finally {
      editor.destroy();
    }
  });

  it("renders the sample while its covering Python injection is still loading", async (t) => {
    // This parser lifecycle test intercepts the language loader and inspects
    // live parser instances during teardown. The other sample tests use the
    // selected backend and read the syntax results from their owner.
    const execution = lumine.grammars.syntaxExecution;
    t.after(() => (lumine.grammars.syntaxExecution = execution));
    lumine.grammars.syntaxExecution = "inline";
    globalThis.attachToDOM(lumine.workspace.getElement());
    for (const name of ["language-gfm", "language-shellscript"]) {
      await lumine.packages.activatePackage(packagePath(name));
    }
    const python = lumine.grammars.grammarForScopeName("source.python");
    const loadPython = python.getLanguage.bind(python);
    await loadPython();
    for (const scope of ["source.gfm", "source.gfm.inline", "source.shell"]) {
      const grammar = lumine.grammars.grammarForScopeName(scope);
      await grammar.getLanguage();
      await grammar.getQuery("highlightsQuery");
    }
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    t.mock.method(python, "getLanguage", () => pending.then(loadPython));
    let editor;
    try {
      editor = await lumine.workspace.open(path.join(__dirname, "../fixtures", "sample.ipy"));
      const element = lumine.views.getView(editor);
      element.setUpdatedSynchronously(false);
      element.style.width = "1000px";
      element.style.height = "600px";
      const buffer = editor.getBuffer();
      const mode = buffer.getLanguageMode();
      let injected;
      for (let attempt = 0; attempt < 100; attempt++) {
        const layers = mode.getAllInjectionLayers();
        injected = layers.find((layer) => layer.grammar.scopeName === "source.python");
        if (
          mode.rootLanguageLayer?.tree &&
          injected &&
          !injected.tree &&
          layers.some((layer) => layer.grammar.scopeName === "source.gfm" && layer.tree)
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      assert.ok(mode.rootLanguageLayer.tree);
      assert.ok(injected);
      assert.ok(!injected.tree);
      assert.equal(
        mode
          .getAllInjectionLayers()
          .some((layer) => layer.grammar.scopeName === "source.gfm" && layer.tree),
        true,
      );
      assert.doesNotThrow(() => editor.displayLayer.getScreenLines(0, buffer.getLineCount()));
      assert.doesNotThrow(() => element.getComponent().updateSync());
      release();
      await editor.whenGrammarSettled();
      const scopesAt = (text) =>
        editor
          .scopeDescriptorForBufferPosition(
            buffer.positionForCharacterIndex(editor.getText().indexOf(text)),
          )
          .getScopesArray();
      assert.ok(scopesAt("from pathlib").includes("source.python"));
      assert.ok(scopesAt("Explore").includes("source.gfm"));
      assert.ok(scopesAt("echo hello").includes("source.shell"));
      assert.ok(!scopesAt("This text remains literal").includes("source.python"));
      assert.equal(mode.rootLanguageLayer.tree.rootNode.hasError, false);
      buffer.insert([2, 0], "# redraw after edit\n");
      assert.doesNotThrow(() => editor.displayLayer.getScreenLines(0, buffer.getLineCount()));
      await editor.whenGrammarSettled();
      await lumine.packages.deactivatePackage("language-ipython");
      await lumine.packages.unloadPackage("language-ipython");
      await lumine.packages.activatePackage(packagePath("language-ipython"));
      lumine.grammars.assignLanguageMode(buffer, "source.python.ipy");
      assert.doesNotThrow(() => editor.displayLayer.getScreenLines(0, buffer.getLineCount()));
      await editor.whenGrammarSettled();
      assert.ok(scopesAt("from pathlib").includes("source.python"));
      assert.ok(scopesAt("Explore").includes("source.gfm"));
      assert.doesNotThrow(() => element.getComponent().updateSync());
      const currentMode = buffer.getLanguageMode();
      const layers = currentMode.getAllLanguageLayers();
      editor.destroy();
      assert.equal(buffer.isDestroyed(), true);
      assert.equal(currentMode.destroyed, true);
      assert.equal(currentMode.parsersByLanguage.size, 0);
      assert.equal(
        layers.every((layer) => layer.destroyed),
        true,
      );
    } finally {
      release();
      editor?.destroy();
    }
  });

  it("gives both cell-magic introducer glyphs the same function scope as line magics", async () => {
    const editor = await lumine.workspace.open(path.join(__dirname, "../fixtures", "sample.ipy"));
    try {
      await editor.whenGrammarSettled();
      const scopes = (row, column) =>
        editor.scopeDescriptorForBufferPosition([row, column]).getScopesArray();
      const support = "support.function.magic.ipython";
      for (const row of [10, 11, 12]) assert.ok(scopes(row, 0).includes(support));
      for (const row of [30, 34]) {
        assert.equal(editor.lineTextForBufferRow(row).startsWith("%%"), true);
        for (const column of [0, 1]) {
          assert.ok(scopes(row, column).includes(support));
          assert.ok(scopes(row, column).includes("punctuation.definition.magic.ipython"));
        }
        assert.ok(scopes(row, 2).includes(support));
      }
      assert.ok(scopes(30, 10).includes("string.unquoted.arguments.ipython"));
      assert.ok(!scopes(30, 10).includes(support));
      assert.ok(scopes(1, 2).includes("comment.line.number-sign.cell-marker.ipython"));
      const { magics } = await inspectSample(editor);
      assert.deepEqual(
        magics.map((token) => token.type),
        ["%%", "%%"],
      );
      assert.deepEqual(
        magics.map((token) => token.isNamed),
        [false, false],
      );
    } finally {
      editor.destroy();
    }
  });
});
