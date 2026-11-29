import { describe, expect, it } from "vitest";
import { baseName, createDesktopFileSource, type DesktopFileDeps } from "./desktopFiles";

function fakeDisk(files: Record<string, Uint8Array>) {
  const deps: DesktopFileDeps & { picks: string[] } = {
    picks: [],
    async open() {
      return deps.picks.shift() ?? null;
    },
    async stat(path) {
      if (!(path in files)) throw "No such file or directory (os error 2)";
      return { size: files[path].length };
    },
    async readFile(path) {
      if (!(path in files)) throw "No such file or directory (os error 2)";
      return files[path];
    },
    async exists(path) {
      return path in files;
    },
  };
  return { files, deps };
}

describe("baseName", () => {
  it("takes the last part of a path of either kind", () => {
    expect(baseName("/home/me/fw.bin")).toBe("fw.bin");
    expect(baseName("C:\\Users\\me\\My Files\\fw v2.bin")).toBe("fw v2.bin");
    expect(baseName("fw.bin")).toBe("fw.bin");
  });
});

describe("desktop file source", () => {
  it("picks a file by path and reads it", async () => {
    const { deps } = fakeDisk({ "/home/me/fw.bin": new Uint8Array([1, 2, 3]) });
    deps.picks.push("/home/me/fw.bin");
    const source = createDesktopFileSource(deps);
    expect(source.canReopen).toBe(true);
    const picked = (await source.pick())!;
    expect(picked).toMatchObject({ name: "fw.bin", size: 3, ref: { kind: "path", path: "/home/me/fw.bin" } });
    expect((await picked.read()).bytes).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("offers only the wanted extensions in the dialog, and everything without a filter", async () => {
    const { deps } = fakeDisk({ "/fw.bin": new Uint8Array([1]) });
    const seen: unknown[] = [];
    const source = createDesktopFileSource({
      ...deps,
      open: async (options) => {
        seen.push(options);
        return "/fw.bin";
      },
    });
    await source.pick({ extensions: ["bin"], description: "Firmware image (*.bin)" });
    await source.pick();
    expect(seen[0]).toEqual({
      multiple: false,
      directory: false,
      filters: [{ name: "Firmware image (*.bin)", extensions: ["bin"] }],
    });
    expect(seen[1]).toEqual({ multiple: false, directory: false });
  });

  it("returns null when the dialog is cancelled", async () => {
    expect(await createDesktopFileSource(fakeDisk({}).deps).pick()).toBeNull();
  });

  it("reads the file again as it is now", async () => {
    const { deps, files } = fakeDisk({ "/a/fw.bin": new Uint8Array(10) });
    const source = createDesktopFileSource(deps);
    files["/a/fw.bin"] = new Uint8Array(25);
    const again = await source.read({ kind: "path", path: "/a/fw.bin" });
    expect(again).toMatchObject({ name: "fw.bin" });
    expect(again.bytes.length).toBe(25);
  });

  it("reports a file that is gone as missing, however the system words it", async () => {
    const { deps } = fakeDisk({});
    deps.readFile = async () => {
      throw new Error("The system cannot find the file specified. (os error 2)");
    };
    const source = createDesktopFileSource(deps);
    await expect(source.read({ kind: "path", path: "C:\\gone.bin" })).rejects.toMatchObject({ reason: "missing" });
  });

  it("reports a file that exists but cannot be read as denied or unreadable", async () => {
    const { deps } = fakeDisk({ "/a/locked.bin": new Uint8Array(1) });
    const source = createDesktopFileSource(deps);
    deps.readFile = async () => {
      throw new Error("Permission denied (os error 13)");
    };
    await expect(source.read({ kind: "path", path: "/a/locked.bin" })).rejects.toMatchObject({ reason: "denied" });
    deps.readFile = async () => {
      throw new Error("forbidden path: /a/locked.bin, maybe it is not allowed on the scope");
    };
    await expect(source.read({ kind: "path", path: "/a/locked.bin" })).rejects.toMatchObject({ reason: "denied" });
    deps.readFile = async () => {
      throw new Error("Is a directory (os error 21)");
    };
    await expect(source.read({ kind: "path", path: "/a/locked.bin" })).rejects.toMatchObject({ reason: "unreadable" });
  });

  it("does not take a browser handle for a path", async () => {
    const source = createDesktopFileSource(fakeDisk({}).deps);
    await expect(source.read({ kind: "handle", id: "x" })).rejects.toMatchObject({ reason: "forgotten" });
  });

  it("has nothing to forget", async () => {
    await expect(createDesktopFileSource(fakeDisk({}).deps).retain([])).resolves.toBeUndefined();
  });
});
