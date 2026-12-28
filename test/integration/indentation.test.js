const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const source =
  "doc.i(r'granice obciążonego odcinka wykresu parcia ponad stykiem, w eksploatacji', [rf'z_1_T={z_1_Q:,3:m}', rf'z_2_T={z_2_Q:,3:m}'])";

describe("IPython newline indentation", () => {
  let editor;

  beforeEach(async () => {
    await lumine.packages.activatePackage("language-python");
    await lumine.packages.activatePackage("language-ipython");
    editor = await lumine.workspace.open();
    editor.update({ tabLength: 4, softTabs: true, autoIndent: true });
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.python.ipy");
  });

  afterEach(() => editor?.destroy());

  for (const prefix of ["", "# %%\n", "if True:\n    "]) {
    it(`keeps the cursor at its inherited indentation after formatted strings (${JSON.stringify(prefix)})`, async () => {
      const text = prefix + source;
      const indent = prefix.endsWith("    ") ? 4 : 0;
      editor.setText(text);
      await editor.whenGrammarSettled();
      editor.setCursorBufferPosition([Infinity, Infinity]);
      editor.getBuffer().clearUndoStack();
      const row = editor.getLastBufferRow() + 1;
      const positions = [];
      const subscription = editor.onDidChangeCursorPosition(({ newBufferPosition }) => {
        if (newBufferPosition.row === row) positions.push(newBufferPosition.column);
      });
      try {
        const inserted = editor.insertText("\n");
        if (inserted?.then) await inserted;
        assert.deepEqual(editor.getCursorBufferPosition().toArray(), [row, indent]);
        assert.ok(positions.length > 0);
        await new Promise(requestAnimationFrame);
        await editor.whenGrammarSettled();
        await new Promise(requestAnimationFrame);
        assert.equal(editor.getText(), text + "\n" + " ".repeat(indent));
        assert.deepEqual(editor.getCursorBufferPosition().toArray(), [row, indent]);
        assert.equal(
          positions.every((column) => column === indent),
          true,
        );
        editor.undo();
        await editor.whenGrammarSettled();
        assert.equal(editor.getText(), text);
        assert.deepEqual(editor.getCursorBufferPosition().toArray(), [
          row - 1,
          (row === 1 ? text : text.slice(text.lastIndexOf("\n") + 1)).length,
        ]);
      } finally {
        subscription.dispose();
      }
    });
  }
});
