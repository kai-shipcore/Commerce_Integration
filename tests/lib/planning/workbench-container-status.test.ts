import { describe, expect, it } from "vitest";

import { workbenchRevertBlock, workbenchStatusWord } from "@/lib/planning/workbench-container-status";

describe("workbenchStatusWord", () => {
  it("uses Workbench's own words", () => {
    expect(workbenchStatusWord("CARGO_LOADED")).toBe("Loaded");
    expect(workbenchStatusWord("IN_TRANSIT")).toBe("Shipped");
    expect(workbenchStatusWord("PACKING_LIST_CONFIRMED")).toBe("Packing List Confirmed");
  });

  it("is null for a container that is DP's alone, and passes on a status it does not know", () => {
    expect(workbenchStatusWord(null)).toBeNull();
    expect(workbenchStatusWord("SOMETHING_NEW")).toBe("SOMETHING_NEW");
  });
});

describe("workbenchRevertBlock", () => {
  it("lets a container that is DP's alone go back anywhere", () => {
    expect(workbenchRevertBlock(null, "draft")).toBeNull();
  });

  it("blocks going back to Draft for any container Workbench has", () => {
    expect(workbenchRevertBlock("CARGO_LOADED", "draft")).toBe("draft");
    expect(workbenchRevertBlock("PACKING_LIST_CONFIRMED", "draft")).toBe("draft");
  });

  it("lets Shipped go back to Final, and Arrived back to Shipped", () => {
    expect(workbenchRevertBlock("IN_TRANSIT", "final-list-sent")).toBeNull();
    expect(workbenchRevertBlock("ARRIVED", "packing-list-received")).toBeNull();
  });

  it("blocks moving back a container Workbench is receiving, has received, or has cancelled", () => {
    expect(workbenchRevertBlock("RECEIVING", "packing-list-received")).toBe("receiving");
    expect(workbenchRevertBlock("RECEIVED", "packing-list-received")).toBe("receiving");
    expect(workbenchRevertBlock("CANCELLED", "packing-list-received")).toBe("cancelled");
  });

  it("has nothing to block when there is no step to go back to", () => {
    expect(workbenchRevertBlock("DRAFT", undefined)).toBeNull();
  });
});
