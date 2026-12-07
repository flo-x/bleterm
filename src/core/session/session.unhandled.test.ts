import { describe, expect, it } from "vitest";
import { SimulatedTransport } from "../transport/simulated";
import { Session } from "./session";

async function feed(lines: string[], options = {}) {
  const session = await Session.create(new SimulatedTransport(), options);
  const events: string[] = [];
  session.events.on("unhandled", (u) => events.push(u.controlId));
  const handle = (session as unknown as { handleLine(line: string): void }).handleLine.bind(session);
  lines.forEach(handle);
  return { session, events };
}

describe("unhandled messages", () => {
  it("keeps messages that nothing interprets, per control ID", async () => {
    const { session, events } = await feed([
      "\tD\tTEXT\tTEMP\t21.5",
      "\tD\tSLCTR\tMODE\t1\tOff\tOn",
      "\tD\tBTTN\tPING",
      "\tD\tLOG\tOTHER\t12:00\tred\thello",
      "\tD\tTEXT\tTEMP\t22",
    ]);
    expect(events).toEqual(["TEMP", "MODE", "PING", "OTHER", "TEMP"]);
    const temp = session.unhandled.messages("TEMP");
    expect(temp.map((m) => m.value)).toEqual(["22", "21.5"]);
    expect(session.unhandled.messages("MODE")[0]).toMatchObject({ type: "SLCTR", value: "1\tOff\tOn" });
  });

  it("ignores the command, handshake, capability and file-transfer messages", async () => {
    const { session } = await feed([
      "\tD\tWHO\tType\tName\t1",
      "\tD\tCONNECT",
      "\tD\tSLCTR\tCMDSVC\t0\tsys\twifi",
      "\tD\tSLCTR\tCMDCMD\t0\ta\tb",
      "\tD\tTEXT\tFW_CAP\t{}",
      "\tD\tTEXT\tCMDSFQ\tx",
      "\tD\tTEXT\tCMDSFB\t1;0;10",
      "\tD\tLOG\tCMDRES\t12:00\tred\toutput",
    ]);
    expect(session.unhandled.summaries()).toEqual([]);
  });

  it("keeps at most maxUnhandledPerControl messages per control", async () => {
    const lines = [1, 2, 3, 4].map((i) => `\tD\tTEXT\tTEMP\t${i}`);
    const { session } = await feed(lines, { maxUnhandledPerControl: 2 });
    expect(session.unhandled.messages("TEMP").map((m) => m.value)).toEqual(["4", "3"]);
  });
});
