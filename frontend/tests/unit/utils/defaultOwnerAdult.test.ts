import { describe, expect, it } from "vitest";
import { LAST_OWNER_KEY, pickDefaultOwner, rememberOwner } from "@/utils/owners";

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

// Two adults, neither flagged primary, as on a household with no `primary` set.
describe("pickDefaultOwner with two adults and no primary flag (#12048)", () => {
  const first = { owner: "alex", accounts: [], email: "alex@example.com" };
  const second = { owner: "sam", accounts: [], email: "sam@example.com" };
  const child = { owner: "kit", accounts: [], is_child: true };
  const owners = [first, child, second];

  it("opens on the signed-in user, even after another owner was picked", () => {
    rememberOwner(owners, "alex");
    expect(pickDefaultOwner(owners, { email: "sam@example.com" })).toBe("sam");
  });

  it("opens on the last picked owner when nobody is signed in", () => {
    rememberOwner(owners, "sam");
    expect(pickDefaultOwner(owners, null)).toBe("sam");
    expect(pickDefaultOwner(owners, null, "alex")).toBe("alex");
  });

  it("never remembers a child or an id that is not an owner", () => {
    rememberOwner(owners, "sam");
    rememberOwner(owners, "kit");
    rememberOwner(owners, "all");
    expect(pickDefaultOwner(owners, null)).toBe("sam");
  });

  it("ignores a stored owner who is a child or no longer exists", () => {
    localStorage.setItem(LAST_OWNER_KEY, JSON.stringify("kit"));
    expect(pickDefaultOwner(owners, null)).toBe("alex");
    localStorage.setItem(LAST_OWNER_KEY, JSON.stringify("gone"));
    expect(pickDefaultOwner(owners, null)).toBe("alex");
  });
});
