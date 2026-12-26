const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("IPython comments with generic source defaults", () => {
  let editor;
  beforeEach(async () => {
    if (lumine.packages.getLoadedPackage("language-python")) {
      await lumine.packages.deactivatePackage("language-python");
      await lumine.packages.unloadPackage("language-python");
    }
    await lumine.packages.activatePackage("language-source");
    await lumine.packages.activatePackage("language-ipython");
    editor = await lumine.workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.python.ipy"));
  });
  afterEach(() => editor?.destroy());

  it("uses hash comments without requiring native Python settings", async () => {
    editor.setText("value");
    await editor.whenGrammarSettled();
    const delimiters = await editor.getCommentDelimitersForBufferPosition([0, 0]);
    assert.equal(delimiters.line, "#");
    assert.equal(delimiters.block, undefined);
    await editor.toggleLineCommentsForBufferRows(0, 0);
    await editor.whenGrammarSettled();
    assert.equal(editor.getText(), "# value");
    await editor.toggleLineCommentsForBufferRows(0, 0);
    await editor.whenGrammarSettled();
    assert.equal(editor.getText(), "value");
  });

  it("retains Markdown comments inside a native Markdown cell", async () => {
    await lumine.packages.activatePackage("language-gfm");
    editor.setText("%%markdown\nA paragraph.\n");
    await editor.whenGrammarSettled();
    const delimiters = await editor.getCommentDelimitersForBufferPosition([1, 2]);
    assert.deepEqual(delimiters.block, ["<!--", "-->"]);
    assert.equal(delimiters.line, undefined);
  });
});
