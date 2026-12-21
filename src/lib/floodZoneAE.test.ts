import { describe, expect, it } from "vitest";
import { classifyFloodZone } from "./ahjBanner";
import { isFloodZoneAE, projectIsFloodZoneAE } from "./floodZoneAE";

describe("isFloodZoneAE", () => {
  it.each([
    "AE",
    "AE (in SFHA)",
    "AE (SFHA, floodway)",
    "AE (inside SFHA)",
    "Zone AE",
    "zone ae",
    "ae",
    " AE ",
    "AE (unterminated",
  ])("marks %j as AE", (z) => expect(isFloodZoneAE(z)).toBe(true));

  it.each([
    "X",
    "X (unshaded)",
    "shaded X",
    "shaded X (0.2%, outside SFHA)",
    "X (Zone A ~220 m east)",
    "Not mapped (verify on FEMA MSC)",
    "pending AHJ helper",
    "A",
    "AEX",
    "AE99",
    "AO",
    "VE",
    "Zone A",
    "",
    "   ",
  ])("does not mark %j", (z) => expect(isFloodZoneAE(z)).toBe(false));

  it("does not mark a missing zone", () => {
    expect(isFloodZoneAE(undefined)).toBe(false);
    expect(isFloodZoneAE(null)).toBe(false);
    expect(projectIsFloodZoneAE({})).toBe(false);
    expect(
      projectIsFloodZoneAE({ ahj: { name: "City of X", type: "CITY" } }),
    ).toBe(false);
    expect(
      projectIsFloodZoneAE({
        ahj: { name: "City of X", type: "CITY", floodZone: "AE (in SFHA)" },
      }),
    ).toBe(true);
  });

  it("leaves the Compose banner classifier as it was", () => {
    expect(classifyFloodZone("AE")).toBe("flood");
    expect(classifyFloodZone("AE (in SFHA)")).toBe("unknown");
    expect(classifyFloodZone("X")).toBe("minimal");
  });
});
