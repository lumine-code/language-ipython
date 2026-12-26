const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const { Point } = require("lumine");
const path = require("path");

describe("IPython Tree-sitter grammar", () => {
  let editor;
  let languageMode;

  const setUp = async (text) => {
    editor = await lumine.workspace.open();
    editor.setText(text);
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.python.ipy");
    languageMode = editor.getBuffer().getLanguageMode();
    await editor.whenGrammarSettled();
  };

  const packagePathFor = (name) => {
    const sibling = path.resolve(__dirname, "../../..", name);
    return fs.existsSync(sibling) ? sibling : name;
  };

  const ancestorAt = (position, type) => {
    let node = editor.getSyntaxNodeAtBufferPosition(position);
    while (node && node.type !== type) node = node.parent;
    return node;
  };

  beforeEach(async () => {
    await lumine.packages.activatePackage(packagePathFor("language-python"));
    await lumine.packages.activatePackage("language-ipython");
  });

  afterEach(() => editor?.destroy());

  it("parses magics, shell escapes, and help requests without errors", async () => {
    await setUp("%matplotlib inline\n!pip install numpy\nnp.mean??\n?np.mean\n");
    assert.equal(languageMode.rootLanguageLayer.tree.rootNode.hasError, false);
    assert.equal(ancestorAt([0, 2], "magic_statement").type, "magic_statement");
    assert.equal(editor.getSyntaxNodeAtBufferPosition(new Point(1, 2)).type, "shell_statement");
    assert.equal(editor.getSyntaxNodeAtBufferPosition(new Point(2, 2)).type, "help_statement");
    assert.equal(editor.getSyntaxNodeAtBufferPosition(new Point(3, 2)).type, "help_statement");
  });

  it("keeps statements after a magic line intact", async () => {
    await setUp("a = 1\n%cd ..\nb = 2\n");
    assert.equal(languageMode.rootLanguageLayer.tree.rootNode.hasError, false);

    let node = editor.getSyntaxNodeAtBufferPosition(new Point(2, 0));
    while (node && node.type !== "assignment") node = node.parent;
    assert.equal(node.type, "assignment");
    assert.equal(node.startPosition.row, 2);
  });

  it("parses cell marker structure without stealing ordinary comments", async () => {
    await setUp(
      [
        "# %% Setup",
        "# %%% [markdown] Details",
        "# %% markdown Legacy",
        "# %% markdown",
        "# %%",
        "# %% mda title",
        "# %% [section] title",
        "# ordinary comment",
        "value = 1 # %% inline comment",
      ].join("\n"),
    );
    assert.equal(languageMode.rootLanguageLayer.tree.rootNode.hasError, false);

    const markers = Array.from({ length: 7 }, (_, row) => ancestorAt([row, 2], "cell_marker"));
    assert.deepEqual(
      markers.map((node) => node.childForFieldName("marker").text),
      ["# %%", "# %%%", "# %%", "# %%", "# %%", "# %%", "# %%"],
    );
    assert.deepEqual(
      markers.map((node) => node.childForFieldName("metadata")?.text ?? null),
      [null, "[markdown]", null, null, null, null, null],
    );
    assert.deepEqual(
      markers.map((node) => node.childForFieldName("name")?.text ?? null),
      ["Setup", "Details", "markdown Legacy", "markdown", null, "mda title", "[section] title"],
    );

    assert.deepEqual(
      [ancestorAt([7, 2], "comment").text, ancestorAt([8, 12], "comment").text],
      ["# ordinary comment", "# %% inline comment"],
    );
  });

  it("exposes module assignments to symbol consumers", async () => {
    await setUp("doc = factory()\n%pwd\nlater = 2\n");
    const groups = await editor.getGrammarQueryCaptureGroups("tagsQuery");
    const captures = groups.flatMap((group) => group.captures);
    const definitions = captures.filter((capture) => capture.name === "definition.constant");
    assert.deepEqual(
      definitions.map((capture) => capture.node.text),
      ["doc = factory()", "later = 2"],
    );
  });

  it("keeps bracketed code metadata and unlimited prefixes separate from literal bodies", async () => {
    const spacing = " ".repeat(10000);
    const prefix = `#${spacing}${"%".repeat(5000)}`;
    await setUp(`# %% [raw]\npayload\n${prefix}${spacing}[code] Title${spacing}\nvalue = 1\n`);
    const root = languageMode.rootLanguageLayer.tree.rootNode;
    assert.equal(root.hasError, false);
    assert.deepEqual(
      root.namedChildren.map((node) => node.type),
      ["raw_cell", "code_cell"],
    );
    const marker = root.namedChild(1).childForFieldName("marker");
    assert.equal(marker.childForFieldName("marker").text, prefix);
    assert.equal(marker.childForFieldName("metadata").text, "[code]");
    assert.equal(marker.childForFieldName("name").text, "Title");
    assert.equal(root.namedChild(0).childForFieldName("body").text, "payload\n");
  });

  it("parses comment-first code cells and Python magic bodies through repeated markers", async () => {
    await setUp("# %% [code]\n# first\nvalue = 1\n# %%\n%%time\n# timed\nnext = 2\n# %%\n# last");
    const root = languageMode.rootLanguageLayer.tree.rootNode;
    assert.equal(root.hasError, false);
    const python = languageMode
      .getAllInjectionLayers()
      .find((layer) => layer.depth === 1 && layer.grammar.scopeName === "source.python");
    assert.deepEqual(
      python.tree.rootNode.descendantsOfType("comment").map((node) => node.text),
      ["# first", "# timed", "# last"],
    );
    const magic = root.descendantsOfType("cell_magic")[0];
    assert.equal(magic.childForFieldName("body").type, "python_cell_body");
    assert.equal(
      python.tree.rootNode
        .descendantsOfType("assignment")
        .find((node) => node.childForFieldName("left").text === "next")
        .childForFieldName("left").text,
      "next",
    );
  });

  it("recovers typed boundaries after an incomplete assignment without treating them as comments", async () => {
    await setUp(
      "# %% Broken\nvalue =\n# %% [markdown]\n# Heading\n# %% [raw]\nraw <bytes>\n# %% [code]\ngood = 1\n",
    );
    const root = languageMode.rootLanguageLayer.tree.rootNode;
    assert.equal(root.hasError, false);
    const cells = root.namedChildren.filter((node) =>
      ["code_cell", "markdown_cell", "raw_cell"].includes(node.type),
    );
    assert.deepEqual(
      cells.map((node) => node.type),
      ["code_cell", "markdown_cell", "raw_cell", "code_cell"],
    );
    assert.equal(cells[1].childForFieldName("body").text, "# Heading\n");
    assert.equal(cells[2].childForFieldName("body").text, "raw <bytes>\n");
    assert.equal(root.namedChildren.at(-1).childForFieldName("body").text, "good = 1\n");
  });

  it("exposes only named cell markers to symbol consumers", async () => {
    await setUp(
      "# %% Setup\n# %%% [markdown] Details\n# %% markdown Legacy\n# %% markdown\n# %%\n# %% mda title\nvalue = 1\n",
    );
    const groups = await editor.getGrammarQueryCaptureGroups("tagsQuery");
    const captures = groups.flatMap((group) => group.captures);

    assert.deepEqual(
      captures
        .filter((capture) => capture.name === "definition.cell")
        .map((capture) => capture.node.text),
      [
        "# %% Setup",
        "# %%% [markdown] Details",
        "# %% markdown Legacy",
        "# %% markdown",
        "# %% mda title",
      ],
    );
    assert.deepEqual(
      captures
        .filter((capture) => capture.name === "name" && capture.node.type === "cell_marker_name")
        .map((capture) => capture.node.text),
      ["Setup", "Details", "markdown Legacy", "markdown", "mda title"],
    );

    const symbolPackage = await lumine.packages.activatePackage(
      packagePathFor("symbol-tree-sitter"),
    );
    const symbols = await symbolPackage.mainModule
      .provideDocumentSymbolProvider()
      .getDocumentSymbols(editor, {
        sourceId: "symbol-tree-sitter",
        signal: new AbortController().signal,
      });
    assert.deepEqual(
      symbols.filter((symbol) => symbol.tag === "cell").map((symbol) => symbol.name),
      ["Setup", "Details", "markdown Legacy", "markdown", "mda title"],
    );
  });

  it("leaves ordinary Python syntax untouched", async () => {
    await setUp('c = a % b\nd = a != b\nx = f"{v!r}"\n');
    assert.equal(languageMode.rootLanguageLayer.tree.rootNode.hasError, false);
    let binary = editor.getSyntaxNodeAtBufferPosition(new Point(0, 6));
    while (binary && binary.type !== "binary_operator") binary = binary.parent;
    assert.equal(binary.type, "binary_operator");
  });

  it("highlights IPython statements with dedicated scopes", async () => {
    await setUp("%matplotlib inline\n!ls\nnp.mean?\n");
    assert.ok(
      editor
        .scopeDescriptorForBufferPosition([0, 2])
        .toString()
        .includes("support.function.magic.ipython"),
    );
    assert.ok(
      editor
        .scopeDescriptorForBufferPosition([1, 1])
        .toString()
        .includes("string.unquoted.shell.ipython"),
    );
    assert.ok(
      editor
        .scopeDescriptorForBufferPosition([2, 2])
        .toString()
        .includes("keyword.operator.help.ipython"),
    );
  });

  it("styles entire cell markers as comments", async () => {
    await setUp("# %%% [markdown] Overview\n");

    const commentScope = editor.scopeDescriptorForBufferPosition([0, 0]).toString();
    assert.ok(commentScope.includes("comment.line.number-sign.cell-marker.ipython"));
    assert.ok(commentScope.includes("punctuation.definition.comment.python"));
    for (const column of [3, 7, 18]) {
      assert.equal(
        editor.scopeDescriptorForBufferPosition([0, column]).getScopesArray().at(-1),
        "comment.line.number-sign.cell-marker.ipython",
      );
    }
  });

  it("highlights TODO markers in comments and cell titles", async () => {
    await lumine.packages.activatePackage("language-todo");
    await setUp("# TODO comment\n# %% TODO title\n");
    await languageMode.atGrammarSettlement();

    assert.ok(
      editor
        .scopeDescriptorForBufferPosition([0, 2])
        .getScopesArray()
        .includes("storage.type.class.todo"),
    );
    assert.ok(
      editor
        .scopeDescriptorForBufferPosition([1, 5])
        .getScopesArray()
        .includes("storage.type.class.todo"),
    );
  });

  it("keeps IPython markers compatible with the jupyter.cells service", async () => {
    const { mainModule } = await lumine.packages.activatePackage(packagePathFor("jupyter-cells"));
    const cells = mainModule.provideJupyterCells();
    await setUp("# %% Code\nvalue = 1\n# %%% [markdown] Notes\n# body\n");

    const descriptors = await cells.getCellDescriptors(editor);
    assert.deepEqual(
      cells.getBreakpoints(editor).map((point) => point.row),
      [0, 2],
    );
    assert.deepEqual(
      descriptors.map((descriptor) => descriptor.cellType),
      ["code", "markdown"],
    );
    assert.deepEqual(
      descriptors.map((descriptor) => descriptor.source),
      ["value = 1", "# body\n"],
    );
  });

  it("keeps Python folds working", async () => {
    await setUp("doc.x('''\n11\n''')\n%pwd\n");
    assert.equal(languageMode.rootLanguageLayer.tree.rootNode.hasError, false);
    assert.equal(editor.isFoldableAtBufferRow(0), true);
  });
});
