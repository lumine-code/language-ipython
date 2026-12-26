const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

describe("IPython cell bodies", () => {
  let editor;
  let mode;
  const packagePath = (name) => {
    const sibling = path.resolve(__dirname, "../../..", name);
    return fs.existsSync(sibling) ? sibling : name;
  };
  const scopesAt = (row, column = 0) =>
    editor.scopeDescriptorForBufferPosition([row, column]).getScopesArray();
  const root = () => mode.rootLanguageLayer.tree.rootNode;
  const bodyLayers = () =>
    mode
      .getAllInjectionLayers()
      .filter((layer) => layer.depth === 1 && layer.grammar.scopeName !== "source.python");
  const pythonLayer = () =>
    mode
      .getAllInjectionLayers()
      .find((layer) => layer.depth === 1 && layer.grammar.scopeName === "source.python");

  async function setUp(source) {
    editor = await lumine.workspace.open();
    editor.setText(source);
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.python.ipy");
    mode = editor.getBuffer().getLanguageMode();
    await mode.ready;
    await mode.atGrammarSettlement();
  }

  beforeEach(async () => {
    for (const name of [
      "language-ipython",
      "language-python",
      "language-gfm",
      "language-html",
      "language-shellscript",
      "language-javascript",
    ]) {
      await lumine.packages.activatePackage(packagePath(name));
    }
  });

  afterEach(() => editor?.destroy());

  it("preserves injection ownership for admitted word edits across Python lexical contexts", async () => {
    const policy = require("../../lib/python-content-edit-policy");
    const body = [
      "result = fn(",
      "    section = r'Concreting phase',",
      '    other = f"{value}",',
      "    args = method(value),",
      ")",
      'text = """',
      "    section = r'Concreting phase',",
      '"""',
      "# %% Following",
      "tail = 1",
      "",
    ].join("\n");
    await setUp(body);
    const signature = () =>
      mode
        .getAllInjectionLayers()
        .map((layer) => [
          layer.grammar.scopeName,
          layer.getCurrentRanges().map((range) => range.serialize()),
        ]);
    const expected = signature();
    let accepted = 0;
    for (const row of [1, 2, 3, 6]) {
      const line = editor.lineTextForBufferRow(row);
      for (let column = 5; column < line.length; column++) {
        for (const added of ["a", "f", "r", "t", "1", " "]) {
          const before = line.slice(0, column),
            after = line.slice(column);
          if (!policy({ before, oldText: "", newText: added, after })) continue;
          accepted++;
          editor.getBuffer().insert([row, column], added);
          await mode.atGrammarSettlement();
          assert.deepEqual(signature(), expected);
          assert.deepEqual(
            root()
              .descendantsOfType("cell_marker")
              .map((node) => node.text),
            ["# %% Following"],
          );
          editor.getBuffer().delete([
            [row, column],
            [row, column + added.length],
          ]);
          await mode.atGrammarSettlement();
        }
      }
    }
    assert.ok(accepted > 100);
    assert.equal(editor.getText(), body);
  });

  it("keeps nested marker text inside template-string interpolation", async () => {
    const source = (prefix) =>
      `value = ${prefix}"""{f"""\n# %% [raw] Inside\n"""}\n"""\n# %% Actual\nx=1\n`;
    await setUp(source("t"));
    const assertBoundaries = () => {
      assert.equal(root().hasError, false);
      assert.deepEqual(
        root()
          .descendantsOfType("cell_marker")
          .map((node) => node.text),
        ["# %% Actual"],
      );
      assert.equal(root().descendantsOfType("raw_cell").length, 0);
      assert.equal(bodyLayers().length, 0);
    };
    assertBoundaries();
    let previous = "t";
    for (const prefix of ["T", "rt", "tr", "rT", "tR", "RT", "TR", "f", "F", "rf", "fr"]) {
      editor.getBuffer().setTextInRange(
        [
          [0, 8],
          [0, 8 + previous.length],
        ],
        prefix,
      );
      await mode.atGrammarSettlement();
      assertBoundaries();
      previous = prefix;
    }
  });

  it("treats compact and flagged navigation markers as code-cell headers", async () => {
    const headers = [
      "#%%",
      "#%%$#",
      "#%%$$p# Definitions",
      "#%%$$s*_<;# Strings",
      "#%%$$v+;_<# Variables",
      "#%%$$1-<_;# First word",
      "#%%?!_<;# Automatic",
      "#%%$$# [markdown] remains a title",
    ];
    await setUp(
      headers.map((header, index) => `${header}\r\nvalue_${index} = ${index}\r\n`).join("") +
        "#%%$$p#",
    );
    assert.equal(root().hasError, false);
    const cells = root().namedChildren;
    assert.deepEqual(
      cells.map((node) => node.type),
      Array(headers.length + 1).fill("code_cell"),
    );
    for (let index = 0; index < headers.length; index++) {
      const marker = cells[index].childForFieldName("marker");
      assert.equal(marker.text, headers[index]);
      assert.equal(marker.childForFieldName("marker").text, "#%%");
      assert.equal(marker.childForFieldName("metadata"), null);
      assert.equal(cells[index].childForFieldName("body").text, `value_${index} = ${index}\r\n`);
      for (const column of [0, 1, headers[index].length - 1]) {
        assert.ok(
          scopesAt(index * 2, column).includes("comment.line.number-sign.cell-marker.ipython"),
        );
      }
      assert.ok(scopesAt(index * 2 + 1, 1).includes("source.python"));
    }
    assert.equal(cells.at(-1).childForFieldName("marker").text, "#%%$$p#");
    assert.equal(cells.at(-1).childForFieldName("body"), null);
    const python = pythonLayer();
    assert.equal(python.tree.rootNode.hasError, false);
    assert.deepEqual(python.tree.rootNode.descendantsOfType("comment"), []);
    assert.equal(python.tree.rootNode.descendantsOfType("assignment").length, headers.length);
    assert.equal(
      mode.getAllInjectionLayers().filter((layer) => layer.grammar.scopeName === "source.python")
        .length,
      1,
    );
  });

  it("updates cell boundaries when adding or removing percent signs from a navigation marker", async () => {
    await setUp("#%%$# First\nbefore = 1\n#$$p# Later\nafter = 2\n");
    const python = pythonLayer();
    const parser = mode.getOrCreateParserForLanguage(python.language);
    assert.notEqual(parser, undefined);
    assert.equal(root().namedChildren.length, 1);
    assert.deepEqual(
      python.tree.rootNode.descendantsOfType("comment").map((node) => node.text),
      ["#$$p# Later"],
    );
    editor.setTextInBufferRange(
      [
        [2, 1],
        [2, 1],
      ],
      "%%",
    );
    await mode.atGrammarSettlement();
    assert.equal(root().hasError, false);
    assert.equal(root().namedChildren.length, 2);
    assert.equal(root().namedChild(1).childForFieldName("marker").text, "#%%$$p# Later");
    assert.equal(pythonLayer(), python);
    assert.equal(mode.getOrCreateParserForLanguage(python.language), parser);
    assert.deepEqual(python.tree.rootNode.descendantsOfType("comment"), []);
    assert.ok(scopesAt(2, 4).includes("comment.line.number-sign.cell-marker.ipython"));
    editor.setTextInBufferRange(
      [
        [2, 1],
        [2, 3],
      ],
      "",
    );
    await mode.atGrammarSettlement();
    assert.equal(root().hasError, false);
    assert.equal(root().namedChildren.length, 1);
    assert.equal(pythonLayer(), python);
    assert.equal(mode.getOrCreateParserForLanguage(python.language), parser);
    assert.deepEqual(
      python.tree.rootNode.descendantsOfType("comment").map((node) => node.text),
      ["#$$p# Later"],
    );
  });

  it("preserves legacy navigation annotations beside literal and magic cells", async () => {
    await setUp(
      [
        "#%%$# Parent",
        "value = 1",
        "# %% [markdown] Notes",
        "# Heading",
        "#%%$$# Child",
        "%%time",
        "#$$p# Timed annotation",
        "timed = 2",
        "# %% [raw] Data",
        "raw <payload>",
        "#%%$$p!_<;# HTML annotation",
        "%%html",
        "<h1>Heading</h1>",
        "#%%$$v+<# Final",
        "final = 3 #$$v# Inline annotation",
        "",
      ].join("\n"),
    );
    assert.equal(root().hasError, false);
    const legacy = root()
      .descendantsOfType("cell_marker")
      .filter((node) => node.childForFieldName("marker").text === "#%%");
    assert.deepEqual(
      legacy.map((node) => node.childForFieldName("name").text),
      ["$# Parent", "$$# Child", "$$p!_<;# HTML annotation", "$$v+<# Final"],
    );
    assert.deepEqual(
      legacy.map((node) => node.childForFieldName("metadata")),
      [null, null, null, null],
    );
    assert.deepEqual(
      legacy.map((node) => node.startPosition.row),
      [0, 4, 10, 13],
    );
    assert.deepEqual(
      pythonLayer()
        .tree.rootNode.descendantsOfType("comment")
        .map((node) => node.text),
      ["#$$p# Timed annotation", "#$$v# Inline annotation"],
    );
    assert.equal(
      root().descendantsOfType("markdown_cell")[0].childForFieldName("body").text,
      "# Heading\n",
    );
    assert.equal(
      root().descendantsOfType("raw_cell")[0].childForFieldName("body").text,
      "raw <payload>\n",
    );
    assert.deepEqual(
      bodyLayers().map((layer) => layer.grammar.scopeName),
      ["source.gfm", "text.html.basic"],
    );
    assert.ok(scopesAt(3, 2).includes("source.gfm"));
    assert.ok(scopesAt(9, 2).includes("text.plain"));
    assert.ok(scopesAt(12, 2).includes("text.html.basic"));
  });

  it("injects each literal Markdown body once and isolates an unfinished fence", async () => {
    await setUp(
      "# %% [markdown] First\n# Heading\n```python\nvalue = 1\n# %% [markdown] Second\n# Next\n**bold**\n# %%\nafter = 2\n",
    );
    assert.equal(root().hasError, false);
    assert.deepEqual(
      root().namedChildren.map((node) => node.type),
      ["markdown_cell", "markdown_cell", "code_cell"],
    );
    assert.equal(bodyLayers().length, 2);
    assert.ok(scopesAt(1, 2).includes("source.gfm"));
    assert.ok(scopesAt(5, 2).includes("source.gfm"));
    assert.equal(
      scopesAt(6, 3).some((scope) => scope.includes("bold")),
      true,
    );
    assert.ok(!scopesAt(8, 1).includes("source.gfm"));
  });

  it("keeps raw and unknown magic bodies plain without another parser", async () => {
    await setUp(
      "# %% [raw]\n# payload { <broken>\n# %%\n%%custom\nnot Python }\n# %%\nafter = 1\n",
    );
    assert.equal(root().hasError, false);
    assert.ok(scopesAt(1, 3).includes("text.plain"));
    assert.ok(scopesAt(4, 3).includes("text.plain"));
    assert.equal(bodyLayers().length, 0);
    assert.equal(root().namedChildren.at(-1).type, "code_cell");
  });

  it("aligns large opaque edits without splitting injection or projection ownership", async (testContext) => {
    for (const [kind, row] of [
      ["raw", "# x\n"],
      ["markdown", "# Notes\n"],
    ]) {
      editor?.destroy();
      const header = `# %% [${kind}]\n`;
      const bodyPrefix = kind === "markdown" ? "```\n" : "";
      const bodySuffix = kind === "markdown" ? "```\n" : "";
      const bodyText = bodyPrefix + row.repeat(Math.ceil(1048576 / row.length)) + bodySuffix;
      await setUp(header + bodyText + "# %% Next\nafter = 1\n");
      const layer = mode.rootLanguageLayer;
      assert.notEqual(layer.queries.parseBoundariesQuery, undefined);
      // Measure scanner reuse independently of the production query deadline:
      // a loaded CI host may legitimately fall back after its shared 25 ms.
      const queryBudget = mode.queryBudget;
      mode.queryBudget = { ...queryBudget, now: () => 0 };
      const parser = mode.getOrCreateParserForLanguage(layer.language);
      let lexed = 0;
      parser.setLogger((message) => {
        if (message.startsWith("lexed_lookahead")) lexed++;
      });
      const calls = [];
      const spies = ["parse", "parseAsync"].map((method) => {
        const original = mode[method].bind(mode);
        return testContext.mock.method(mode, method, (language, oldTree, ranges, options) => {
          if (language === layer.language && oldTree) calls.push(ranges);
          return original(language, oldTree, ranges, options);
        });
      });
      try {
        const editRow = kind === "markdown" ? 2 : 1;
        editor.setTextInBufferRange(
          [
            [editRow, row.length - 1],
            [editRow, row.length - 1],
          ],
          "\n",
        );
        await editor.whenGrammarSettled();
      } finally {
        mode.queryBudget = queryBudget;
        parser.setLogger(null);
        for (const spy of spies) spy.mock.restore();
      }
      assert.equal(layer.parseBoundaryLimitedReason, null);
      assert.ok(lexed < 24);
      assert.ok(calls.length > 0);
      const hints = calls.at(-1);
      assert.ok(hints.length > 200);
      for (let index = 1; index < hints.length; index++)
        assert.equal(hints[index - 1].endIndex, hints[index].startIndex);
      assert.equal(root().hasError, false);
      const body = root().namedChild(0).childForFieldName("body");
      const insertionIndex = bodyPrefix.length + row.length - 1;
      assert.equal(
        body.text,
        bodyText.slice(0, insertionIndex) + "\n" + bodyText.slice(insertionIndex),
      );
      if (kind === "markdown") {
        assert.equal(bodyLayers().length, 1);
        assert.equal(bodyLayers()[0].tree.getIncludedRanges().length, 1);
        assert.ok(scopesAt(3, 0).includes("source.gfm"));
      } else assert.equal(bodyLayers().length, 0);
      const projection = await lumine.packages
        .getActivePackage("language-ipython")
        .mainModule.provideIPythonSource()
        .project(editor);
      assert.equal(projection.isPythonPosition([3, 0]), false);
      const blocks = await projection.getFormattingBlocks();
      assert.equal(blocks.length, 1);
      assert.equal(blocks[0].text, "after = 1\n");
      assert.equal(blocks[0].restore(blocks[0].text), "after = 1\n");
    }
  });

  it("keeps trailing header whitespace out of literal and magic bodies", async () => {
    await setUp("# %% [raw] \t \r\npayload\r\n# %%\r\n%%html \t \r\n<h1>Heading</h1>\r\n");
    assert.equal(root().hasError, false);
    assert.equal(root().namedChild(0).childForFieldName("body").text, "payload\r\n");
    assert.equal(bodyLayers().length, 1);
    assert.ok(scopesAt(4, 2).includes("text.html.basic"));
  });

  it("injects original language packages into foreign magic bodies", async () => {
    await setUp(
      "%%bash -x\necho hello\n# %%\n%%html\n<h1>Hi</h1>\n# %%\n%%javascript\nconst value = 1;\n# %%\n%%python3\nanswer = 42\n",
    );
    assert.equal(root().hasError, false);
    assert.deepEqual(
      bodyLayers().map((layer) => layer.grammar.scopeName),
      ["source.shell", "text.html.basic", "source.js"],
    );
    assert.ok(scopesAt(0, 3).includes("support.function.magic.ipython"));
    assert.ok(scopesAt(1, 2).includes("source.shell"));
    assert.ok(scopesAt(4, 2).includes("text.html.basic"));
    assert.ok(scopesAt(7, 2).includes("source.js"));
    assert.ok(scopesAt(10, 2).includes("source.python"));
  });

  it("preserves symbols and Python parsing under Python cell magics", async () => {
    await setUp(
      "%%capture output\nvalue = 1\ndef work():\n    return value\n# %% Next\nafter = 2\n",
    );
    assert.equal(root().hasError, false);
    assert.equal(
      root().descendantsOfType("cell_magic")[0].childForFieldName("body").type,
      "python_cell_body",
    );
    const groups = await editor.getGrammarQueryCaptureGroups("tagsQuery");
    const definitions = groups
      .flatMap((group) => group.captures)
      .filter((capture) => capture.name === "definition.constant");
    assert.deepEqual(
      definitions.map((capture) => capture.node.text),
      ["value = 1", "after = 2"],
    );
    assert.equal(bodyLayers().length, 0);
    assert.equal(pythonLayer().grammar.scopeName, "source.python");
  });

  it("rebuilds injections after changing a raw marker to Markdown", async () => {
    await setUp("# %% [raw]\n# Heading\n# %%\nafter = 1\n");
    assert.equal(bodyLayers().length, 0);
    editor.setTextInBufferRange(
      [
        [0, 6],
        [0, 9],
      ],
      "markdown",
    );
    await mode.atGrammarSettlement();
    assert.equal(root().hasError, false);
    assert.equal(root().namedChild(0).type, "markdown_cell");
    assert.equal(bodyLayers().length, 1);
    assert.ok(scopesAt(1, 3).includes("source.gfm"));
  });

  it("uses static language rules without adding duplicate registrations after reactivation", async () => {
    const grammar = lumine.grammars.grammarForScopeName("source.python.ipy");
    assert.equal(grammar.injectionPointsByType.markdown_cell, undefined);
    assert.equal(grammar.injectionPointsByType.cell_magic, undefined);
    assert.equal(grammar.injectionPointsByType.python_cell_body, undefined);
    await lumine.packages.deactivatePackage("language-ipython");
    assert.equal(grammar.injectionPointsByType.markdown_cell, undefined);
    assert.equal(grammar.injectionPointsByType.cell_magic, undefined);
    assert.equal(grammar.injectionPointsByType.python_cell_body, undefined);
    const pack = await lumine.packages.activatePackage(packagePath("language-ipython"));
    assert.notEqual(pack.mainModule, undefined);
    assert.equal(grammar.injectionPointsByType.markdown_cell, undefined);
    assert.equal(grammar.injectionPointsByType.cell_magic, undefined);
    assert.equal(grammar.injectionPointsByType.python_cell_body, undefined);
    await setUp("# %% [markdown]\n# Heading\n# %%\n%%html\n<h1>Hi</h1>\n# %%\nvalue = 1\n");
    assert.deepEqual(
      bodyLayers().map((layer) => layer.grammar.scopeName),
      ["source.gfm", "text.html.basic"],
    );
    assert.equal(pythonLayer().grammar.scopeName, "source.python");
  });

  it("uses one native Python module across ordinary cells, wrappers and interpreter aliases", async () => {
    await setUp(
      "before = 1\n# %% Timed\n%%time\ndef work():\n    return before\n# %% Interpreter\n%%python3\nafter = work()\n# %% Final\nlast = after\n",
    );
    assert.equal(root().hasError, false);
    assert.equal(
      root().descendantsOfType(["assignment", "function_definition", "identifier"]).length,
      0,
    );
    const layers = mode
      .getAllInjectionLayers()
      .filter((layer) => layer.depth === 1 && layer.grammar.scopeName === "source.python");
    assert.equal(layers.length, 1);
    assert.equal(layers[0].grammar, lumine.grammars.grammarForScopeName("source.python"));
    assert.equal(layers[0].tree.rootNode.hasError, false);
    assert.equal(
      layers[0].tree.rootNode.descendantsOfType("function_definition")[0].childForFieldName("name")
        .text,
      "work",
    );
    assert.deepEqual(
      layers[0].tree.rootNode
        .descendantsOfType("assignment")
        .map((node) => node.childForFieldName("left").text),
      ["before", "after", "last"],
    );
  });

  it("omits complete magic rows from native parsing without losing preceding multiline code", async () => {
    await setUp(
      "total = (\n    1 + 2\n)\ncwd = %pwd\nfiles = !dir\n%matplotlib inline\n!echo hello\n?total\nlast = total\n",
    );
    assert.equal(root().hasError, false);
    const python = pythonLayer();
    assert.equal(python.tree.rootNode.hasError, false);
    assert.deepEqual(
      python.tree.rootNode
        .descendantsOfType("assignment")
        .map((node) => node.childForFieldName("left").text),
      ["total", "last"],
    );
    // Layer containment includes range endpoints; probe within each omitted
    // row rather than at the preceding code range's endpoint.
    for (let row = 3; row <= 7; row++)
      assert.equal(python.containsPoint({ row, column: 1 }), false);
    assert.ok(scopesAt(3, 8).includes("support.function.magic.ipython"));
    assert.ok(scopesAt(4, 10).includes("string.unquoted.shell.ipython"));
  });

  it("keeps the scaffold valid when native Python must recover from an omitted magic-only suite", async () => {
    await setUp("if enabled:\n    %pwd\n# %% Later\nlast = 1\n");
    assert.equal(root().hasError, false);
    assert.equal(root().descendantsOfType("magic_statement").length, 1);
    assert.equal(pythonLayer().containsPoint({ row: 1, column: 4 }), false);
    assert.equal(
      pythonLayer()
        .tree.rootNode.descendantsOfType("assignment")
        .some((node) => node.childForFieldName("left").text === "last"),
      true,
    );
  });

  it("uses native Python indentation and folding inside the document scaffold", async () => {
    await setUp(
      "# %% Code\ndef work():\n    value = 1\n    return value\n# %% [raw]\n    raw payload\n",
    );
    assert.equal(editor.suggestedIndentForBufferRow(2), 1);
    assert.equal(editor.isFoldableAtBufferRow(1), true);
    assert.equal(editor.isFoldableAtBufferRow(0), true);
    assert.equal(pythonLayer().containsPoint({ row: 5, column: 4 }), false);
  });
});
