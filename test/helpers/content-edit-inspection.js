// Run beside either parser owner and return data, never syntax handles.
exports.layers = (context) =>
  context
    .getLanguageLayers()
    .slice(1)
    .map(({ scopeName, ranges }) => ({
      scopeName,
      ranges: ranges.map((range) => range.serialize()),
    }));

exports.sample = (context) => {
  const root = context.getRootSyntaxNode();
  return {
    hasError: root.hasError,
    magics: root.descendantsOfType("cell_magic").map((node) => {
      const token = node.child(0);
      return { type: token.type, isNamed: token.isNamed };
    }),
  };
};
