const words = require("./python-content-edit-policy");
const identifier = /^[\p{XID_Start}_]\p{XID_Continue}*$/u;
const commentText = /^#[ \t\p{XID_Continue}.,+*/-]*$/u;
const commentWords = /^[ \t\p{XID_Continue}]*$/u;

function simpleAssignment(after, allowGroup = false) {
  const first = /^[ \t]*=[ \t]*([\p{XID_Start}_0-9]|\(|\[)[\p{XID_Continue} \t.,+*/()[\]-]*$/u.exec(
    after,
  )?.[1];
  if (!first || (!allowGroup && (first === "(" || first === "["))) return false;
  return completeDelimiters(after);
}

function completeDelimiters(text, continuation = false) {
  const closers = [];
  for (const character of text) {
    if (character === "(") closers.push(")");
    else if (character === "[") closers.push("]");
    else if (character === "{") closers.push("}");
    else if (character === ")" || character === "]" || character === "}") {
      if (continuation && !closers.length) continue;
      if (closers.pop() !== character) return false;
    }
  }
  return closers.length === 0;
}

function assignmentOrArgument(code) {
  return (
    code.includes("=") &&
    /^[ \t]*[\p{XID_Start}_][\p{XID_Continue} \t=.,+*/()[\]-]*$/u.test(code) &&
    completeDelimiters(code, true)
  );
}

// The scanner cannot see a new magic, quote prefix or suite colon here.
// Keep the comment plain even when a multiline literal contains this row.
function annotatedAssignment({ before, oldText, newText, after }, comment) {
  if (!commentText.test(after.slice(comment))) return false;
  const rest = after.slice(0, comment);
  if (/^[ \t]*$/.test(before))
    return identifier.test(oldText) && identifier.test(newText) && simpleAssignment(rest);
  // A keyword argument can close a call that started on a previous row.
  // Keep the existing name prefix and every bracket and operator intact.
  return (
    /\p{XID_Continue}$/u.test(before) &&
    /^\p{XID_Continue}*$/u.test(oldText) &&
    /^\p{XID_Continue}*$/u.test(newText) &&
    assignmentOrArgument(before + rest)
  );
}

// In a Python cell both names leave the scanner at the same assignment.
// The equals sign ends any string prefix. The unchanged suffix admits no
// suite colon, help request, magic or continuation into a later cell.
function pythonCellContentEdit(edit) {
  const { before, oldText, newText, after } = edit;
  const hash = before.indexOf("#");
  if (hash >= 0) {
    const code = before.slice(0, hash);
    return (
      (/^[ \t]*$/.test(code) || assignmentOrArgument(code)) &&
      commentText.test(before.slice(hash) + after) &&
      commentWords.test(oldText) &&
      commentWords.test(newText)
    );
  }
  const comment = after.indexOf("#");
  if (comment >= 0) return annotatedAssignment(edit, comment);
  if (!oldText || !newText || !/^[ \t]*$/.test(before)) return words(edit);
  return identifier.test(oldText) && identifier.test(newText) && simpleAssignment(after);
}

module.exports = Object.assign(pythonCellContentEdit, words);

// An outer pair confines any mapping colon to the expression. Check
// its contents separately so an early close cannot introduce a suite.
// Quotes, escapes, IPython markers and doubled braces stay on the parser.
function mappingAssignment(after) {
  const value = /^[ \t]*=[ \t]*(\{[\p{XID_Continue} \t.,+*/:()[\]{}-]*\})[ \t]*$/u.exec(after)?.[1];
  return Boolean(
    value &&
    !value.includes("{{") &&
    !value.includes("}}") &&
    completeDelimiters(value.slice(1, -1)),
  );
}

// Only the leading name on this row needs to stay in Python. Removing
// delimiters elsewhere in the selection can change every subsequent cell.
module.exports.canJoinWordLine = ({ scopeName, before, newText, after }) => {
  if (scopeName !== "source.python" || !/^\p{XID_Continue}+$/u.test(newText)) return false;
  const prefix = /^[ \t]+([\p{XID_Start}_]\p{XID_Continue}*)$/u.exec(before);
  if (!prefix) return false;
  const suffix = /^\p{XID_Continue}*/u.exec(after)[0];
  if (/^(?:case|elif|else|except|finally)$/.test(prefix[1] + newText + suffix)) return false;
  const assignment = after.slice(suffix.length);
  return simpleAssignment(assignment, true) || mappingAssignment(assignment);
};
