const { describe, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

describe("Stable injection content edits", () => {
  let editor;
  const fixtures = [
    [
      "source.python.ipy",
      "%%bash\n    echo sampleword\n# %% Next\nvalue = 1\n",
      "language-shellscript",
    ],
  ];
  const packagePath = (name) => {
    const sibling = path.resolve(__dirname, "../../..", name);
    return fs.existsSync(sibling) ? sibling : name;
  };
  afterEach(() => editor?.destroy());
  it("keeps the Python body and later cell ranges after a new line and identifier", async () => {
    for (const name of ["language-ipython", "language-python"])
      await lumine.packages.activatePackage(packagePath(name));
    const policy = require("../../lib/python-content-edit-policy");
    editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    lumine.grammars.assignLanguageMode(buffer, "source.python.ipy");
    const layers = () =>
      editor.analyzeSyntax(require.resolve("../helpers/content-edit-inspection"), "layers");
    for (const line of ["    label = 'Δ'", "    Δ = 'value'", "    if ready:", "    value = ("]) {
      editor.setText(
        ["# %% One", "def run():", line, "    return result", "", "# %% Two", "x = 1", ""].join(
          "\r\n",
        ),
      );
      await editor.whenGrammarSettled();
      const initial = await layers();
      const body = initial.find(({ scopeName }) => scopeName === "source.python");
      assert.ok(body);
      assert.ok(policy.canStartWordOnNewLine({ scopeName: body.scopeName, before: line }));
      const ranges = body.ranges.map((range) => buffer.markRange(range, { invalidate: "never" }));
      try {
        buffer.insert([2, line.length], "\r\n    ");
        for (const text of [
          "",
          "value_1",
          " = data",
          ".",
          "items",
          "[]",
          " + call",
          "()",
          " * 2 - 1",
          " / 2, 1",
        ]) {
          if (text) {
            const before = buffer.lineForRow(3);
            if (text !== "value_1")
              assert.equal(policy({ before, oldText: "", newText: text, after: "" }), true);
            buffer.insert([3, before.length], text);
          }
          await editor.whenGrammarSettled();
          const current = (await layers()).find(({ scopeName }) => scopeName === "source.python");
          assert.deepEqual(
            current.ranges,
            ranges.map((marker) => marker.getRange().serialize()),
            JSON.stringify({ line, text }),
          );
        }
      } finally {
        for (const marker of ranges) marker.destroy();
      }
    }
  });

  it("keeps the leading Python word while an unfinished subscript hides a later shell cell", async () => {
    for (const name of ["language-ipython", "language-python", "language-shellscript"])
      await lumine.packages.activatePackage(packagePath(name));
    const policy = require("../../lib/python-content-edit-policy");
    editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    lumine.grammars.assignLanguageMode(buffer, "source.python.ipy");
    for (const newline of ["\n", "\r\n"]) {
      editor.setText(
        [
          "# %% First",
          "def run():",
          "    value = data.items",
          "    return value",
          "",
          "# %% Next",
          "%%bash",
          "echo hello",
          "",
        ].join(newline),
      );
      for (const text of ["", "[", "0", "]"]) {
        const before = buffer.lineForRow(2);
        if (text) {
          if (text !== "0") {
            assert.equal(policy({ before, oldText: "", newText: text, after: "" }), false);
            assert.equal(
              policy.canAppendToWordLine({ scopeName: "source.python", before, newText: text }),
              true,
            );
          }
          buffer.insert([2, before.length], text);
        }
        await editor.whenGrammarSettled();
        const current = await editor.analyzeSyntax(
          require.resolve("../helpers/content-edit-inspection"),
          "layers",
        );
        const python = current.find(({ scopeName }) => scopeName === "source.python");
        assert.ok(python.ranges.some(([[start], [end]]) => start < 2 && end > 2));
        assert.equal(
          current.some(({ scopeName }) => scopeName === "source.shell"),
          !text || text === "]",
        );
      }
    }
  });

  it("keeps a shell cell after editing a field next to a second Python literal", async () => {
    for (const name of ["language-ipython", "language-python", "language-shellscript"])
      await lumine.packages.activatePackage(packagePath(name));
    const policy = require("../../lib/python-content-edit-policy");
    editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    lumine.grammars.assignLanguageMode(buffer, "source.python.ipy");
    const before = '    value = f"{';
    const after = '}""{"';
    for (const newline of ["\n", "\r\n"]) {
      editor.setText(
        ["# %% One", "def run():", before + "x" + after, "# %% Next", "%%bash", "echo ok", ""].join(
          newline,
        ),
      );
      await editor.whenGrammarSettled();
      let oldText = "x";
      for (const newText of ["f", "T", "value", "długość", "σ", "e\u0301", "𐐀", "x"]) {
        assert.ok(policy({ before, after, oldText, newText }));
        buffer.setTextInRange(
          [
            [2, before.length],
            [2, before.length + oldText.length],
          ],
          newText,
        );
        await editor.whenGrammarSettled();
        const layers = await editor.analyzeSyntax(
          require.resolve("../helpers/content-edit-inspection"),
          "layers",
        );
        assert.ok(
          layers.some(({ scopeName }) => scopeName === "source.shell"),
          newText,
        );
        oldText = newText;
      }
    }
  });

  it("rechecks cells when splitting and rejoining a quote or interpolation delimiter", async () => {
    for (const name of ["language-ipython", "language-python", "language-shellscript"])
      await lumine.packages.activatePackage(packagePath(name));
    const policy = require("../../lib/python-content-edit-policy");
    editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    lumine.grammars.assignLanguageMode(buffer, "source.python.ipy");
    async function shellCell() {
      await editor.whenGrammarSettled();
      const layers = await editor.analyzeSyntax(
        require.resolve("../helpers/content-edit-inspection"),
        "layers",
      );
      return layers.some(({ scopeName }) => scopeName === "source.shell");
    }
    const acceptWhitespace = require("../../lib/input-edit-policy");
    const previousLine = 'x = f"""';
    const left = "    text{";
    for (const newText of [" ", "\n", "\r\n"]) {
      editor.setText(
        ["# %% One", previousLine, left + "{", '"""', "# %% Next", "%%bash", "echo ok", ""].join(
          "\n",
        ),
      );
      assert.equal(await shellCell(), true);
      assert.equal(
        acceptWhitespace({ before: left, oldText: "", newText, after: "{", previousLine }),
        false,
      );
      const gap = buffer.insert([2, left.length], newText);
      assert.equal(await shellCell(), false);
      buffer.delete(gap);
      assert.equal(await shellCell(), true);
    }
    for (const [before, after, text, initial] of [
      ['    x = "', '""value', "()", false],
      ["    x = ''", "'value", "word", false],
      ['    x = """text"', '""', "=", true],
      ['    x = f"{', '{value"', "[]", true],
    ]) {
      const source = [
        "# %% One",
        "def run():",
        before + after,
        "# %% Two",
        "%%bash",
        "echo ok",
        "",
      ].join("\r\n");
      editor.setText(source);
      assert.equal(await shellCell(), initial);
      const range = buffer.insert([2, before.length], text);
      assert.equal(await shellCell(), !initial);
      buffer.delete(range);
      assert.equal(await shellCell(), initial);
      assert.equal(policy({ before, after, oldText: "", newText: text }), false);
      assert.equal(policy({ before, after, oldText: text, newText: "" }), false);
    }
  });

  for (const [index, [scope, source, ...dependencies]] of fixtures.entries())
    it(`preserves real parser ownership while editing ${scope} (fixture ${index + 1})`, async () => {
      for (const name of new Set(["language-ipython", ...dependencies]))
        await lumine.packages.activatePackage(packagePath(name));
      const policy = require("../../lib/python-content-edit-policy");
      editor = await lumine.workspace.open();
      editor.setText(source);
      lumine.grammars.assignLanguageMode(editor.getBuffer(), scope);
      await editor.whenGrammarSettled();
      const buffer = editor.getBuffer();
      const layers = () =>
        editor.analyzeSyntax(require.resolve("../helpers/content-edit-inspection"), "layers");
      const initial = await layers();
      assert.ok(initial.length > 0);
      const originals = initial.map((layer) => ({
        scope: layer.scopeName,
        ranges: layer.ranges.map((range) => buffer.markRange(range, { invalidate: "never" })),
      }));
      const start = source.indexOf("sampleword") + 4;
      const point = buffer.positionForCharacterIndex(start);
      const originalLine = buffer.lineForRow(point.row);
      const before = originalLine.slice(0, point.column),
        after = originalLine.slice(point.column);
      try {
        for (const text of ["a", "r", "f", " "]) {
          assert.equal(policy({ before, oldText: "", newText: text, after }), true);
          buffer.insert(point, text);
          await editor.whenGrammarSettled();
          assert.deepEqual(
            (await layers()).map((layer) => [layer.scopeName, layer.ranges]),
            originals.map((item) => [
              item.scope,
              item.ranges.map((marker) => marker.getRange().serialize()),
            ]),
          );
          buffer.delete([point, point.translate([0, text.length])]);
          await editor.whenGrammarSettled();
        }
        for (const text of ["\n", "\\", "'", "<", "{"])
          assert.equal(policy({ before, oldText: "", newText: text, after }), false);
        assert.equal(editor.getText(), source);
      } finally {
        for (const item of originals) for (const marker of item.ranges) marker.destroy();
      }
    });
});
