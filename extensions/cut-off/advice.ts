// What the model is told when its response hit the token limit and a tool call came out cut.
// Pi does not run such a call and asks for it again "with complete arguments"; a file too long
// for one response is then cut again. Pure: no Pi imports.

/** How Pi reports a call it did not run because the response was cut. */
const CUT = /was not executed: the response hit the output token limit/;

const PARTS =
  "Write it in parts: one write call with the beginning of the file (up to about 150 lines) and a marker comment, such as PART 2, where the rest goes; " +
  "then one edit call per part, replacing the marker with the next lines and a new marker. The last edit leaves no marker.";

const ADVICE: Record<string, string> = {
  write: `Nothing was written: the response hit the output token limit and this call was cut. Do not send the whole file again, it would be cut again. ${PARTS} Go straight to the first part, without planning again.`,
  edit: "Nothing was changed: the response hit the output token limit and this call was cut. Do not send the same edits again in one call. Send them in parts: one edit call at a time, each with up to about 150 new lines.",
  bash: `Nothing was run: the response hit the output token limit and this command was cut. Do not send it again as it was. If it creates a long file, do not use a command for that. ${PARTS}`,
};

/** The text that replaces Pi's, or undefined when the result is something else. */
export function cutOffAdvice(toolName: string, text: string): string | undefined {
  return CUT.test(text) ? ADVICE[toolName] : undefined;
}
