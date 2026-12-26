const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Point } = require("lumine");
const fs = require("fs");
const path = require("path");

let highlightsPath;

const CTYPES_FIXTURE_ROWS = 12462;
const CTYPES_FIXTURE_COMMENT_ROWS = 9163;
const CTYPES_FIELDS_PER_CLASS = 96;

function expectRawCaptureBudget(captures, scopeLimit, stringCount) {
  const prefixes = captures.filter(({ name }) => name === "_IGNORE_.stringStart");
  // Native classification now inspects one tiny opening token per string.
  // Account for that exact cost while retaining the previous scope limits.
  assert.equal(prefixes.length, stringCount);
  assert.equal(new Set(prefixes.map(({ node }) => node.id)).size, stringCount);
  assert.equal(
    prefixes.every(
      ({ node }) => node.type === "string_start" && node.endIndex - node.startIndex === 1,
    ),
    true,
  );
  assert.ok(captures.length - prefixes.length <= scopeLimit);
}

function buildCtypesFixture() {
  const lines = ["from ctypes import Structure, c_int"];
  let fieldIndex = 0;
  let classIndex = 0;

  while (fieldIndex < CTYPES_FIXTURE_COMMENT_ROWS) {
    const fieldCount = Math.min(CTYPES_FIELDS_PER_CLASS, CTYPES_FIXTURE_COMMENT_ROWS - fieldIndex);
    lines.push(`class C${classIndex}(Structure):`);
    lines.push("  _fields_ = [");
    for (let memberIndex = 0; memberIndex < fieldCount; memberIndex++, fieldIndex++) {
      lines.push(
        `    ("member_${classIndex}_${memberIndex}", c_int),  # generated ctypes field ${fieldIndex}`,
      );
    }
    lines.push("  ]");
    lines.push(`instance_${classIndex} = C${classIndex}()`);
    classIndex++;
  }

  while (lines.length < CTYPES_FIXTURE_ROWS) {
    lines.push(`PADDING_${String(lines.length).padStart(5, "0")} = 0`);
  }
  return lines.join("\r\n");
}

