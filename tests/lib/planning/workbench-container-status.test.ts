import { describe, expect, it } from "vitest";

import { workbenchRevertBlock, workbenchStatusForFinal, workbenchStatusWord, workbenchStepBlock, workbenchStepWord } from "@/lib/planning/workbench-container-status";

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

describe("workbenchStepWord", () => {
  it("names the step in Workbench's words for a container Workbench has", () => {
    expect(workbenchStepWord("CARGO_LOADED", "final-list-sent", "packing-list-received")).toBe("Shipped");
    expect(workbenchStepWord("IN_TRANSIT", "packing-list-received", "complete")).toBe("Arrived");
    expect(workbenchStepWord("IN_TRANSIT", "packing-list-received", "final-list-sent")).toBe("Loaded");
  });

  it("names it for a draft too: its first step past Draft makes it in Workbench", () => {
    expect(workbenchStepWord(null, "draft", "final-list-sent")).toBe("Purchase Order Sent");
    expect(workbenchStepWord("DRAFT", "draft", "final-list-sent")).toBe("Purchase Order Sent");
  });

  it("keeps the Final status Workbench already holds", () => {
    expect(workbenchStepWord("CONTAINER_LIST_SENT", "draft", "final-list-sent")).toBe("Container List Sent");
    expect(workbenchStatusForFinal("PACKING_LIST_CONFIRMED")).toBeNull();
    expect(workbenchStatusForFinal("CARGO_LOADED")).toBeNull();
    expect(workbenchStatusForFinal("DRAFT")).toBe("PURCHASE_ORDER_SENT");
    expect(workbenchStatusForFinal(null)).toBe("PURCHASE_ORDER_SENT");
    expect(workbenchStatusForFinal("IN_TRANSIT")).toBe("CARGO_LOADED");
    expect(workbenchStatusForFinal("ARRIVED")).toBe("CARGO_LOADED");
  });

  it("keeps a container Workbench is receiving as it is when DP sets it complete", () => {
    expect(workbenchStepWord("RECEIVING", "packing-list-received", "complete")).toBe("Receiving");
  });

  it("is null for a container Workbench never had, and for a step back to Draft", () => {
    expect(workbenchStepWord(null, "complete", "packing-list-received")).toBeNull();
    expect(workbenchStepWord(null, "final-list-sent", "draft")).toBeNull();
  });
});

describe("workbenchStepBlock", () => {
  it("lets a container that is DP's alone move anywhere", () => {
    expect(workbenchStepBlock(null, "complete", "draft")).toBeNull();
  });

  it("lets a container move forward any number of steps", () => {
    expect(workbenchStepBlock("CARGO_LOADED", "final-list-sent", "complete")).toBeNull();
    expect(workbenchStepBlock("RECEIVING", "packing-list-received", "complete")).toBeNull();
  });

  it("blocks Draft from any step for a container Workbench has, and allows other steps back", () => {
    expect(workbenchStepBlock("ARRIVED", "complete", "draft")).toBe("draft");
    expect(workbenchStepBlock("ARRIVED", "complete", "final-list-sent")).toBeNull();
  });

  it("blocks any step back once Workbench is receiving, and any move of a cancelled container", () => {
    expect(workbenchStepBlock("RECEIVED", "complete", "final-list-sent")).toBe("receiving");
    expect(workbenchStepBlock("CANCELLED", "complete", "complete")).toBe("cancelled");
    expect(workbenchStepBlock("CANCELLED", "final-list-sent", "packing-list-received")).toBe("cancelled");
  });
});
