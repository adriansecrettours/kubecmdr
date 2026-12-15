import { revision } from "./github.mjs";
export class InvalidDeclaration extends Error {}
function verify(ok) {
  if (!ok) throw new InvalidDeclaration("Unverified review evidence");
}
// The signature and maintainer identity of the exact head are checked first.
export function declaration(rev, maintainerId, message) {
  const field = (name, optional = false) => {
    const values = message
      .split(/\r?\n/)
      .filter((x) => x.startsWith(name + ":"))
      .map((x) => x.slice(name.length + 1).trim());
    if (optional && !values.length) return undefined;
    verify(values.length === 1 && values[0]);
    return values[0];
  };
  verify(field("Review-OpenAI") === "allow");
  const impact = field("Review-Impact");
  verify(["visible", "internal"].includes(impact));
  return {
    ...revision(rev),
    maintainerId,
    visible: impact === "visible",
    documentation: field("Review-Docs"),
    correction: field("Review-Correction", true),
  };
}
