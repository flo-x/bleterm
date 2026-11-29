import { describe, expect, it } from "vitest";
import { FileReadError } from "../core/transfer/fileSource";
import type { HandleStore } from "./handleStore";
import { createWebFileSource, type FileHandleLike } from "./webFiles";

function memoryStore(): HandleStore & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    put: async (id, h) => void map.set(id, h),
    get: async (id) => map.get(id),
    delete: async (id) => void map.delete(id),
    keys: async () => [...map.keys()],
  };
}

class Domish extends Error {
  constructor(name: string, message = name) {
    super(message);
    this.name = name;
  }
}

/** A file on a pretend disk that the tests can change or remove. */
function disk(content: string, name = "fw.bin") {
  const state = { content, removed: false, permission: "granted", prompts: 0 };
  const handle: FileHandleLike = {
    async getFile() {
      if (state.removed) throw new Domish("NotFoundError", "A requested file or directory could not be found");
      return new File([state.content], name);
    },
    async queryPermission() {
      return state.permission;
    },
    async requestPermission() {
      state.prompts++;
      return state.permission === "prompt" ? "granted" : state.permission;
    },
  };
  return { state, handle };
}

const inputNever = async () => {
  throw new Error("the plain file input must not be used here");
};

describe("web file source with the File System Access API", () => {
  it("picks a file, remembers its handle, and reads it", async () => {
    const { handle } = disk("hello");
    const store = memoryStore();
    const source = createWebFileSource({ showOpenFilePicker: async () => [handle], store, chooseWithInput: inputNever, newId: () => "id-1" });
    expect(source.canReopen).toBe(true);
    const picked = await source.pick();
    expect(picked).toMatchObject({ name: "fw.bin", size: 5, ref: { kind: "handle", id: "id-1" } });
    expect(store.map.get("id-1")).toBe(handle);
    expect(new TextDecoder().decode((await picked!.read()).bytes)).toBe("hello");
  });

  it("reads the file again as it is now, with its new size", async () => {
    const { handle, state } = disk("hello");
    const source = createWebFileSource({ showOpenFilePicker: async () => [handle], store: memoryStore(), chooseWithInput: inputNever, newId: () => "id-1" });
    const picked = (await source.pick())!;
    state.content = "hello, changed";
    const again = await source.read(picked.ref!);
    expect(new TextDecoder().decode(again.bytes)).toBe("hello, changed");
    expect(again.bytes.length).toBe(14);
  });

  it("reports a file that was removed as missing", async () => {
    const { handle, state } = disk("hello");
    const source = createWebFileSource({ showOpenFilePicker: async () => [handle], store: memoryStore(), chooseWithInput: inputNever, newId: () => "id-1" });
    const picked = (await source.pick())!;
    state.removed = true;
    await expect(source.read(picked.ref!)).rejects.toMatchObject({ reason: "missing" });
    await expect(picked.read()).rejects.toMatchObject({ reason: "missing" });
  });

  it("asks for permission again after a restart, and carries on when it is given", async () => {
    const { handle, state } = disk("hello");
    const store = memoryStore();
    await store.put("id-1", handle);
    state.permission = "prompt";
    const source = createWebFileSource({ showOpenFilePicker: async () => [], store, chooseWithInput: inputNever });
    const file = await source.read({ kind: "handle", id: "id-1" });
    expect(file.bytes.length).toBe(5);
    expect(state.prompts).toBe(1);
  });

  it("reports refused permission as denied, and does not read", async () => {
    const { handle, state } = disk("hello");
    const store = memoryStore();
    await store.put("id-1", handle);
    state.permission = "denied";
    const source = createWebFileSource({ showOpenFilePicker: async () => [], store, chooseWithInput: inputNever });
    await expect(source.read({ kind: "handle", id: "id-1" })).rejects.toMatchObject({ reason: "denied" });
  });

  it("reports a handle the browser no longer holds as forgotten", async () => {
    const source = createWebFileSource({ showOpenFilePicker: async () => [], store: memoryStore(), chooseWithInput: inputNever });
    await expect(source.read({ kind: "handle", id: "gone" })).rejects.toMatchObject({ reason: "forgotten" });
    await expect(source.read({ kind: "path", path: "/x" })).rejects.toBeInstanceOf(FileReadError);
  });

  it("returns null when the user cancels the dialog, and passes other errors on", async () => {
    const cancelled = createWebFileSource({
      showOpenFilePicker: async () => {
        throw new Domish("AbortError", "The user aborted a request.");
      },
      store: memoryStore(),
      chooseWithInput: inputNever,
    });
    expect(await cancelled.pick()).toBeNull();
    const blocked = createWebFileSource({
      showOpenFilePicker: async () => {
        throw new Domish("SecurityError", "Not allowed");
      },
      store: memoryStore(),
      chooseWithInput: inputNever,
    });
    await expect(blocked.pick()).rejects.toMatchObject({ reason: "denied" });
  });

  it("still lets the file be sent when its handle could not be kept, but not reopened", async () => {
    const { handle } = disk("hello");
    const store = memoryStore();
    store.put = async () => {
      throw new Error("quota");
    };
    const source = createWebFileSource({ showOpenFilePicker: async () => [handle], store, chooseWithInput: inputNever });
    const picked = (await source.pick())!;
    expect(picked.ref).toBeNull();
    expect((await picked.read()).bytes.length).toBe(5);
  });

  it("forgets the handles that no entry refers to any more", async () => {
    const store = memoryStore();
    for (const id of ["a", "b", "c"]) await store.put(id, disk("x").handle);
    const source = createWebFileSource({ showOpenFilePicker: async () => [], store, chooseWithInput: inputNever });
    await source.retain([{ kind: "handle", id: "b" }, { kind: "path", path: "/ignored" }]);
    expect([...store.map.keys()]).toEqual(["b"]);
    await source.retain([]);
    expect(store.map.size).toBe(0);
  });
});

