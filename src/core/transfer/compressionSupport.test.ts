import { describe, expect, it } from "vitest";
import { parseFirmwareCapabilities } from "../protocol/codec";
import { compressionSupport } from "./compressionSupport";

const support = (json: string) => compressionSupport(parseFirmwareCapabilities(json));

describe("compressionSupport", () => {
  it("takes firmware that reports nothing as accepting only plain files", () => {
    expect(compressionSupport(null)).toEqual({ plain: true, tamp: null, usable: true });
    expect(support('{"fw_ver":"1"}')).toEqual({ plain: true, tamp: null, usable: true });
    expect(support('{"fileCompression":"U"}')).toEqual({ plain: true, tamp: null, usable: true });
  });

  it("reads the list", () => {
    expect(support('{"fileCompression":["U"]}')).toEqual({ plain: true, tamp: null, usable: true });
    expect(support('{"fileCompression":["U","T10"]}')).toEqual({ plain: true, tamp: { window: 10 }, usable: true });
    expect(support('{"fileCompression":["T12"]}')).toEqual({ plain: false, tamp: { window: 12 }, usable: true });
    expect(support('{"fileCompression":["T"]}').tamp).toEqual({ window: 10 });
  });

  it("is not usable when neither plain nor a known compression is listed", () => {
    for (const json of ['{"fileCompression":[]}', '{"fileCompression":["X1"]}', '{"fileCompression":["T20"]}']) {
      expect(support(json)).toMatchObject({ plain: false, tamp: null, usable: false });
    }
  });
});
