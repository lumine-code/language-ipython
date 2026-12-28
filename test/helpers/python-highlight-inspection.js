// Raw capture counts include candidates rejected by scope resolution. Run
// the original highlight query on the injected tree, beside its parser.
async function rawCaptures(context, { startRow, endRow }) {
  const layer = context
    .getLanguageLayers()
    .find(({ depth, scopeName }) => depth === 1 && scopeName === "source.python");
  if (!layer?.rootNode) throw new Error("Missing IPython's Python injection");

  // The node predicate receives the grammar that owns the current tree.
  let grammar;
  context.getSyntaxNodeAtBufferPosition(layer.rootNode.startPosition, (node, owner) => {
    if (node.tree !== layer.rootNode.tree || owner.scopeName !== layer.scopeName) return false;
    grammar = owner;
    return true;
  });
  if (!grammar) throw new Error("Missing Python highlight grammar");
  const query = await grammar.getQuery("highlightsQuery");
  context.signal.throwIfAborted();
  const options =
    startRow == null
      ? undefined
      : {
          startPosition: new context.Point(startRow, 0),
          endPosition: new context.Point(endRow, 0),
        };
  return query.captures(layer.rootNode, options);
}

exports.captureRows = async (context, params) => {
  const captures = await rawCaptures(context, params);
  return captures.map(({ name, node }) => {
    const capture = { name, row: node.startPosition.row };
    if (name === params.textFor) capture.text = node.text;
    return capture;
  });
};

exports.captureBudget = async (context, params) => {
  const captures = await rawCaptures(context, params);
  const ids = new Set();
  let prefixes = 0;
  let singleToken = true;
  for (let i = 0; i < captures.length; i++) {
    if (i && i % 4096 === 0) {
      await new Promise((resolve) => setImmediate(resolve));
      context.signal.throwIfAborted();
    }
    const { name, node } = captures[i];
    if (name !== "_IGNORE_.stringStart") continue;
    prefixes++;
    ids.add(node.id);
    if (node.type !== "string_start" || node.endIndex - node.startIndex !== 1) singleToken = false;
  }
  return { count: captures.length, prefixes, distinctPrefixes: ids.size, singleToken };
};

exports.formatSpecifier = (context, { position }) => {
  let node;
  if (position) {
    node = context.getSyntaxNodeAtBufferPosition(position);
    while (node && node.type !== "format_specifier") node = node.parent;
  } else {
    node = context.getRootSyntaxNode().descendantsOfType("format_specifier")[0];
  }
  if (!node) throw new Error("Missing Python format specifier");
  return { text: node.text, range: node.range.serialize() };
};