describe("web file source without the File System Access API", () => {
  it("falls back to the plain input: files can be sent, but not reopened", async () => {
    const file = new File(["data"], "plain.bin");
    const source = createWebFileSource({ store: memoryStore(), chooseWithInput: async () => file });
    expect(source.canReopen).toBe(false);
    const picked = (await source.pick())!;
    expect(picked).toMatchObject({ name: "plain.bin", size: 4, ref: null });
    expect(new TextDecoder().decode((await picked.read()).bytes)).toBe("data");
  });

  it("returns null when the dialog is cancelled", async () => {
    const source = createWebFileSource({ store: null, chooseWithInput: async () => null });
    expect(await source.pick()).toBeNull();
  });

  it("cannot reopen without a place to keep handles either", () => {
    const { handle } = disk("x");
    expect(createWebFileSource({ showOpenFilePicker: async () => [handle], store: null, chooseWithInput: inputNever }).canReopen).toBe(false);
  });
});

describe("web file source with a filter", () => {
  it("asks the file picker for the extensions only", async () => {
    const { handle } = disk("fw");
    const seen: unknown[] = [];
    const source = createWebFileSource({
      showOpenFilePicker: async (options) => {
        seen.push(options);
        return [handle];
      },
      store: memoryStore(),
      chooseWithInput: inputNever,
    });
    await source.pick({ extensions: ["bin"], description: "Firmware image (*.bin)" });
    await source.pick();
    expect(seen[0]).toEqual({
      multiple: false,
      types: [{ description: "Firmware image (*.bin)", accept: { "application/octet-stream": [".bin"] } }],
      excludeAcceptAllOption: true,
    });
    expect(seen[1]).toEqual({ multiple: false });
  });

  it("gives the plain file input the extensions as its accept list", async () => {
    const seen: Array<string | undefined> = [];
    const source = createWebFileSource({
      store: null,
      chooseWithInput: async (accept) => {
        seen.push(accept);
        return new File(["x"], "fw.bin");
      },
    });
    await source.pick({ extensions: ["bin", "img"] });
    await source.pick();
    expect(seen).toEqual([".bin,.img", undefined]);
  });
});
