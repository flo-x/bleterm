import type { CommandVocabulary } from "../session/vocabulary";

export type ParsedInput =
  | { kind: "empty" }
  | { kind: "app"; name: string; args: string[]; rest: string }
  | { kind: "device"; service: string; command: string; argument: string }
  | { kind: "incomplete"; service: string };

/**
 * Parses one input line. Lines starting with "/" are app commands; anything else is
 * `service command [argument]`, where the argument is the rest of the line after the
 * whitespace that follows the command, kept verbatim (spaces and quotes are not special).
 */
export function parseInput(line: string): ParsedInput {
  const text = line.replace(/^\s+/, "");
  if (text === "") return { kind: "empty" };
  if (text.startsWith("/")) {
    const [name = "", ...args] = text.slice(1).trim().split(/\s+/);
    const rest = text.slice(1).replace(/^\S*\s*/, "");
    return { kind: "app", name: name.toLowerCase(), args: args.filter(Boolean), rest };
  }
  const m = /^(\S+)(?:\s+(\S+)(?:\s+([\s\S]*))?)?\s*$/.exec(text);
  if (!m) return { kind: "empty" };
  const [, service, command, argument = ""] = m;
  if (!command) return { kind: "incomplete", service };
  return { kind: "device", service, command, argument };
}

export interface Completion {
  /** Index in the line where the completed word starts. */
  start: number;
  candidates: string[];
}

/** Completes app command names, service names, command names, the service of `/commands` and the subcommand of `/history`. */
export function completeInput(line: string, vocab: CommandVocabulary, appCommands: string[]): Completion {
  const filter = (words: string[], prefix: string) => words.filter((w) => w.startsWith(prefix));

  const app = /^\/(\S*)$/.exec(line);
  if (app) return { start: 1, candidates: filter(appCommands, app[1]) };

  const commandsArg = /^(\/commands\s+)(\S*)$/.exec(line);
  if (commandsArg) return { start: commandsArg[1].length, candidates: filter(vocab.services, commandsArg[2]) };
  const historyArg = /^(\/history\s+)(\S*)$/.exec(line);
  if (historyArg) return { start: historyArg[1].length, candidates: filter(["list", "clear"], historyArg[2]) };
  if (line.startsWith("/")) return { start: line.length, candidates: [] };

  const service = /^(\s*)(\S*)$/.exec(line);
  if (service) return { start: service[1].length, candidates: filter(vocab.services, service[2]) };

  const command = /^(\s*\S+\s+)(\S*)$/.exec(line);
  if (command) {
    const serviceName = command[1].trim();
    return { start: command[1].length, candidates: filter(vocab.lists.get(serviceName) ?? [], command[2]) };
  }
  return { start: line.length, candidates: [] };
}

/**
 * Applies a completion to the line: a single candidate is inserted with a trailing space;
 * several candidates extend the word to their common prefix, or are returned in `options`
 * when the word cannot be extended.
 */
export function applyCompletion(line: string, completion: Completion): { line: string; options: string[] } {
  const { start, candidates } = completion;
  if (candidates.length === 0) return { line, options: [] };
  const head = line.slice(0, start);
  if (candidates.length === 1) return { line: `${head}${candidates[0]} `, options: [] };
  const prefix = commonPrefix(candidates);
  if (prefix.length > line.length - start) return { line: head + prefix, options: [] };
  return { line, options: candidates };
}

function commonPrefix(words: string[]): string {
  let prefix = words[0];
  for (const w of words) {
    while (!w.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  return prefix;
}
