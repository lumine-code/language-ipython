// Inspect live nodes in their parser's process. Only observations used by
// the grammar specs cross the boundary.
exports.hasError = (context) => context.getRootSyntaxNode().hasError;

function nodeAt(context, point, ancestor) {
  let node = context.getSyntaxNodeAtBufferPosition(point);
  while (node && ancestor && node.type !== ancestor) node = node.parent;
  return node;
}

exports.nodesAt = (context, lookups) =>
  lookups.map(({ point, ancestor }) => {
    const node = nodeAt(context, point, ancestor);
    return { type: node.type, row: node.startPosition.row };
  });

exports.markersAndComments = (context, { markers, comments }) => ({
  markers: markers.map((point) => {
    const node = nodeAt(context, point, "cell_marker");
    return {
      marker: node.childForFieldName("marker").text,
      metadata: node.childForFieldName("metadata")?.text ?? null,
      name: node.childForFieldName("name")?.text ?? null,
    };
  }),
  comments: comments.map((point) => nodeAt(context, point, "comment").text),
});

exports.tags = async (context) => {
  const groups = await context.getGrammarQueryCaptureGroups("tagsQuery");
  return groups.flatMap(({ captures }) =>
    captures.map(({ name, node }) => ({ name, type: node.type, text: node.text })),
  );
};

exports.rawAndCode = (context, { prefix }) => {
  const root = context.getRootSyntaxNode();
  const marker = root.namedChild(1).childForFieldName("marker");
  return {
    types: root.namedChildren.map((node) => node.type),
    matchesPrefix: marker.childForFieldName("marker").text === prefix,
    metadata: marker.childForFieldName("metadata").text,
    name: marker.childForFieldName("name").text,
    rawBody: root.namedChild(0).childForFieldName("body").text,
  };
};

exports.pythonCells = (context) => {
  const python = context
    .getLanguageLayers()
    .find((layer) => layer.depth === 1 && layer.scopeName === "source.python").rootNode;
  const magic = context.getRootSyntaxNode().descendantsOfType("cell_magic")[0];
  return {
    comments: python.descendantsOfType("comment").map((node) => node.text),
    bodyType: magic.childForFieldName("body").type,
    assignments: python
      .descendantsOfType("assignment")
      .map((node) => node.childForFieldName("left").text),
  };
};

exports.recoveredCells = (context) => {
  const children = context.getRootSyntaxNode().namedChildren;
  const cells = children.filter((node) =>
    ["code_cell", "markdown_cell", "raw_cell"].includes(node.type),
  );
  return {
    types: cells.map((node) => node.type),
    markdown: cells[1].childForFieldName("body").text,
    raw: cells[2].childForFieldName("body").text,
    last: children.at(-1).childForFieldName("body").text,
  };
};

exports.magics = (context) => {
  const root = context.getRootSyntaxNode();
  const statements = root.descendantsOfType("magic_statement");
  return {
    hasError: root.hasError,
    help: root.descendantsOfType("help_statement").map((node) => node.text),
    cellCount: root.descendantsOfType("cell_magic").length,
    shell: root.descendantsOfType("shell_statement")[0]?.text,
    firstBody: statements[0]?.childForFieldName("body")?.text,
    statementCount: statements.length,
    pythonBodies: root.descendantsOfType("python_magic_body").map((node) => node.text),
    expressionCount: root.descendantsOfType("magic_expression").length,
  };
};
