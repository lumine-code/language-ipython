const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
describe("IPython input edit policy", () => {
  const check = (before, after = "", previousLine = "", newText = "\n") =>
    require("../../lib/input-edit-policy")({ before, oldText: "", newText, after, previousLine });

  it("preserves ordinary Python ownership for line splits and Unicode identifiers", () => {
    assert.equal(check("if ready: ", "work()", "padding = 'text'"), true);
    assert.equal(check("elif s.l<=80e-3: ", "s.Δσ_C = 71e6"), true);
    assert.equal(check("    value = call(", "argument)", "# A previous comment"), true);
    assert.equal(check("    value = 1", "", "", "\n    "), true);
  });

  it("declines scaffold controls, strings, comments, uncertain starts and continuations", () => {
    for (const [before, after, previousLine] of [
      ["", "if ready:"],
      ["    ", "value = 1"],
      ["# %%", ""],
      ["%time ", "work()"],
      ["!echo ", "value"],
      ["value?", ""],
      ["value = ", "'text'"],
      ['value = "text"', ""],
      ["`value`", ""],
      ["value = 1; ", "work()"],
      ["value = 1 #", "comment"],
      ["value = ", "1", "previous = \\"],
    ])
      assert.equal(check(before, after, previousLine), false);
  });

  it("declines nonwhitespace and oversized edits", () => {
    assert.equal(check("value", "", "", "word"), false);
    assert.equal(check("value", "", "", ""), false);
    assert.equal(check("value", "", "", " ".repeat(4097)), false);
    assert.equal(check("value".repeat(1000)), false);
  });

  it("does not split interpolation escapes in a multiline literal", () => {
    for (const brace of ["{", "}"]) {
      for (const text of [" ", "\t", "\n", "\r\n    "])
        assert.equal(check("    text" + brace, brace, 'x = f"""', text), false);
    }
    assert.equal(check("    value = {", "key: item}"), true);
  });
});
