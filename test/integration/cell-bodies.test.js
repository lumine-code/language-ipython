const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

describe("IPython cell bodies", () => {
  let editor;
  const inspection = require.resolve("../helpers/cell-body-inspection");
  const inspect = (method, params) => editor.analyzeSyntax(inspection, method, params);
  const packagePath = (name) => {
    const sibling = path.resolve(__dirname, "../../..", name);
    return fs.existsSync(sibling) ? sibling : name;
  };
  const scopesAt = async (row, column = 0) => {
    const [descriptor] = await editor.getScopeDescriptorsForBufferPositions([[row, column]]);
    return descriptor.getScopesArray();
  };

  // Only instrumentation and reference identity need the parser in this process.
  function useInlineParser(t) {
    const previous = lumine.grammars.syntaxExecution;
    t.after(() => {
      lumine.grammars.syntaxExecution = previous;
    });
    lumine.grammars.syntaxExecution = "inline";
  }

  async function setUp(source) {
    editor = await lumine.workspace.open();
    editor.setText(source);
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.python.ipy");
    await editor.whenGrammarSettled();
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
    const expected = (await inspect("ownership")).layers;
    assert.ok(expected.some(([scope]) => scope === "source.python"));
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
          const current = await inspect("ownership");
          assert.deepEqual(current.layers, expected);
          assert.deepEqual(current.markers, ["# %% Following"]);
          editor.getBuffer().delete([
            [row, column],
            [row, column + added.length],
          ]);
          await editor.whenGrammarSettled();
        }
      }
    }
    assert.ok(accepted > 100);
    assert.equal(editor.getText(), body);
  });

  for (const newline of ["\n", "\r\n"])
    it(
      "preserves Python and shell ownership when typing before a comment " +
        JSON.stringify(newline),
      async () => {
        const source = [
          "# %% Code",
          "def f(x):",
          "    scale = abs(x * 2)  # współczynnik osi Δ, 10.1",
          "    return x",
          'description = f"""',
          "    scale = abs(x * 2)  # contents",
          "# %% Still text",
          '"""',
          "invalid =",
          "    scale = abs(x * 2)  # after an error",
          "# %% Shell",
          "%%bash",
          "echo hello",
          "# %% After",
          "result = f(",
          "    scale=x.y, data=y.z * a.b)  # closing argument",
          "def compute():",
          "    return f(scale=x.y)  # argument",
          "    # plain comment",
          "",
        ].join(newline);
        await setUp(source);
        const expected = await inspect("ownership");
        assert.ok(expected.layers.some(([scope]) => scope === "source.shell"));
        assert.deepEqual(expected.markers, ["# %% Code", "# %% Shell", "# %% After"]);
        const policy = require("../../lib/python-cell-content-edit-policy");
        for (const [row, column] of [
          [2, 9],
          [5, 9],
          [9, 9],
          [15, 9],
          [17, 18],
          [17, 29],
          [18, 8],
        ]) {
          const line = editor.lineTextForBufferRow(row);
          const change = {
            before: line.slice(0, column),
            oldText: "",
            newText: "ł_𐐀",
            after: line.slice(column),
          };
          assert.ok(policy(change));
          editor.setCursorBufferPosition([row, column]);
          await editor.insertText(change.newText, { autoDecreaseIndent: true });
          const edited = editor.getText();
          assert.equal(
            editor.lineTextForBufferRow(row),
            change.before + change.newText + change.after,
          );
          const current = await inspect("ownership");
          assert.deepEqual(current, expected);
          assert.ok((await scopesAt(12, 3)).includes("source.shell"));
          const reference = await lumine.workspace.open();
          try {
            reference.setText(edited);
            lumine.grammars.assignLanguageMode(reference.getBuffer(), "source.python.ipy");
            assert.deepEqual(await reference.analyzeSyntax(inspection, "ownership"), current);
          } finally {
            reference.destroy();
          }
          editor.undo();
          assert.equal(editor.getText(), source);
          assert.deepEqual(await inspect("ownership"), expected);
        }
      },
    );

  it("keeps nested marker text inside template-string interpolation", async () => {
    const source = (prefix) =>
      `value = ${prefix}"""{f"""\n# %% [raw] Inside\n"""}\n"""\n# %% Actual\nx=1\n`;
    await setUp(source("t"));
    const assertBoundaries = async () => {
      const current = await inspect("cells");
      assert.equal(current.hasError, false);
      assert.deepEqual(current.markers, ["# %% Actual"]);
      assert.equal(current.rawCount, 0);
      assert.equal(current.bodyScopes.length, 0);
    };
    await assertBoundaries();
    let previous = "t";
    for (const prefix of ["T", "rt", "tr", "rT", "tR", "RT", "TR", "f", "F", "rf", "fr"]) {
      editor.getBuffer().setTextInRange(
        [
          [0, 8],
          [0, 8 + previous.length],
        ],
        prefix,
      );
      await assertBoundaries();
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
    const result = await inspect("headers");
    assert.equal(result.hasError, false);
    const { cells } = result;
    assert.deepEqual(
      cells.map((node) => node.type),
      Array(headers.length + 1).fill("code_cell"),
    );
    for (let index = 0; index < headers.length; index++) {
      const cell = cells[index];
      assert.equal(cell.marker, headers[index]);
      assert.equal(cell.token, "#%%");
      assert.equal(cell.metadata, null);
      assert.equal(cell.body, `value_${index} = ${index}\r\n`);
      for (const column of [0, 1, headers[index].length - 1]) {
        assert.ok(
          (await scopesAt(index * 2, column)).includes(
            "comment.line.number-sign.cell-marker.ipython",
          ),
        );
      }
      assert.ok((await scopesAt(index * 2 + 1, 1)).includes("source.python"));
    }
    assert.equal(cells.at(-1).marker, "#%%$$p#");
    assert.equal(cells.at(-1).body, null);
    assert.equal(result.pythonError, false);
    assert.deepEqual(result.comments, []);
    assert.equal(result.assignments, headers.length);
    assert.equal(result.pythonCount, 1);
  });

  it("updates cell boundaries when adding or removing percent signs from a navigation marker", async (t) => {
    useInlineParser(t);
    await setUp("#%%$# First\nbefore = 1\n#$$p# Later\nafter = 2\n");
    const mode = editor.getBuffer().getLanguageMode();
    const root = () => mode.rootLanguageLayer.tree.rootNode;
    const pythonLayer = () =>
      mode
        .getAllInjectionLayers()
        .find((layer) => layer.depth === 1 && layer.grammar.scopeName === "source.python");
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
    assert.ok((await scopesAt(2, 4)).includes("comment.line.number-sign.cell-marker.ipython"));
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
    const result = await inspect("annotations");
    assert.equal(result.hasError, false);
    const { legacy } = result;
    assert.deepEqual(
      legacy.map(({ name }) => name),
      ["$# Parent", "$$# Child", "$$p!_<;# HTML annotation", "$$v+<# Final"],
    );
    assert.deepEqual(
      legacy.map(({ metadata }) => metadata),
      [null, null, null, null],
    );
    assert.deepEqual(
      legacy.map(({ row }) => row),
      [0, 4, 10, 13],
    );
    assert.deepEqual(result.comments, ["#$$p# Timed annotation", "#$$v# Inline annotation"]);
    assert.equal(result.markdown, "# Heading\n");
    assert.equal(result.raw, "raw <payload>\n");
    assert.deepEqual(result.bodyScopes, ["source.gfm", "text.html.basic"]);
    assert.ok((await scopesAt(3, 2)).includes("source.gfm"));
    assert.ok((await scopesAt(9, 2)).includes("text.plain"));
    assert.ok((await scopesAt(12, 2)).includes("text.html.basic"));
  });

  it("injects each literal Markdown body once and isolates an unfinished fence", async () => {
    await setUp(
      "# %% [markdown] First\n# Heading\n```python\nvalue = 1\n# %% [markdown] Second\n# Next\n**bold**\n# %%\nafter = 2\n",
    );
    const result = await inspect("cells");
    assert.equal(result.hasError, false);
    assert.deepEqual(result.types, ["markdown_cell", "markdown_cell", "code_cell"]);
    assert.equal(result.bodyScopes.length, 2);
    assert.ok((await scopesAt(1, 2)).includes("source.gfm"));
    assert.ok((await scopesAt(5, 2)).includes("source.gfm"));
    assert.equal(
      (await scopesAt(6, 3)).some((scope) => scope.includes("bold")),
      true,
    );
    assert.ok(!(await scopesAt(8, 1)).includes("source.gfm"));
  });

  it("keeps raw and unknown magic bodies plain without another parser", async () => {
    await setUp(
      "# %% [raw]\n# payload { <broken>\n# %%\n%%custom\nnot Python }\n# %%\nafter = 1\n",
    );
    const result = await inspect("cells");
    assert.equal(result.hasError, false);
    assert.ok((await scopesAt(1, 3)).includes("text.plain"));
    assert.ok((await scopesAt(4, 3)).includes("text.plain"));
    assert.equal(result.bodyScopes.length, 0);
    assert.equal(result.types.at(-1), "code_cell");
  });

  it("aligns large opaque edits without splitting injection or projection ownership", async (testContext) => {
    useInlineParser(testContext);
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
      const mode = editor.getBuffer().getLanguageMode();
      const layer = mode.rootLanguageLayer;
      const bodyLayers = () =>
        mode
          .getAllInjectionLayers()
          .filter((entry) => entry.depth === 1 && entry.grammar.scopeName !== "source.python");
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
      assert.equal(layer.tree.rootNode.hasError, false);
      const body = layer.tree.rootNode.namedChild(0).childForFieldName("body");
      const insertionIndex = bodyPrefix.length + row.length - 1;
      assert.equal(
        body.text,
        bodyText.slice(0, insertionIndex) + "\n" + bodyText.slice(insertionIndex),
      );
      if (kind === "markdown") {
        assert.equal(bodyLayers().length, 1);
        assert.equal(bodyLayers()[0].tree.getIncludedRanges().length, 1);
        assert.ok((await scopesAt(3, 0)).includes("source.gfm"));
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
    const result = await inspect("cells");
    assert.equal(result.hasError, false);
    assert.equal(result.firstBody, "payload\r\n");
    assert.equal(result.bodyScopes.length, 1);
    assert.ok((await scopesAt(4, 2)).includes("text.html.basic"));
  });

  const foreignCells =
    "%%bash -x\necho hello\n# %%\n%%html\n<h1>Hi</h1>\n# %%\n%%javascript\nconst value = 1;\n# %%\n%%python3\nanswer = 42\n";
  const pythonCells =
    "before = 1\n# %% Timed\n%%time\ndef work():\n    return before\n# %% Interpreter\n%%python3\nafter = work()\n# %% Final\nlast = after\n";

  it("injects original language packages into foreign magic bodies", async () => {
    await setUp(foreignCells);
    const result = await inspect("cells");
    assert.equal(result.hasError, false);
    assert.deepEqual(result.bodyScopes, ["source.shell", "text.html.basic", "source.js"]);
    assert.equal(result.pythonScope, "source.python");
    assert.ok((await scopesAt(0, 3)).includes("support.function.magic.ipython"));
    assert.ok((await scopesAt(1, 2)).includes("source.shell"));
    assert.ok((await scopesAt(4, 2)).includes("text.html.basic"));
    assert.ok((await scopesAt(7, 2)).includes("source.js"));
    assert.ok((await scopesAt(10, 2)).includes("source.python"));
  });

  it("preserves symbols and Python parsing under Python cell magics", async () => {
    await setUp(
      "%%capture output\nvalue = 1\ndef work():\n    return value\n# %% Next\nafter = 2\n",
    );
    const result = await inspect("cells");
    assert.equal(result.hasError, false);
    assert.equal(result.magicBodyType, "python_cell_body");
    assert.deepEqual(await inspect("constants"), ["value = 1", "after = 2"]);
    assert.equal(result.bodyScopes.length, 0);
    assert.equal(result.pythonScope, "source.python");
  });

  it("rebuilds injections after changing a raw marker to Markdown", async () => {
    await setUp("# %% [raw]\n# Heading\n# %%\nafter = 1\n");
    assert.equal((await inspect("cells")).bodyScopes.length, 0);
    editor.setTextInBufferRange(
      [
        [0, 6],
        [0, 9],
      ],
      "markdown",
    );
    const result = await inspect("cells");
    assert.equal(result.hasError, false);
    assert.equal(result.types[0], "markdown_cell");
    assert.equal(result.bodyScopes.length, 1);
    assert.ok((await scopesAt(1, 3)).includes("source.gfm"));
  });

  it("uses static language rules without adding duplicate registrations after reactivation", async () => {
    let grammar = lumine.grammars.grammarForScopeName("source.python.ipy");
    assert.equal(grammar.injectionPointsByType.markdown_cell, undefined);
    assert.equal(grammar.injectionPointsByType.cell_magic, undefined);
    assert.equal(grammar.injectionPointsByType.python_cell_body, undefined);
    await lumine.packages.deactivatePackage("language-ipython");
    assert.equal(grammar.injectionPointsByType.markdown_cell, undefined);
    assert.equal(grammar.injectionPointsByType.cell_magic, undefined);
    assert.equal(grammar.injectionPointsByType.python_cell_body, undefined);
    const pack = await lumine.packages.activatePackage(packagePath("language-ipython"));
    assert.notEqual(pack.mainModule, undefined);
    grammar = lumine.grammars.grammarForScopeName("source.python.ipy");
    assert.equal(grammar.injectionPointsByType.markdown_cell, undefined);
    assert.equal(grammar.injectionPointsByType.cell_magic, undefined);
    assert.equal(grammar.injectionPointsByType.python_cell_body, undefined);
    await setUp("# %% [markdown]\n# Heading\n# %%\n%%html\n<h1>Hi</h1>\n# %%\nvalue = 1\n");
    const result = await inspect("cells");
    assert.deepEqual(result.bodyScopes, ["source.gfm", "text.html.basic"]);
    assert.equal(result.pythonScope, "source.python");
  });

  it("uses one native Python module across ordinary cells, wrappers and interpreter aliases", async () => {
    await setUp(pythonCells);
    const result = await inspect("python");
    assert.equal(result.hasError, false);
    assert.equal(result.nativeNodesInScaffold, 0);
    assert.equal(result.count, 1);
    assert.equal(result.pythonError, false);
    assert.equal(result.firstFunction, "work");
    assert.deepEqual(result.assignments, ["before", "after", "last"]);
  });

  it("uses the registered Python grammar object and the original injection descriptors", async (t) => {
    useInlineParser(t);
    await setUp(pythonCells);
    const mode = editor.getBuffer().getLanguageMode();
    const direct = () => mode.getAllInjectionLayers().filter((layer) => layer.depth === 1);
    const layers = direct().filter((layer) => layer.grammar.scopeName === "source.python");
    assert.equal(layers.length, 1);
    assert.equal(layers[0].grammar, lumine.grammars.grammarForScopeName("source.python"));

    editor.setText(foreignCells);
    await editor.whenGrammarSettled();
    const current = direct();
    const python = current.find((layer) => layer.grammar.scopeName === "source.python");
    assert.equal(python.injectionPoint.contentEditPolicy, "python-cell");
    const bodies = current.filter((layer) => layer.grammar.scopeName !== "source.python");
    assert.deepEqual(
      bodies.map((layer) => layer.grammar.scopeName),
      ["source.shell", "text.html.basic", "source.js"],
    );
    for (const layer of bodies)
      assert.equal(layer.injectionPoint.contentEditPolicy, "python-words");
  });

  it("omits complete magic rows from native parsing without losing preceding multiline code", async () => {
    await setUp(
      "total = (\n    1 + 2\n)\ncwd = %pwd\nfiles = !dir\n%matplotlib inline\n!echo hello\n?total\nlast = total\n",
    );
    // Layer containment includes endpoints. Probe within each omitted row
    // rather than at the preceding code range's endpoint.
    const probes = Array.from({ length: 5 }, (_, i) => [i + 3, 1]);
    const result = await inspect("python", probes);
    assert.equal(result.hasError, false);
    assert.equal(result.pythonError, false);
    assert.deepEqual(result.assignments, ["total", "last"]);
    assert.deepEqual(
      result.contains,
      probes.map(() => false),
    );
    assert.ok((await scopesAt(3, 8)).includes("support.function.magic.ipython"));
    assert.ok((await scopesAt(4, 10)).includes("string.unquoted.shell.ipython"));
  });

  it("keeps the scaffold valid when native Python must recover from an omitted magic-only suite", async () => {
    await setUp("if enabled:\n    %pwd\n# %% Later\nlast = 1\n");
    const result = await inspect("python", [[1, 4]]);
    assert.equal(result.hasError, false);
    assert.equal(result.magicStatements, 1);
    assert.deepEqual(result.contains, [false]);
    assert.equal(result.assignments.includes("last"), true);
  });

  it("uses native Python indentation and folding inside the document scaffold", async () => {
    await setUp(
      "# %% Code\ndef work():\n    value = 1\n    return value\n# %% [raw]\n    raw payload\n",
    );
    assert.equal(await editor.suggestedIndentForBufferRow(2), 1);
    assert.equal(await editor.isFoldableAtBufferRow(1), true);
    assert.equal(await editor.isFoldableAtBufferRow(0), true);
    assert.deepEqual((await inspect("python", [[5, 4]])).contains, [false]);
  });
});
