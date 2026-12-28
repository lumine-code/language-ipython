const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Python injection content edit policy", () => {
  const check = (before, oldText, newText, after) =>
    require("../../lib/python-content-edit-policy")({ before, oldText, newText, after });

  it("accepts ordinary words in statements and strings after existing content", () => {
    assert.equal(check("    section = r'Concret", "", "ing", " phase',"), true);
    assert.equal(check("    section = r'phase',", "", "a", ""), true);
    assert.equal(check("    call(arg", "ument", "s", ")"), true);
    assert.equal(check("    section = r'Concret", "ing", "", " phase',"), true);
  });

  it("recognizes Unicode identifiers without changing string prefix flags", () => {
    const policy = require("../../lib/python-content-edit-policy");
    const append = (before, newText) =>
      policy.canAppendToWordLine({ scopeName: "source.python", before, newText });
    for (const word of ["długość", "Łódź", "σ", "Δx", "e\u0301", "𐐀", "样本_2"]) {
      assert.equal(check("    count = ", "", word, " + value"), true, word);
      assert.equal(check("    count = ", word, "n", ""), true, word);
      assert.equal(append("    ", word), true, word);
      assert.equal(append("    σ = model." + word, "["), true, word);
      assert.equal(append("    " + word + "[0", "]"), true, word);
    }
    assert.equal(check("    value = f", "", "Ł", "'text'"), false);
    assert.equal(check("    value = f", "Δ", "", "'text'"), false);
    assert.equal(check("    value = ", "", "π", "f'{expr}'"), true);
    for (const token of ["😀", "\ud800", "\udc00", "α#b", "σ%", "Δ;", "Δ?", "x\nβ"])
      assert.equal(check("    value = ", "", token, ""), false, token);
    for (const token of ["\u0301", "0", "🔥", "%time", "α/β", "λ("])
      assert.equal(append("    ", token), false);
    assert.equal(append("    x = 1Δ", "["), false);
  });

  it("allows statement operators without changing magic or string boundaries", () => {
    for (const token of ["=", ".", "+", "-", "*", "/", ",", "()", "[]", " = data.x"])
      assert.equal(check("    count", "", token, ""), true, token);
    for (const token of ["?", "!", "#", "%", ";", "\\", "'", '"', "{", "}", "(", ")", "[", "]"])
      assert.equal(check("    count", "", token, ""), false, token);
    assert.equal(check("    count = r", "", ".", "'text'"), false);
    assert.equal(check("    count", "", " =", " %time work()"), false);
  });

  it("limits incomplete calls and subscripts to the leading Python word on one row", () => {
    const policy = require("../../lib/python-content-edit-policy");
    const append = (before, newText, scopeName = "source.python") =>
      policy.canAppendToWordLine({ scopeName, before, newText });
    for (const [before, text] of [
      ["    result = a.items", "["],
      ["    result = a.items[0", "]"],
      ["    result = call", "("],
      ["    result = call(a, b", ")"],
    ]) {
      assert.equal(append(before, text), true);
      assert.equal(append(before, text, "source.shell"), false);
      assert.equal(check(before, "", text, ""), false);
    }
    for (const before of [
      "",
      "  ",
      "  %time f",
      "  # comment",
      "  x = 'value",
      "  x = 1",
      "  !cmd",
      "  x = a; b",
      "  x = f?",
      "  x = f()",
      "  x = f[0]",
    ])
      assert.equal(append(before, "["), false, before);
    for (const text of ["]", ")", "{", "}", "%", "!", "#", "?", ";", "'", "\n", "()", "[0]"])
      assert.equal(append("    value", text), false, text);
  });

  it("rejects splitting or joining triple quotes and escaped interpolation braces", () => {
    for (const quote of ["'", '"']) {
      for (const length of [3, 4, 6]) {
        for (let split = 1; split < length; split++) {
          const before = "    value = " + quote.repeat(split);
          const after = quote.repeat(length - split);
          for (const text of ["()", "[]", "=", "word"])
            assert.equal(check(before, "", text, after), false);
          assert.equal(check(before, "word", "", after), false);
        }
      }
      assert.equal(check("    value = " + quote, "", "word", quote), true);
      assert.equal(check("    value = " + quote, "word", "", quote), true);
    }
    for (const brace of ["{", "}"]) {
      const before = '    value = f"' + brace;
      const after = brace + '"';
      assert.equal(check(before, "", "[]", after), false);
      assert.equal(check(before, "word", "", after), false);
    }
  });

  it("checks short string flags without treating long identifiers as prefixes", () => {
    for (const prefix of ["f", "R", "tr", "Fr"]) {
      const before = "    name = " + "x".repeat(3900);
      assert.equal(check(before, "", ".", prefix + "'text'"), false);
      assert.equal(check(before, "", ".", "foo" + prefix + "'text'"), true);
    }
  });

  it("allows a following word only after ordinary Python statements", () => {
    const { canStartWordOnNewLine } = require("../../lib/python-content-edit-policy");
    const accepts = (before, scopeName = "source.python") =>
      canStartWordOnNewLine({ before, scopeName });
    assert.ok(accepts("    label = 'Δ'"));
    assert.ok(accepts("    Δ = 'value'"));
    assert.ok(accepts("    if ready:"));
    for (const before of [
      "",
      "    ",
      "# %% next",
      "x = %time work()",
      "x = \\",
      "help?",
      "call();",
      "!ls",
    ])
      assert.equal(accepts(before), false);
    assert.equal(accepts("echo hello", "source.shell"), false);
  });

  it("rejects structural edits, uncertain statement starts and changed string-prefix flags", () => {
    for (const [before, oldText, newText, after] of [
      ["    ", "", "word", ""],
      ["    value = ", "r", "f", "'text'"],
      ["    value = f", "", " ", "'text'"],
      ["    value = ", "", "'", "word"],
      ["    value = ", "", "\n", "word"],
      ["    value = ", "", "a", "%time work()"],
      ["    value = ", "", "a", "name?"],
      ["    value = x; ", "", "a", ""],
      ["    value = '\\", "", "r", "'"],
      ["    value = x #", "", "a", ""],
    ])
      assert.equal(check(before, oldText, newText, after), false);
  });
});
