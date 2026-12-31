// Tells a curl that only talks to a server on this computer (a dev server being tested) from
// one that may download. Anything not understood here counts as a download, so it asks.

import { parseScript } from "./outside.ts";

/** This computer, with nothing after the port that could name another host (localhost@evil.com). */
const LOCAL_URL = /^(https?:\/\/)?(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0\.0\.0\.0|\[::1\])(:\d{1,5})?([/?#]|$)/i;
/** Every place the word curl could be run from, in the raw text. */
const CURL = /(?<![^\s;&|(`])curl(?!\S)/g;
/** Words of the shell that may come before a command. */
const KEYWORD = /^(if|then|elif|else|while|until|do|!|time)$/;

const SHORT_FLAGS = "sSfivIkgGN#46";
const SHORT_VALUES = "XdHowmAubc";
const LONG_FLAGS = /^--(silent|show-error|fail|fail-with-body|include|verbose|head|insecure|globoff|get|no-buffer|no-progress-meter|compressed|retry-connrefused|retry-all-errors)$/;
const LONG_VALUES = /^--(request|data|data-raw|data-binary|header|output|write-out|max-time|connect-timeout|retry|retry-delay|retry-max-time|user-agent|user|cookie|cookie-jar)$/;

/** A value that makes curl read or write a file the path rules do not see: "@file", "%output{file}". */
function namesFile(option: string, value: string): boolean {
  if (/^(-d|--data|--data-binary|-H|--header|-w|--write-out)$/.test(option) && value.startsWith("@")) return true;
  return /^(-w|--write-out)$/.test(option) && value.includes("%output");
}

/** True when these arguments send curl to this computer only. Redirects (-L), proxies and config files are not accepted. */
function local(args: string[]): boolean {
  let urls = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-")) {
      if (!LOCAL_URL.test(arg)) return false;
      urls++;
      continue;
    }
    let option = "";
    let attached = "";
    if (arg.startsWith("--")) {
      if (LONG_FLAGS.test(arg)) continue;
      if (!LONG_VALUES.test(arg)) return false;
      option = arg;
    } else {
      // Short options may be joined, the last one with its value: -sSo out.txt, -XPOST.
      let k = 1;
      while (k < arg.length && SHORT_FLAGS.includes(arg[k] ?? "")) k++;
      if (k === arg.length && k > 1) continue;
      if (k === arg.length || !SHORT_VALUES.includes(arg[k] ?? "")) return false;
      option = `-${arg[k]}`;
      attached = arg.slice(k + 1);
      // The path rules read a value of its own, not one joined to its option.
      if (/^-[obc]$/.test(option) && attached) return false;
    }
    const value = attached || args[++i];
    if (value === undefined || namesFile(option, value)) return false;
  }
  return urls > 0;
}

/** True when the script runs curl, and every curl in it only reaches this computer. */
export function onlyLocalCurl(command: string): boolean {
  let found = 0;
  for (const { words } of parseScript(command).commands) {
    const all = words.filter((w) => !w.redirect);
    while (all[0] && KEYWORD.test(all[0].text)) all.shift();
    if (all[0]?.text !== "curl") continue;
    // A variable or a substitution may hold another address.
    if (all.some((w) => w.substituted || w.brace || w.text.includes("$"))) return false;
    if (!local(all.slice(1).map((w) => w.text))) return false;
    found++;
  }
  // One that was not read as a command (xargs curl, $(curl ...), a script in quotes) is not known.
  return found > 0 && found === [...command.matchAll(CURL)].length;
}