describe("IPython native Python highlights", () => {
  let editor;
  let languageMode;

  beforeEach(async () => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../../..", "language-python"));
    const grammar = lumine.grammars.grammarForScopeName("source.python");
    highlightsPath = path.resolve(
      path.dirname(grammar.grammarFilePath),
      grammar.queryPaths.highlightsQuery,
    );
    await lumine.packages.activatePackage("language-ipython");
  });

  afterEach(() => editor?.destroy());

  async function setUp(text) {
    editor = await lumine.workspace.open();
    editor.setText(text);
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.python.ipy");
    languageMode = editor.getBuffer().languageMode;
    await editor.whenGrammarSettled();
  }

  function columnFor(row, text, occurrence = 0) {
    const line = editor.lineTextForBufferRow(row);
    let column = -1;
    for (let i = 0; i <= occurrence; i++) column = line.indexOf(text, column + 1);
    assert.notEqual(column, -1);
    return column;
  }

  function scopesAt(row, text, occurrence = 0) {
    return editor
      .scopeDescriptorForBufferPosition([row, columnFor(row, text, occurrence)])
      .getScopesArray();
  }

  async function rawCaptures(startRow, endRow) {
    const options =
      startRow == null
        ? undefined
        : {
            startPosition: new Point(startRow, 0),
            endPosition: new Point(endRow, 0),
          };
    const layer = languageMode
      .getAllInjectionLayers()
      .find(
        (candidate) => candidate.depth === 1 && candidate.grammar.scopeName === "source.python",
      );
    const capturesQuery = await layer.grammar.getQuery("highlightsQuery");
    return capturesQuery.captures(layer.tree.rootNode, options);
  }

  it("keeps unbounded containers leaf-rooted", () => {
    const querySource = fs.readFileSync(highlightsPath, "utf8");
    assert.doesNotMatch(
      querySource,
      /\((?:argument_list|dictionary|list|parameters|subscript|tuple|type_parameter)\s*\n\s*(?:"|\(pair)/,
    );
    assert.ok(querySource.includes("(#is? test.childOfType argument_list)"));
    assert.ok(querySource.includes("(#is? test.childOfType dictionary)"));
    assert.ok(!querySource.includes("(string_content (escape_sequence)"));
    assert.ok(querySource.includes("(#is? test.childOfType string_content)"));
  });

  it("scopes Python container punctuation including subscripts", async () => {
    await setUp(`def function(a, b):
  function(a, b)
  tuple_value = (a, b)
  dictionary = {key: a, other: b}
  list_value = [a, b]
  item = obj[0]
  destructured_a, destructured_b = tuple_value
  lambda_value = lambda a, b: (a, b)

class Container[T]:
  pass`);

    assert.ok(scopesAt(0, ",").includes("punctuation.separator.parameters.comma.python"));
    assert.ok(scopesAt(1, ",").includes("punctuation.separator.arguments.comma.python"));
    assert.ok(scopesAt(2, ",").includes("punctuation.separator.tuple.comma.python"));
    assert.ok(scopesAt(3, ":").includes("punctuation.separator.key-value.python"));
    assert.ok(scopesAt(3, ",").includes("punctuation.separator.dictionary.comma.python"));
    assert.ok(scopesAt(4, "[").includes("punctuation.definition.list.begin.bracket.square.python"));
    assert.ok(
      scopesAt(5, "[").includes("punctuation.definition.subscript.begin.bracket.square.python"),
    );
    assert.ok(
      scopesAt(5, "]").includes("punctuation.definition.subscript.end.bracket.square.python"),
    );
    assert.ok(scopesAt(6, ",").includes("punctuation.separator.destructuring.comma.python"));
    assert.ok(scopesAt(7, ",", 0).includes("punctuation.separator.parameters.comma.python"));
    assert.ok(scopesAt(7, ",", 1).includes("punctuation.separator.tuple.comma.python"));
    assert.ok(scopesAt(9, "[").includes("punctuation.definition.list.begin.bracket.square.python"));
  });

  it("returns only local punctuation from multiline Python parents", async () => {
    await setUp(`def function(
  first,
  second,
):
  return function(
    first,
    second,
  )

mapping = {
  "first": 1,
  "second": 2,
}`);

    const ranges = [
      {
        startRow: 2,
        endRow: 4,
        family: ".parameters.",
        expected: [
          ["punctuation.separator.parameters.comma.python", 2],
          ["punctuation.definition.parameters.end.bracket.round.python", 3],
        ],
      },
      {
        startRow: 6,
        endRow: 8,
        family: ".arguments.",
        expected: [
          ["punctuation.separator.arguments.comma.python", 6],
          ["punctuation.definition.arguments.end.bracket.round.python", 7],
        ],
      },
      {
        startRow: 11,
        endRow: 13,
        family: null,
        expected: [
          ["punctuation.separator.key-value.python", 11],
          ["punctuation.definition.dictionary.end.bracket.curly.python", 12],
        ],
      },
    ];

    for (const { startRow, endRow, family, expected } of ranges) {
      const expectedNames = new Set(expected.map(([name]) => name));
      const captures = (await rawCaptures(startRow, endRow)).filter(
        (capture) =>
          capture.name.startsWith("punctuation.") &&
          (family ? capture.name.includes(family) : expectedNames.has(capture.name)),
      );
      assert.equal(
        captures.every(
          (capture) =>
            capture.node.startPosition.row >= startRow && capture.node.startPosition.row < endRow,
        ),
        true,
      );
      for (const [name, row] of expected) {
        assert.equal(
          captures.some(
            (capture) => capture.name === name && capture.node.startPosition.row === row,
          ),
          true,
        );
      }
    }
  });

  it("preserves Python string and callee-specific function scopes", async () => {
    await setUp(`plain = "value"
raw = r'value'
formatted = f"""value {plain}"""
unfinished = """value
__len__(value)
obj.__len__(value)
wrapper(__len__)
len(value)
wrapper(len)
exec(value)
wrapper(exec)
def __len__(self):
  return 0`);

    assert.ok(scopesAt(0, '"', 0).includes("punctuation.definition.string.begin.python"));
    assert.ok(scopesAt(0, '"', 1).includes("punctuation.definition.string.end.python"));
    assert.ok(scopesAt(1, "r'").includes("storage.type.string.python"));
    assert.ok(scopesAt(2, "{").includes("punctuation.section.embedded.begin.python"));
    assert.ok(scopesAt(2, '"""', 1).includes("punctuation.definition.string.end.python"));
    assert.ok(scopesAt(3, '"""').includes("punctuation.definition.string.begin.python"));
    assert.ok(scopesAt(4, "__len__").includes("support.function.magic.python"));
    assert.ok(scopesAt(5, "__len__").includes("support.function.magic.python"));
    assert.ok(!scopesAt(6, "__len__").includes("support.function.magic.python"));
    assert.ok(scopesAt(7, "len").includes("support.function.builtin.python"));
    assert.ok(!scopesAt(8, "len").includes("support.function.builtin.python"));
    assert.ok(scopesAt(11, "__len__").includes("entity.name.function.magic.python"));

    const resolvedCaptures = (await rawCaptures()).filter(
      (capture) =>
        capture.name === "support.function.builtin.python" && capture.node.text === "exec",
    );
    assert.deepEqual(
      resolvedCaptures.map((capture) => capture.node.startPosition.row),
      [9],
    );
  });

  it("uses the installed native Python parser for format specifiers", async () => {
    await setUp('value = f"""{item:>10\r\n}"""');

    let formatSpecifier = editor.getSyntaxNodeAtBufferPosition([
      0,
      editor.lineTextForBufferRow(0).indexOf(":"),
    ]);
    while (formatSpecifier && formatSpecifier.type !== "format_specifier") {
      formatSpecifier = formatSpecifier.parent;
    }
    const native = lumine.workspace.buildTextEditor();
    try {
      native.setText(editor.getText());
      lumine.grammars.assignLanguageMode(native.getBuffer(), "source.python");
      await native.whenGrammarSettled();
      const reference = native
        .getBuffer()
        .getLanguageMode()
        .tree.rootNode.descendantsOfType("format_specifier")[0];
      assert.equal(formatSpecifier.text, reference.text);
      assert.deepEqual(formatSpecifier.range, reference.range);
    } finally {
      native.destroy();
    }
  });

  it("keeps raw capture counts bounded for a large CRLF ctypes fixture", async () => {
    const fixture = buildCtypesFixture();
    assert.equal(fixture.split("\r\n").length, CTYPES_FIXTURE_ROWS);
    assert.equal(fixture.match(/# generated ctypes field/g).length, CTYPES_FIXTURE_COMMENT_ROWS);
    await setUp(fixture);

    const fullCaptures = await rawCaptures();
    const viewportCaptures = await rawCaptures(3, 76);
    const tileCaptures = await rawCaptures(3, 9);

    // The renderer never asks for the full file. Leaf-rooted candidates make
    // that diagnostic count larger, but keep tile cost independent of a
    // collection that began thousands of rows before the viewport.
    assert.ok(fullCaptures.length > CTYPES_FIXTURE_ROWS);
    expectRawCaptureBudget(fullCaptures, 220000, CTYPES_FIXTURE_COMMENT_ROWS);
    expectRawCaptureBudget(viewportCaptures, 1650, 73);
    expectRawCaptureBudget(tileCaptures, 140, 6);
  });

  it("keeps tile query work bounded inside a large dictionary parent", async () => {
    const lines = ["mapping = {"];
    for (let index = 0; index < 6000; index++) lines.push(`  "key_${index}": ${index},`);
    lines.push("}");
    await setUp(lines.join("\r\n"));

    expectRawCaptureBudget(await rawCaptures(3000, 3006), 64, 6);
  });

  it("keeps escapes local inside a large triple-quoted string", async () => {
    const lines = ['value = """'];
    for (let index = 0; index < 6000; index++) lines.push(`  \\nvalue_${index}`);
    lines.push('"""');
    await setUp(lines.join("\r\n"));

    assert.ok(scopesAt(3000, "\\n").includes("constant.character.escape.python"));
    const captures = (await rawCaptures(3000, 3006)).filter(
      ({ name }) => name === "constant.character.escape.python",
    );
    assert.equal(captures.length, 6);
    assert.equal(
      captures.every(({ node }) => node.startPosition.row >= 3000 && node.startPosition.row < 3006),
      true,
    );
  });
});
