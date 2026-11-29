import { describe, expect, it } from "vitest";
import { CommandVocabulary } from "../session/vocabulary";
import { applyCompletion, completeInput, parseInput } from "./parser";

describe("parseInput", () => {
  it("recognises empty lines and app commands", () => {
    expect(parseInput("   ")).toEqual({ kind: "empty" });
    expect(parseInput("/Connect  2 ")).toEqual({ kind: "app", name: "connect", args: ["2"], rest: "2 " });
    expect(parseInput("/help")).toEqual({ kind: "app", name: "help", args: [], rest: "" });
    expect(parseInput('/send TEXT X "a  b"')).toMatchObject({ name: "send", rest: 'TEXT X "a  b"' });
  });

  it("splits service, command and a verbatim argument", () => {
    expect(parseInput("wifi scan")).toEqual({ kind: "device", service: "wifi", command: "scan", argument: "" });
    expect(parseInput('  sys echo   a  "b c" ')).toEqual({
      kind: "device",
      service: "sys",
      command: "echo",
      argument: 'a  "b c" ',
    });
  });

  it("reports a missing command", () => {
    expect(parseInput("wifi")).toEqual({ kind: "incomplete", service: "wifi" });
  });
});

describe("completeInput", () => {
  const vocab = new CommandVocabulary();
  vocab.applyServiceSelector({ controlId: "CMDSVC", index: 0, items: ["wifi", "sys", "system"] });
  vocab.applyCommandSelector({ controlId: "CMDCMD", index: 0, items: ["scan", "status"] });
  const app = ["help", "connect", "commands", "clear"];

  it("completes app commands", () => {
    expect(completeInput("/c", vocab, app)).toEqual({ start: 1, candidates: ["connect", "commands", "clear"] });
  });

  it("completes services, then the commands of the typed service", () => {
    expect(completeInput("sy", vocab, app)).toEqual({ start: 0, candidates: ["sys", "system"] });
    expect(completeInput("wifi s", vocab, app)).toEqual({ start: 5, candidates: ["scan", "status"] });
    expect(completeInput("sys x", vocab, app).candidates).toEqual([]);
  });

  it("completes the subcommand of /history", () => {
    expect(completeInput("/history ", vocab, app)).toEqual({ start: 9, candidates: ["list", "clear"] });
    expect(completeInput("/history c", vocab, app)).toEqual({ start: 9, candidates: ["clear"] });
    expect(completeInput("/history clear ", vocab, app).candidates).toEqual([]);
  });

  it("completes the service argument of /commands", () => {
    expect(completeInput("/commands w", vocab, app)).toEqual({ start: 10, candidates: ["wifi"] });
  });

  it("does not complete inside an argument", () => {
    expect(completeInput("wifi scan --a", vocab, app).candidates).toEqual([]);
  });
});

describe("applyCompletion", () => {
  it("inserts a single candidate followed by a space", () => {
    expect(applyCompletion("wifi sc", { start: 5, candidates: ["scan"] })).toEqual({ line: "wifi scan ", options: [] });
  });

  it("extends to the common prefix, then offers the options", () => {
    expect(applyCompletion("s", { start: 0, candidates: ["sys", "system"] })).toEqual({ line: "sys", options: [] });
    expect(applyCompletion("sys", { start: 0, candidates: ["sys", "system"] })).toEqual({
      line: "sys",
      options: ["sys", "system"],
    });
  });

  it("leaves the line unchanged without candidates", () => {
    expect(applyCompletion("zz", { start: 0, candidates: [] })).toEqual({ line: "zz", options: [] });
  });
});
