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

  it("allows statement operators without changing magic or string boundaries", () => {
    for (const token of ["=", ".", "+", "-", "*", "/", ",", "()", "[]", " = data.x"])
      assert.equal(check("    count", "", token, ""), true, token);
    for (const token of ["?", "!", "#", "%", ";", "\\", "'", '"', "{", "}", "(", ")", "[", "]"])
      assert.equal(check("    count", "", token, ""), false, token);
    assert.equal(check("    count = r", "", ".", "'text'"), false);
    assert.equal(check("    count", "", " =", " %time work()"), false);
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
