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

  for (const [eol, reversed] of [
    ["\n", true],
    ["\r\n", false],
  ]) {
    it(`keeps an assignment and the next cell intact after a multiline replacement (${JSON.stringify(eol)})`, async () => {
      const start = ["# %%", "def measure(items, factor=2):"];
      const end = ["    return ilość", "", "# %%", "print(measure([[1], [2]]))"];
      const lines = [
        "    ilość = 1",
        ...Array.from({ length: 40 }, (_, i) => `    value_${i} = ${i}`),
        "    wartość = [x[0] / factor for x in items]",
      ];
      const original = [...start, ...lines, ...end].join(eol);
      editor.setText(original);
      await editor.whenGrammarSettled();
      editor.getBuffer().clearUndoStack();
      const selection = [
        [2, 7],
        [1 + lines.length, 10],
      ];
      editor.setSelectedBufferRange(selection, { reversed });
      await editor.insertText("ś");
      const expected = [...start, "    ilość = [x[0] / factor for x in items]", ...end].join(eol);
      assert.equal(editor.getText(), expected);
      assert.deepEqual(editor.getCursorBufferPosition().toArray(), [2, 8]);
      await editor.whenGrammarSettled();
      editor.undo();
      assert.equal(editor.getText(), original);
      assert.deepEqual(editor.getSelectedBufferRange().serialize(), selection);
      assert.equal(editor.getLastSelection().isReversed(), reversed);
      editor.redo();
      assert.equal(editor.getText(), expected);
    });
  }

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
