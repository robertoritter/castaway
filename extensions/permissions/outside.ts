// Finds the path a shell command names outside the project. Judged before any grant, because
// "allow everything in this project" and saved rules only ever cover the project itself.
//
// This reads the command's text. A path built while the command runs (a variable other than
// $HOME, $PWD and $TMPDIR, or code inside a script) is not recognized.

import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { realPath, shellPath, within } from "../shared/paths.ts";
import { inTemp, removes, type TempFolder } from "./temp.ts";

interface Word {
  text: string;
  /** Has a "{" outside quotes: the shell may expand it into several words. */
  brace: boolean;
  /** Set for the target of a redirection. */
  redirect: boolean;
  /** Part of it comes from $(...), $((...)) or backticks, so the text is incomplete. */
  substituted?: boolean;
}

interface Command {
  words: Word[];
  /** What separates it from the next command: && || | ; & ( ) a new line, or "" at the end. */
  next: string;
  /** Text given on its standard input by << or <<<. */
  input: string[];
}

interface Script {
  commands: Command[];
  /** Commands inside $(...) and backticks. */
  nested: string[];
}

/** The text of $(...) starting at the "(", and the index of its ")". */
function substitution(text: string, open: number): { inner: string; end: number } {
  let depth = 0;
  let quote = "";
  for (let i = open; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (ch === "\\" && quote !== "'") i++;
    else if (quote) quote = ch === quote ? "" : quote;
    else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return { inner: text.slice(open + 1, i), end: i };
  }
  return { inner: text.slice(open + 1), end: text.length };
}

/**
 * What runs inside $(...), given the text between its parentheses. In $((...)) that is
 * arithmetic, where "/" divides: only the substitutions in it run. As in bash, it is arithmetic
 * only when both pairs close together: "$((cat /x) | wc)" is a command.
 */
function runs(inner: string): string[] {
  if (!inner.startsWith("(") || substitution(inner, 0).end !== inner.length - 1 || !inner.endsWith(")")) return [inner];
  return substitutionsIn(inner.slice(1, -1));
}

