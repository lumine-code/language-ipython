const words = require("./python-content-edit-policy");
const identifier = /^[\p{XID_Start}_]\p{XID_Continue}*$/u;
const commentText = /^#[ \t\p{XID_Continue}.,+*/-]*$/u;
const commentWords = /^[ \t\p{XID_Continue}]*$/u;

function simpleAssignment(after) {
  return (
    /^[ \t]*=[ \t]*[\p{XID_Start}_0-9][\p{XID_Continue} \t.,+*/()[\]-]*$/u.test(after) &&
    completeDelimiters(after)
  );
}

function completeDelimiters(text, continuation = false) {
  const closers = [];
  for (const character of text) {
    if (character === "(") closers.push(")");
    else if (character === "[") closers.push("]");
    else if (character === ")" || character === "]") {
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
