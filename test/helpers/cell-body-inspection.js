// Keep native nodes and queries with their parser. All fixtures inspected
// here are small. The large scanner diagnostic reads its own parser directly.
const pythonScope = "source.python";
const pythonLayers = (context) =>
  context
    .getLanguageLayers()
    .filter(({ depth, scopeName }) => depth === 1 && scopeName === pythonScope);

exports.ownership = (context) => ({
  layers: context
    .getLanguageLayers()
    .filter(({ depth }) => depth > 0)
    .map(({ scopeName, ranges }) => [scopeName, ranges.map((range) => range.serialize())]),
  markers: context
    .getRootSyntaxNode()
    .descendantsOfType("cell_marker")
    .map((node) => node.text),
});

exports.cells = (context) => {
  const root = context.getRootSyntaxNode();
  const scopes = context
    .getLanguageLayers()
    .filter(({ depth }) => depth === 1)
    .map(({ scopeName }) => scopeName);
  return {
    hasError: root.hasError,
    types: root.namedChildren.map((node) => node.type),
    markers: root.descendantsOfType("cell_marker").map((node) => node.text),
    rawCount: root.descendantsOfType("raw_cell").length,
    firstBody: root.namedChild(0)?.childForFieldName("body")?.text ?? null,
    magicBodyType: root.descendantsOfType("cell_magic")[0]?.childForFieldName("body")?.type,
    bodyScopes: scopes.filter((scope) => scope !== pythonScope),
    pythonScope: scopes.find((scope) => scope === pythonScope),
  };
};

exports.headers = (context) => {
  const root = context.getRootSyntaxNode();
  const python = pythonLayers(context)[0].rootNode;
  return {
    hasError: root.hasError,
    cells: root.namedChildren.map((node) => {
      const marker = node.childForFieldName("marker");
      return {
        type: node.type,
        marker: marker.text,
        token: marker.childForFieldName("marker").text,
        metadata: marker.childForFieldName("metadata")?.text ?? null,
        body: node.childForFieldName("body")?.text ?? null,
      };
    }),
    pythonError: python.hasError,
    comments: python.descendantsOfType("comment").map((node) => node.text),
    assignments: python.descendantsOfType("assignment").length,
    pythonCount: context.getLanguageLayers().filter(({ scopeName }) => scopeName === pythonScope)
      .length,
  };
};

exports.annotations = (context) => {
  const root = context.getRootSyntaxNode();
  const python = pythonLayers(context)[0].rootNode;
  return {
    ...exports.cells(context),
    legacy: root
      .descendantsOfType("cell_marker")
      .filter((node) => node.childForFieldName("marker").text === "#%%")
      .map((node) => ({
        name: node.childForFieldName("name").text,
        metadata: node.childForFieldName("metadata")?.text ?? null,
        row: node.startPosition.row,
      })),
    comments: python.descendantsOfType("comment").map((node) => node.text),
    markdown: root.descendantsOfType("markdown_cell")[0].childForFieldName("body").text,
    raw: root.descendantsOfType("raw_cell")[0].childForFieldName("body").text,
  };
};

exports.python = (context, points = []) => {
  const root = context.getRootSyntaxNode();
  const layers = pythonLayers(context);
  const { rootNode, ranges } = layers[0];
  return {
    hasError: root.hasError,
    nativeNodesInScaffold: root.descendantsOfType([
      "assignment",
      "function_definition",
      "identifier",
    ]).length,
    magicStatements: root.descendantsOfType("magic_statement").length,
    count: layers.length,
    pythonError: rootNode.hasError,
    firstFunction: rootNode.descendantsOfType("function_definition")[0]?.childForFieldName("name")
      ?.text,
    assignments: rootNode
      .descendantsOfType("assignment")
      .map((node) => node.childForFieldName("left").text),
    contains: points.map((point) => ranges.some((range) => range.containsPoint(point))),
  };
};

exports.constants = async (context) => {
  const groups = await context.getGrammarQueryCaptureGroups("tagsQuery");
  return groups
    .flatMap((group) => group.captures)
    .filter((capture) => capture.name === "definition.constant")
    .map((capture) => capture.node.text);
};
