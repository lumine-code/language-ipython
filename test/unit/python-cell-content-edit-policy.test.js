const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const cell = require("../../lib/python-cell-content-edit-policy");
const words = require("../../lib/python-content-edit-policy");

describe("Python cell assignment edits", () => {
  const edit = { before: "    ", oldText: "scale", newText: "w", after: " = abs(x * 2)" };

  it("only certifies a joined assignment inside a Python cell", () => {
    const join = {
      scopeName: "source.python",
      before: "    measur",
      newText: "e",
      after: "d = value(data.x - x.y, 3)",
    };
    const check = (overrides) => cell.canJoinWordLine({ ...join, ...overrides });
    assert.ok(check({}));
    assert.ok(check({ before: "\tΔ", newText: "ł", after: "_2 = items[1]" }));
    assert.ok(check({ before: "    𐐀", newText: "o\u0301", after: "=0" }));
    assert.ok(check({ after: " = [x[0] / factor for x in items]" }));
    assert.ok(check({ after: " = (x, y)" }));
    assert.equal(cell({ ...edit, after: " = (x, y)" }), false);
    assert.equal(words.canJoinWordLine, undefined);
    for (const before of [
      "",
      "    ",
      "    %run",
      "    # name",
      "    call(name",
      "    name ",
      "    x\\",
    ])
      assert.equal(check({ before }), false, before);
    for (const newText of ["", "!", "?", "x\r\ny", "# %%", "'a'", "variable = "])
      assert.equal(check({ newText }), false, newText);
    for (const after of [
      " = 2 # %%",
      " : value",
      " = 'text'",
      " = 2\\",
      " = (1",
      " = 1)",
      " = !cmd",
      " == 2",
      " ?arg",
      " = f(a]",
      " = x\nnext",
      " = b; y = 2",
      " = [x)",
      " = [x",
    ])
      assert.equal(check({ after }), false, after);
    for (const word of ["case", "elif", "else", "except", "finally"])
      assert.equal(
        check({ before: "    " + word.slice(0, -1), newText: word.at(-1), after: " = 1" }),
        false,
      );
    assert.equal(check({ scopeName: "source.shell" }), false);
  });

  it("restricts mappings to complete single-line right sides after a join", () => {
    const join = { scopeName: "source.python", before: "    inde", newText: "x" };
    for (const after of [
      " = {}",
      " = {name: { } for name in names}",
      " = {k:{} for k in items}",
      " = {i: pair(values[i], j) for i in indices}",
      "_1 = {x: 2, y: 3}  ",
    ]) {
      assert.ok(cell.canJoinWordLine({ ...join, after }), after);
      assert.equal(cell({ ...edit, after }), false, after);
    }
    for (const after of [
      " = {x: 2",
      " = {x: 2)}",
      " = {x:[1}",
      " = {x:{1}",
      " = {a:1} # %%",
      " = {a:1}\n",
      "={a = b}",
      " = {'x': 2}",
      " = {x: !echo}",
      " = {x: %name}",
      " = {x: f?}",
      " = {{x}}",
      " = {a} : {b}",
      " = {a};z=2",
      " = {x: y}:",
      " = {a:\\}",
    ]) {
      assert.equal(cell.canJoinWordLine({ ...join, after }), false, after);
    }
    const after = " = {value: 1}";
    assert.equal(cell.canJoinWordLine({ ...join, after, scopeName: "source.shell" }), false);
    assert.equal(cell.canJoinWordLine({ ...join, after, before: "    cas", newText: "e" }), false);
  });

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

  it("allows comment words without authorizing a cell header or a magic", () => {
    const check = (before, newText, after = "", oldText = "") =>
      cell({ before, oldText, newText, after });
    for (const before of ["  # ", "    # row", "    field=x.y, next=f(x)) # text"]) {
      for (const word of ["Łódź", "  ", "wielkość 2", "σ"])
        assert.ok(check(before, word, " later", "middle"));
      for (const marker of ["%", "#", "!", "?", "{}", "'", '"', "\\", "\n"]) {
        assert.equal(check(before, marker), false);
        assert.equal(check(before, "x", marker), false);
        assert.equal(check(before, "", "z", marker), false);
      }
    }
    for (const before of ["# %% ", "#%%$", "  # x?#", "  field = 'x' # text", "%time # "])
      assert.equal(check(before, "x"), false, before);
  });

  it("allows name edits before a plain comment only in an ordinary Python assignment", () => {
    const change = {
      before: "    skala",
      oldText: "",
      newText: "ł",
      after: " = abs(x * 2)  # współczynnik osi Δ, 10.1",
    };
    for (const added of ["a", "ρ", "t", "e\u0301", "𐐀", "样本_2"]) {
      assert.equal(cell({ ...change, newText: added }), true, added);
      assert.equal(cell({ ...change, oldText: added, newText: "" }), true, added);
      assert.equal(cell({ ...change, oldText: added, newText: "x" }), true, added);
      assert.equal(words({ ...change, newText: added }), false, added);
    }
    assert.ok(cell({ ...change, after: "la" + change.after }));
    assert.ok(cell({ ...change, before: "    ", oldText: "scale" }));
    assert.ok(cell({ ...change, after: "=x.y, data=y.z * a.b) # closing argument" }));
    assert.ok(cell({ ...change, before: "  return f(data=wo", after: "rd) # value" }));
    for (const after of [
      " = 1  # %time",
      " = !ls  # note",
      " = %time x  # note",
      " = x?  # note",
      " = f'value'  # note",
      " = (1  # note",
      " = call(x]  # note",
      " = x:  # suite",
      " = 1  # note\n# %% Next",
      " = 1  # 'quote'",
      " = 1  # \\",
      " = 1  # {{",
      " = 1  # }}",
      " # note",
    ])
      assert.equal(cell({ ...change, after }), false, after);
    for (const before of ["", "    ", "    # ", "    !", "    (", "    f'", "    x = "])
      assert.equal(cell({ ...change, before }), false, before);
    for (const text of ["%", "#", "!", "?", "{}", "()", ".", "x y", "\n", "\ud800"]) {
      assert.equal(cell({ ...change, oldText: text }), false, text);
      assert.equal(cell({ ...change, newText: text }), false, text);
    }
  });
});
