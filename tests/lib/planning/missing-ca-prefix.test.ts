import { describe, expect, it } from "vitest";
import { buildMissingCaPrefixAliases, caPrefixCandidates } from "@/lib/planning/missing-ca-prefix";

describe("caPrefixCandidates", () => {
  it("lists the CA- code of each ordered SKU that has no prefix, once, in upper case", () => {
    expect(caPrefixCandidates(["np-15-f-01-bk-1to", " NP-15-F-01-BK-1TO ", "CA-TW-01-MIX", null, ""])).toEqual([
      "CA-NP-15-F-01-BK-1TO",
    ]);
  });
});

describe("buildMissingCaPrefixAliases", () => {
  it("maps the bare code to the CA- code as SKU Master spells it", () => {
    const aliases = buildMissingCaPrefixAliases(["CA-NP-15-F-01-BK-1TO", "ca-Lp-15-L-01-BK-1TO"]);
    expect(aliases.get("NP-15-F-01-BK-1TO")).toBe("CA-NP-15-F-01-BK-1TO");
    expect(aliases.get("LP-15-L-01-BK-1TO")).toBe("ca-Lp-15-L-01-BK-1TO");
  });

  it("ignores a stored SKU that has no CA- prefix", () => {
    expect(buildMissingCaPrefixAliases(["CC-CN-15-B-BKLG-STR", "CA-"]).size).toBe(0);
  });
});
