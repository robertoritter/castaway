// The terminal title says Castaway. Pi writes its own ("π - folder") when a session starts, is
// renamed or is replaced, always through the terminal's setTitle, so the name is changed there
// instead of racing Pi to write last.

interface Titled {
  setTitle(title: string): void;
}

const DONE = Symbol.for("castaway.title");

/** Pi's title with its "π" replaced by Castaway; any other title is unchanged. */
export function castawayTitle(title: string): string {
  return title.replace(/^π(?= - |$)/, "Castaway");
}

/** Makes every title written to this terminal go through castawayTitle. Safe to call again. */
export function nameTerminal(terminal: Titled): void {
  const marked = terminal as Titled & { [DONE]?: true };
  if (marked[DONE]) return;
  marked[DONE] = true;
  const write = terminal.setTitle.bind(terminal);
  terminal.setTitle = (title) => write(castawayTitle(title));
}
