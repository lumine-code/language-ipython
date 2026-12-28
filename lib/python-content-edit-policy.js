// An explicit proof about the IPython scaffold, not a Python indentation
// engine. Only nonstructural edits after an unchanged nonblank prefix are
// admitted. The child Python grammar still decides whether the row dedents.
module.exports = function pythonContentEdit({ before, oldText, newText, after }) {
  // An unmatched bracket can swallow a later cell header. Accept an
  // automatically paired delimiter only when both sides arrive together.
  if (
    !/^[\p{XID_Continue} ]*$/u.test(oldText) ||
    !/^(?:[\p{XID_Continue} .,=+*/-]|\(\)|\[\])*$/u.test(newText)
  )
    return false;
  if (!/\S/.test(before)) return false;
  // Splitting or joining a triple quote or a doubled interpolation brace
  // can turn the next cell marker into string content. An ordinary empty
  // pair of quotes stays eligible for the first character typed inside.
  const adjacent = before.at(-1);
  if ((!oldText || !newText) && adjacent === after[0]) {
    if (adjacent === "{" || adjacent === "}") return false;
    if (
      (adjacent === "'" || adjacent === '"') &&
      (before.at(-2) === adjacent || after[1] === adjacent)
    )
      return false;
  }
  const previous = before + oldText + after;
  // These characters can introduce IPython statements, continuations or
  // another statement. Refuse them even inside strings to keep this proof small.
  if (/[#%!?;\\]/.test(previous)) return false;
  if (!/['"]/.test(after)) return true;
  // The scaffold recognizes f/t/r prefixes at quote openers. Compare their
  // flags at every quote (including closers, conservatively), so ordinary word
  // edits cannot change interpolation or raw-string boundary handling. Three
  // letters already rule out a prefix, keeping long identifiers linear.
  const flags = (line) =>
    [...line.matchAll(/([A-Za-z_]{0,3})['"]/g)].map((match) => {
      const word = match[1].toLowerCase();
      return word.length > 2 ? 0 : Number(/[ft]/.test(word)) + 2 * Number(word.includes("r"));
    });
  const oldFlags = flags(previous),
    newFlags = flags(before + newText + after);
  return oldFlags.length === newFlags.length && oldFlags.every((flag, i) => flag === newFlags[i]);
};

// Only an interior line of a confirmed Python body can use this proof.
// Appending a blank line and a plain identifier cannot introduce an IPython
// delimiter or change a quote prefix on the preceding, untouched line.
module.exports.canStartWordOnNewLine = ({ scopeName, before }) =>
  scopeName === "source.python" &&
  /^[ \t]*[\p{ID_Start}_]/u.test(before) &&
  !/[#%!?;\\`]/.test(before);

// A call or subscript at the end of an ordinary Python expression cannot
// change the owner of the leading identifier on that row. It can change
// later cells, so this is deliberately separate from the range policy.
module.exports.canAppendToWordLine = ({ scopeName, before, newText }) => {
  if (scopeName !== "source.python") return false;
  // Only a previously certified new row can start with an empty prefix.
  if (/^[ \t]*$/.test(before)) return /^[\p{XID_Start}_]\p{XID_Continue}*$/u.test(newText);
  if (
    !/^[()[\]]$/.test(newText) ||
    !/^[ \t]*[\p{XID_Start}_][\p{XID_Continue} \t.,=+*/()[\]-]*$/u.test(before)
  )
    return false;
  if (newText === "(" || newText === "[")
    return /(?:^|[^\p{XID_Continue}])[\p{XID_Start}_]\p{XID_Continue}*$/u.test(before);
  const open = before.lastIndexOf(newText === ")" ? "(" : "[");
  return open >= 0 && !/[()[\]]/.test(before.slice(open + 1));
};
