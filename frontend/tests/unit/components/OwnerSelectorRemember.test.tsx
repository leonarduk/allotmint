import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OwnerSelector } from "@/components/OwnerSelector";
import { pickDefaultOwner } from "@/utils/owners";

describe("OwnerSelector remembers the pick (#12048)", () => {
  it("makes the picked owner the default for later pages", () => {
    const owners = [
      { owner: "alex", accounts: [] },
      { owner: "sam", accounts: [] },
    ];
    const onSelect = vi.fn();
    render(<OwnerSelector owners={owners} selected="alex" onSelect={onSelect} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "sam" } });
    expect(onSelect).toHaveBeenCalledWith("sam");
    expect(pickDefaultOwner(owners, null)).toBe("sam");
  });
});
