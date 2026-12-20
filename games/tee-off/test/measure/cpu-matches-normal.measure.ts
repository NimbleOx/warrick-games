import { it } from "vitest";
import { matchTables } from "./cpuPlay";

// The CPU measurement's matches of four, four normal (seat balance): a file of its own so vitest runs it alongside the others.
declare const process: { env: Record<string, string | undefined> };

it.skipIf(!!process.env.HOLE)("matches of four, normal", () => matchTables(["normal", "normal", "normal", "normal"]));
