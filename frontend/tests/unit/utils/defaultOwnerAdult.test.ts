import { describe, expect, it } from "vitest";
import { pickDefaultOwner } from "@/utils/owners";

const child = { owner: "alex", accounts: [], is_child: true };
const adult = { owner: "lucy", accounts: [], email: "lucy@example.com" };

describe("pickDefaultOwner with children (#11733)", () => {
  it("prefers the signed-in user's own owner over the first adult", () => {
    const other = { owner: "amy", accounts: [] };
    expect(pickDefaultOwner([other, adult], { email: "lucy@example.com" })).toBe("lucy");
  });

  it("falls back to the first adult, not the first owner", () => {
    expect(pickDefaultOwner([child, adult], null)).toBe("lucy");
  });

  it("prefers the owner marked primary over the first adult", () => {
    const steve = { owner: "steve", accounts: [], is_primary: true };
    expect(pickDefaultOwner([child, adult, steve], null)).toBe("steve");
  });

  it("still honours an explicit choice of a child", () => {
    expect(pickDefaultOwner([child, adult], null, "alex")).toBe("alex");
  });

  it("uses the first owner when everyone is a child", () => {
    expect(pickDefaultOwner([child], null)).toBe("alex");
  });
});
