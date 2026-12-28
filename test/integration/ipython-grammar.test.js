const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const inspection = require.resolve("../helpers/grammar-inspection");

describe("IPython Tree-sitter grammar", () => {
  let editor;
  const inspect = (method, params) => editor.analyzeSyntax(inspection, method, params);

  const setUp = async (text) => {
    editor = await lumine.workspace.open();
    editor.setText(text);
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.python.ipy");
    assert.equal(await editor.whenGrammarSettled(), true);
  };

  const packagePathFor = (name) => {
    const sibling = path.resolve(__dirname, "../../..", name);
    return fs.existsSync(sibling) ? sibling : name;
  };

  beforeEach(async () => {
    await lumine.packages.activatePackage(packagePathFor("language-python"));
    await lumine.packages.activatePackage("language-ipython");
  });

  afterEach(() => editor?.destroy());

  it("parses magics, shell escapes, and help requests without errors", async () => {
    await setUp("%matplotlib inline\n!pip install numpy\nnp.mean??\n?np.mean\n");
    assert.equal(await inspect("hasError"), false);
    const [magic, shell, postfix, prefix] = await inspect("nodesAt", [
      { point: [0, 2], ancestor: "magic_statement" },
      { point: [1, 2] },
      { point: [2, 2] },
      { point: [3, 2] },
    ]);
    assert.equal(magic.type, "magic_statement");
    assert.equal(shell.type, "shell_statement");
    assert.equal(postfix.type, "help_statement");
    assert.equal(prefix.type, "help_statement");
  });

  it("keeps statements after a magic line intact", async () => {
    await setUp("a = 1\n%cd ..\nb = 2\n");
    assert.equal(await inspect("hasError"), false);
    const [node] = await inspect("nodesAt", [{ point: [2, 0], ancestor: "assignment" }]);
    assert.equal(node.type, "assignment");
    assert.equal(node.row, 2);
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
    assert.equal(await inspect("hasError"), false);
    const { markers, comments } = await inspect("markersAndComments", {
      markers: Array.from({ length: 7 }, (_, row) => [row, 2]),
      comments: [
        [7, 2],
        [8, 12],
      ],
    });
    assert.deepEqual(
      markers.map((entry) => entry.marker),
      ["# %%", "# %%%", "# %%", "# %%", "# %%", "# %%", "# %%"],
    );
    assert.deepEqual(
      markers.map((entry) => entry.metadata),
      [null, "[markdown]", null, null, null, null, null],
    );
    assert.deepEqual(
      markers.map((entry) => entry.name),
      ["Setup", "Details", "markdown Legacy", "markdown", null, "mda title", "[section] title"],
    );

    assert.deepEqual(comments, ["# ordinary comment", "# %% inline comment"]);
  });

  it("exposes module assignments to symbol consumers", async () => {
    await setUp("doc = factory()\n%pwd\nlater = 2\n");
    const captures = await inspect("tags");
    const definitions = captures.filter((capture) => capture.name === "definition.constant");
    assert.deepEqual(
      definitions.map((capture) => capture.text),
      ["doc = factory()", "later = 2"],
    );
  });

  it("keeps bracketed code metadata and unlimited prefixes separate from literal bodies", async () => {
    const spacing = " ".repeat(10000);
    const prefix = `#${spacing}${"%".repeat(5000)}`;
    await setUp(`# %% [raw]\npayload\n${prefix}${spacing}[code] Title${spacing}\nvalue = 1\n`);
    assert.equal(await inspect("hasError"), false);
    const cells = await inspect("rawAndCode", { prefix });
    assert.deepEqual(cells.types, ["raw_cell", "code_cell"]);
    assert.equal(cells.matchesPrefix, true);
    assert.equal(cells.metadata, "[code]");
    assert.equal(cells.name, "Title");
    assert.equal(cells.rawBody, "payload\n");
  });

  it("parses comment-first code cells and Python magic bodies through repeated markers", async () => {
    await setUp("# %% [code]\n# first\nvalue = 1\n# %%\n%%time\n# timed\nnext = 2\n# %%\n# last");
    assert.equal(await inspect("hasError"), false);
    const cells = await inspect("pythonCells");
    assert.deepEqual(cells.comments, ["# first", "# timed", "# last"]);
    assert.equal(cells.bodyType, "python_cell_body");
    assert.equal(
      cells.assignments.find((name) => name === "next"),
      "next",
    );
  });

  it("recovers typed boundaries after an incomplete assignment without treating them as comments", async () => {
    await setUp(
      "# %% Broken\nvalue =\n# %% [markdown]\n# Heading\n# %% [raw]\nraw <bytes>\n# %% [code]\ngood = 1\n",
    );
    assert.equal(await inspect("hasError"), false);
    const cells = await inspect("recoveredCells");
    assert.deepEqual(cells.types, ["code_cell", "markdown_cell", "raw_cell", "code_cell"]);
    assert.equal(cells.markdown, "# Heading\n");
    assert.equal(cells.raw, "raw <bytes>\n");
    assert.equal(cells.last, "good = 1\n");
  });

  it("exposes only named cell markers to symbol consumers", async () => {
    await setUp(
      "# %% Setup\n# %%% [markdown] Details\n# %% markdown Legacy\n# %% markdown\n# %%\n# %% mda title\nvalue = 1\n",
    );
    const captures = await inspect("tags");

    assert.deepEqual(
      captures
        .filter((capture) => capture.name === "definition.cell")
        .map((capture) => capture.text),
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
        .filter((capture) => capture.name === "name" && capture.type === "cell_marker_name")
        .map((capture) => capture.text),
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
    assert.equal(await inspect("hasError"), false);
    const [binary] = await inspect("nodesAt", [{ point: [0, 6], ancestor: "binary_operator" }]);
    assert.equal(binary.type, "binary_operator");
  });

  it("highlights IPython statements with dedicated scopes", async () => {
    await setUp("%matplotlib inline\n!ls\nnp.mean?\n");
    const [magic, shell, help] = await editor.getScopeDescriptorsForBufferPositions([
      [0, 2],
      [1, 1],
      [2, 2],
    ]);
    assert.ok(magic.toString().includes("support.function.magic.ipython"));
    assert.ok(shell.toString().includes("string.unquoted.shell.ipython"));
    assert.ok(help.toString().includes("keyword.operator.help.ipython"));
  });

  it("styles entire cell markers as comments", async () => {
    await setUp("# %%% [markdown] Overview\n");

    const [start, ...rest] = await editor.getScopeDescriptorsForBufferPositions(
      [0, 3, 7, 18].map((column) => [0, column]),
    );
    const commentScope = start.toString();
    assert.ok(commentScope.includes("comment.line.number-sign.cell-marker.ipython"));
    assert.ok(commentScope.includes("punctuation.definition.comment.python"));
    assert.equal(rest.length, 3);
    for (const descriptor of rest)
      assert.equal(
        descriptor.getScopesArray().at(-1),
        "comment.line.number-sign.cell-marker.ipython",
      );
  });

  it("highlights TODO markers in comments and cell titles", async () => {
    await lumine.packages.activatePackage("language-todo");
    await setUp("# TODO comment\n# %% TODO title\n");
    const [comment, title] = await editor.getScopeDescriptorsForBufferPositions([
      [0, 2],
      [1, 5],
    ]);
    assert.ok(comment.getScopesArray().includes("storage.type.class.todo"));
    assert.ok(title.getScopesArray().includes("storage.type.class.todo"));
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
    assert.equal(await inspect("hasError"), false);
    assert.equal(await editor.isFoldableAtBufferRow(0), true);
  });
});
