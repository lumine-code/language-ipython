const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const cell = require("../../lib/python-cell-content-edit-policy");
const words = require("../../lib/python-content-edit-policy");

describe("Python cell assignment edits", () => {
  const edit = { before: "    ", oldText: "scale", newText: "w", after: " = abs(x * 2)" };

  it("allows whole names before ordinary assignments only in Python cells", () => {
    for (const name of ["w", "_x", "wielkość", "Δx", "𐐀", "e\u0301", "样本_2", "f", "r", "match"])
      for (const [before, after] of [
        ["    ", " = abs(x * 2)"],
        ["\t", "\t=\tdata.items[0]"],
        ["", "=1"],
        ["  ", " = fn(a, b[0]) + 1"],
      ]) {
        const change = { ...edit, before, after, newText: name };
        assert.ok(cell(change), name);
        assert.ok(cell({ ...change, oldText: name, newText: "scale" }), name);
        assert.equal(words(change), false);
      }
  });

  it("requires a complete name on both sides of the edit", () => {
    for (const name of [
      "",
      " ",
      " x",
      "x ",
      "a b",
      "1a",
      "\u0301",
      "😀",
      "\ud800",
      "x\n",
      "%x",
      "a.b",
    ]) {
      assert.equal(cell({ ...edit, oldText: name }), false, name);
      assert.equal(cell({ ...edit, newText: name }), false, name);
    }
    assert.equal(cell({ ...edit, before: "\f" }), false);
    assert.equal(cell({ ...edit, after: "le = 1" }), false);
  });

  it("rejects ambiguous assignment suffixes and IPython syntax", () => {
    for (const after of [
      "",
      " ",
      " =",
      " =   ",
      " == other",
      " += 1",
      " := value",
      ": int = 1",
      " = a = 1",
      " = %time work()",
      " = !ls",
      " = x?",
      " = 1 # %%",
      " = 1; y",
      " = a\\",
      " = x\n",
      " = x\r",
      ' = f"{x}"',
      " = r'foo'",
      " = {x}",
      " = data[",
      " = fn(a]",
      " = x)",
      " = x[fn(0])",
    ])
      assert.equal(cell({ ...edit, after }), false, after);
  });

  it("retains the existing word, newline and single-row rules", () => {
    for (const change of [
      { before: "    w", oldText: "", newText: "ielkość", after: edit.after },
      { before: "    data", oldText: "", newText: "[", after: "" },
      { before: "    x = f", oldText: "", newText: " ", after: "'text'" },
      { before: "    x = ", oldText: "name", newText: "Δ", after: "" },
    ])
      assert.equal(cell(change), words(change));
    assert.equal(cell.canStartWordOnNewLine, words.canStartWordOnNewLine);
    assert.equal(cell.canAppendToWordLine, words.canAppendToWordLine);
  });
});
