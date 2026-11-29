import { describe, expect, it } from "vitest";
import { FileReadError, type FileRef, type FileSource } from "./fileSource";
import { describeReadFailure, prepareRestart } from "./restart";

const REF: FileRef = { kind: "path", path: "/home/me/fw.bin" };
const entry = { fileName: "fw.bin", size: 1000, fileRef: REF };

function source(read: FileSource["read"], canReopen = true): FileSource {
  return { canReopen, read, pick: async () => null, retain: async () => undefined };
}

describe("prepareRestart", () => {
  it("reads the file again and returns its current contents", async () => {
    const reads: FileRef[] = [];
    const plan = await prepareRestart(
      entry,
      source(async (ref) => {
        reads.push(ref);
        return { name: "fw.bin", bytes: new Uint8Array(1000) };
      }),
    );
    expect(reads).toEqual([REF]);
    expect(plan).toMatchObject({ kind: "ready", ref: REF, note: "" });
    expect(plan.kind === "ready" && plan.file.bytes.length).toBe(1000);
  });

  it("notes that the size changed, and still returns the new contents", async () => {
    const plan = await prepareRestart(entry, source(async () => ({ name: "fw.bin", bytes: new Uint8Array(1200) })));
    expect(plan.kind).toBe("ready");
    expect(plan.kind === "ready" && plan.note).toBe("fw.bin has changed since the last upload: it was 1000 bytes, it is now 1200 bytes.");
    expect(plan.kind === "ready" && plan.file.bytes.length).toBe(1200);
  });

  it("fails, with a message for the screen, when the file no longer exists", async () => {
    const plan = await prepareRestart(
      entry,
      source(async () => {
        throw new FileReadError("missing", "No such file");
      }),
    );
    expect(plan).toEqual({
      kind: "failed",
      message: "fw.bin no longer exists where it was (it was removed, moved or renamed). The upload was not started.",
    });
  });

  it("says what is wrong for each other failure", async () => {
    const fail = (reason: "denied" | "forgotten" | "unreadable") =>
      prepareRestart(
        entry,
        source(async () => {
          throw new FileReadError(reason, "details");
        }),
      );
    expect(await fail("denied")).toMatchObject({ kind: "failed", message: expect.stringContaining("permission was not given") });
    expect(await fail("forgotten")).toMatchObject({ kind: "failed", message: expect.stringContaining("no longer remembers") });
    expect(await fail("unreadable")).toMatchObject({ kind: "failed", message: expect.stringContaining("details") });
  });

  it("reports any other error as unreadable", async () => {
    const plan = await prepareRestart(
      entry,
      source(async () => {
        throw new Error("boom");
      }),
    );
    expect(plan).toEqual({ kind: "failed", message: "fw.bin could not be read: boom" });
  });

  it("asks the user to choose the file when there is no reference or the browser cannot reopen files", async () => {
    let called = false;
    const read: FileSource["read"] = async () => {
      called = true;
      return { name: "x", bytes: new Uint8Array() };
    };
    const withoutRef = await prepareRestart({ fileName: "fw.bin", size: 1 }, source(read));
    const cannot = await prepareRestart(entry, source(read, false));
    for (const plan of [withoutRef, cannot]) {
      expect(plan).toEqual({
        kind: "choose",
        message: "This browser cannot reopen files by itself: choose fw.bin again, then press Send.",
      });
    }
    expect(called).toBe(false);
  });
});

describe("describeReadFailure", () => {
  it("names the file in every message", () => {
    for (const reason of ["missing", "denied", "forgotten", "unreadable"] as const) {
      expect(describeReadFailure(new FileReadError(reason, "x"), "my file.bin")).toContain("my file.bin");
    }
  });
});