/** The substitutions in text the shell expands but does not run, such as a here-document. */
function substitutionsIn(text: string): string[] {
  const found = [...text.matchAll(/`([^`]*)`/g)].map((m) => m[1] ?? "");
  for (let i = text.indexOf("$("); i >= 0; i = text.indexOf("$(", i + 2)) found.push(...runs(substitution(text, i + 1).inner));
  return found;
}

/** Splits a script into commands and words the way bash does, as far as paths need it. */
export function parseScript(source: string): Script {
  const c = source.replace(/\r\n/g, "\n");
  const commands: Command[] = [];
  const nested: string[] = [];
  let command: Command = { words: [], next: "", input: [] };
  let word: Word | undefined;
  let redirect = false;
  let hereString = false;
  let pending: { end: string; tabs: boolean; quoted: boolean; to: Command }[] = [];

  const add = (text: string): void => {
    word ??= { text: "", brace: false, redirect: false };
    word.text += text;
  };
  const substitute = (): void => {
    add("");
    if (word) (word as Word).substituted = true;
  };
  const endWord = (): void => {
    if (!word) return;
    if (hereString) command.input.push(word.text);
    else command.words.push({ ...word, redirect });
    word = undefined;
    redirect = false;
    hereString = false;
  };
  const endCommand = (next: string): void => {
    endWord();
    redirect = false;
    command.next = next;
    commands.push(command);
    command = { words: [], next: "", input: [] };
  };

  for (let i = 0; i < c.length; i++) {
    const ch = c[i] ?? "";
    const after = c[i + 1] ?? "";
    if (ch === "\\") {
      if (after !== "\n") add(after);
      i++;
    } else if (ch === "'" || (ch === "$" && after === "'")) {
      const ansi = ch === "$";
      if (ansi) i++;
      add("");
      for (i++; i < c.length && c[i] !== "'"; i++) {
        if (ansi && c[i] === "\\") i++;
        add(c[i] ?? "");
      }
    } else if (ch === '"') {
      add("");
      for (i++; i < c.length && c[i] !== '"'; i++) {
        if (c[i] === "\\" && /[$`"\\\n]/.test(c[i + 1] ?? "")) {
          i++;
          if (c[i] !== "\n") add(c[i] ?? "");
        } else if (c[i] === "$" && c[i + 1] === "(") {
          const { inner, end } = substitution(c, i + 1);
          nested.push(...runs(inner));
          substitute();
          i = end;
        } else if (c[i] === "`") {
          const end = c.indexOf("`", i + 1);
          nested.push(c.slice(i + 1, end < 0 ? c.length : end));
          substitute();
          i = end < 0 ? c.length : end;
        } else add(c[i] ?? "");
      }
    } else if (ch === "$" && after === "(") {
      const { inner, end } = substitution(c, i + 1);
      nested.push(...runs(inner));
      substitute();
      i = end;
    } else if (ch === "`") {
      const end = c.indexOf("`", i + 1);
      nested.push(c.slice(i + 1, end < 0 ? c.length : end));
      substitute();
      i = end < 0 ? c.length : end;
    } else if (ch === "#" && !word) {
      while (i + 1 < c.length && c[i + 1] !== "\n") i++;
    } else if (c.startsWith("<<<", i)) {
      endWord();
      hereString = true;
      i += 2;
    } else if (c.startsWith("<<", i)) {
      endWord();
      const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|(\\?)([^\s;&|<>()]+))/.exec(c.slice(i));
      if (m) {
        pending.push({ end: m[2] ?? m[3] ?? m[5] ?? "", tabs: m[1] === "-", quoted: m[5] === undefined || m[4] === "\\", to: command });
        i += m[0].length - 1;
      } else i++;
    } else if (ch === ">" || ch === "<" || (ch === "&" && after === ">")) {
      // The number in "2>" is not an argument.
      if (word && /^\d+$/.test((word as Word).text)) word = undefined;
      endWord();
      if (ch === "&") i++;
      redirect = true;
      if (/[>|]/.test(c[i + 1] ?? "")) i++;
      else if (c[i + 1] === "&") {
        i++;
        const fd = /^(\d+|-)/.exec(c.slice(i + 1));
        if (fd) {
          i += fd[0].length;
          redirect = false;
        }
      }
    } else if (ch === "\n") {
      endCommand("\n");
      for (const doc of pending) {
        const body: string[] = [];
        while (i + 1 < c.length) {
          const stop = c.indexOf("\n", i + 1);
          const line = c.slice(i + 1, stop < 0 ? c.length : stop);
          i = stop < 0 ? c.length : stop;
          if ((doc.tabs ? line.replace(/^\t+/, "") : line) === doc.end) break;
          body.push(line);
        }
        doc.to.input.push(body.join("\n"));
        if (!doc.quoted) nested.push(...substitutionsIn(body.join("\n")));
      }
      pending = [];
    } else if (";&|()".includes(ch)) {
      const two = ch !== ";" && after === ch && ch !== "(" && ch !== ")";
      if (two) i++;
      endCommand(two ? ch + ch : ch);
    } else if (/\s/.test(ch)) endWord();
    else {
      add(ch);
      if (ch === "{" && word) (word as Word).brace = true;
    }
  }
  endCommand("");
  return { commands: commands.filter((x) => x.words.length > 0 || x.input.length > 0), nested };
}

/** The place a path really leads to, following links one part at a time as the system does. */
export function follow(folder: string, path: string): string {
  const start = isAbsolute(path) ? parse(path).root : realPath(folder);
  const parts = (isAbsolute(path) ? path.slice(start.length) : path).split(/[\\/]/).filter((p) => p !== "" && p !== ".");
  let at = start;
  let links = 0;
  while (parts.length > 0) {
    const part = parts.shift() ?? "";
    if (part === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, part);
    let link: string | undefined;
    try {
      // A link to something that does not exist yet still decides where a new file lands.
      if (lstatSync(next).isSymbolicLink() && ++links <= 40) link = readlinkSync(next);
    } catch {
      // does not exist, or cannot be read
    }
    if (link === undefined) at = next;
    else {
      if (isAbsolute(link)) at = parse(link).root;
      parts.unshift(...(isAbsolute(link) ? link.slice(at.length) : link).split(/[\\/]/).filter((p) => p !== "" && p !== "."));
    }
  }
  return realPath(at);
}

