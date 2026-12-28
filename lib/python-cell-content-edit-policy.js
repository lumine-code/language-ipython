const words = require("./python-content-edit-policy");
const identifier = /^[\p{XID_Start}_]\p{XID_Continue}*$/u;

function simpleAssignment(after) {
  if (!/^[ \t]*=[ \t]*[\p{XID_Start}_0-9][\p{XID_Continue} \t.,+*/()[\]-]*$/u.test(after))
    return false;
  const closers = [];
  for (const character of after) {
    if (character === "(") closers.push(")");
    else if (character === "[") closers.push("]");
    else if ((character === ")" || character === "]") && closers.pop() !== character) return false;
  }
  return closers.length === 0;
}

// In a Python cell both names leave the scanner at the same assignment.
// The equals sign ends any string prefix. The unchanged suffix admits no
// suite colon, help request, magic or continuation into a later cell.
function pythonCellContentEdit(edit) {
  const { before, oldText, newText, after } = edit;
  if (!oldText || !newText || !/^[ \t]*$/.test(before)) return words(edit);
  return identifier.test(oldText) && identifier.test(newText) && simpleAssignment(after);
}

module.exports = Object.assign(pythonCellContentEdit, words);