const DEVICES = /^\/dev\/(null|zero|u?random|tty|std(in|out|err)|fd\/\d+)$/;
const SYSTEM_BIN = /^\/(usr\/(local\/)?)?s?bin\/[^/]+$/;
const SHELL = /^(ba|z|da|k)?sh(\.exe)?$/;
/** Words that come before the command that really runs. */
const PREFIX = /^(if|then|elif|else|while|until|do|!|\{|time|sudo|env|nohup|exec|command|builtin)$/;
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
/** The first plain argument of these is a pattern or a small program, e.g. grep "/api/" src. */
const PATTERN_FIRST = /^([ef]?grep|rg|sed|g?awk)$/;
/** Options that give the pattern another way, or make rg take only paths. */
const PATTERN_OPTION = /^(-[A-Za-z]*[ef]|--(regexp|file|expression|files|type-list)\b)/;
/** Commands that take a separator, which may be "/". */
const SEPARATOR = /^(cut|g?awk|sort|paste|column)$/;
const PRINTS = /^(echo|printf)$/;
const READS = /^(cd|ls|cat|head|tail|wc|grep|rg|file|stat|diff|od|hexdump|cut|basename|dirname|realpath)$/;
const FIND_ACTS = /^-(exec|execdir|delete|ok|okdir|fprint0?|fprintf|fls)$/;

/** A word as a path, with the variables whose value is known here. */
function asPath(text: string): string {
  let path = text
    .replace(/\$(HOME\b|\{HOME\})/g, () => homedir())
    .replace(/\$(TMPDIR\b|\{TMPDIR\})/g, () => tmpdir())
    .replace(/\$(PWD\b|\{PWD\})/g, ".");
  if (/^file:\/\//.test(path)) {
    try {
      return fileURLToPath(path);
    } catch {
      return "/";
    }
  }
  if (/^~([\\/]|$)/.test(path)) path = join(homedir(), path.slice(1));
  else if (path.startsWith("~")) path = "/"; // another user's home, or a remembered folder
  return shellPath(path);
}

/** The paths one word may carry: itself, an option's value, the pieces of a brace list. */
function pathsIn(word: Word): string[] {
  const { text } = word;
  if (/^(?!file:)[A-Za-z][\w+.-]+:\/\//.test(text)) return [];
  const found = [text];
  const value = /^[-\w.]+\+?=(.*)$/s.exec(text)?.[1];
  if (value) found.push(value);
  if (/^-[A-Za-z][^=]/.test(text)) found.push(text.slice(2)); // -I../include
  if (word.brace) found.push(...text.split(/[{},]/));
  return found.filter((x) => x !== "");
}

function inPath(command: string): boolean {
  return (process.env.PATH ?? "").split(delimiter).some((dir) => isAbsolute(dir) && resolve(dir) === dirname(resolve(command)));
}

/**
 * The first path in the command that leads outside the project, as written, or undefined.
 * Folders in `readable` may be read, never changed. Those in `temps` were allowed for the
 * session (see temp.ts).
 */
export function outsidePath(command: string, root: string, readable: readonly string[] = [], temps: readonly TempFolder[] = []): string | undefined {
  return outsideFrom(command, root, readable, temps, 0, [resolve(root)]);
}

function outsideFrom(command: string, root: string, readable: readonly string[], temps: readonly TempFolder[], depth: number, start: string[]): string | undefined {
  if (depth > 5) return command;
  const realRoot = realPath(root);
  const inside = (folder: string, path: string): boolean => within(realRoot, follow(folder, path));
  const { commands, nested } = parseScript(command);

  // Every folder the script may be in, and the ones the current command may be in: after
  // "cd x &&" that is x alone; after "cd x;" the cd may have failed.
  const all = new Set(start);
  let now = [...start];

  for (const { words, next, input } of commands) {
    const args = words.filter((w) => !w.redirect);
    while (args[0] && (PREFIX.test(args[0].text) || ASSIGNMENT.test(args[0].text))) args.shift();
    const program = args[0];
    const name = basename(program?.text ?? "");

    const reads =
      READS.test(name) ||
      (name === "find" && !args.some((w) => FIND_ACTS.test(w.text))) ||
      (name === "sed" && args[1]?.text === "-n" && /^[\d,$]+p$/.test(args[2]?.text ?? ""));
    // Any word counts, not only the first: "xargs rm", "find … -delete".
    const removing = removes(args.map((w) => basename(w.text))) || (name === "find" && !reads);
    const pattern =
      PATTERN_FIRST.test(name) && !args.some((w) => PATTERN_OPTION.test(w.text)) ? args.slice(1).find((w) => !w.text.startsWith("-")) : undefined;

    for (const word of words) {
      if (word === program) {
        const path = asPath(word.text);
        if (!/[\\/]/.test(path) || SYSTEM_BIN.test(path) || (isAbsolute(path) && inPath(path))) continue;
        // A virtual environment's python is a link to one outside; what counts is where it is named.
        const named = (folder: string): boolean => within(resolve(root), resolve(folder, path)) || within(realRoot, resolve(folder, path));
        if (now.every((f) => (/(^|[\\/])\.\.([\\/]|$)/.test(path) ? inside(f, path) : named(f)) || inTemp(follow(f, path), temps, false))) continue;
        return word.text;
      }
      // Printed text is not a path, unless another command receives it.
      if (!word.redirect && PRINTS.test(name) && /^(&&|\|\||;|\n|)$/.test(next) && args.includes(word)) continue;
      for (const piece of pathsIn(word)) {
        if (piece === "/" && SEPARATOR.test(name)) continue;
        const path = asPath(piece);
        if (DEVICES.test(path)) continue;
        if (word === pattern && !now.some((f) => existsSync(resolve(f, path)))) continue;
        for (const folder of now) {
          if (inside(folder, path)) continue;
          const target = follow(folder, path);
          if (inTemp(target, temps, removing)) continue;
          if (reads && !word.redirect && readable.some((r) => existsSync(r) && within(realPath(r), target))) continue;
          return piece;
        }
      }
    }

    // sh -c '...' and scripts given on standard input are commands of their own.
    const shell = args.findIndex((w) => SHELL.test(basename(w.text)));
    const scripts = name === "eval" ? [args.slice(1).map((w) => w.text).join(" ")] : [];
    if (shell >= 0) {
      const flag = args.findIndex((w, i) => i > shell && /^-[A-Za-z]*c$/.test(w.text));
      const script = flag < 0 ? undefined : args[flag + 1]?.text;
      if (script !== undefined) scripts.push(script);
      scripts.push(...input);
    }
    for (const script of scripts) {
      const found = outsideFrom(script, root, readable, temps, depth + 1, now);
      if (found !== undefined) return found;
    }

    if (name === "cd" || name === "pushd") {
      const target = args.slice(1).find((w) => !/^-[A-Za-z]/.test(w.text))?.text;
      // Alone, cd goes home; "cd -" goes to a folder that is not known here.
      if (name === "cd" && (target === undefined || target === "-")) return target === undefined ? "cd" : "cd -";
      if (target !== undefined) {
        const path = asPath(target);
        const moved = now.map((f) => resolve(f, path)); // cd takes ".." from the name, not from where a link leads
        const out = moved.find((f) => !within(realRoot, realPath(f)) && !inTemp(realPath(f), temps, false));
        if (out !== undefined && !(reads && readable.some((r) => existsSync(r) && within(realPath(r), realPath(out))))) return target;
        for (const folder of moved) all.add(folder);
        now = next === "&&" ? moved : [...all];
        continue;
      }
    }
    if (next !== "&&") now = [...all];
  }

  for (const inner of nested) {
    const found = outsideFrom(inner, root, readable, temps, depth + 1, [...all]);
    if (found !== undefined) return found;
  }
  return undefined;
}
