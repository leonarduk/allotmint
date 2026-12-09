import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ViewingOwner } from "@/components/ViewingOwner";

const owners = [
  { owner: "lucy", full_name: "Lucy L", accounts: [] },
  { owner: "steve", full_name: "  ", accounts: [] },
];

describe("ViewingOwner", () => {
  it("names the owner by full name", () => {
    render(<ViewingOwner owners={owners} owner="lucy" />);
    expect(screen.getByTestId("viewing-owner")).toHaveTextContent("Lucy L");
  });

  it("falls back to the owner id when there is no full name", () => {
    render(<ViewingOwner owners={owners} owner="steve" />);
    expect(screen.getByTestId("viewing-owner")).toHaveTextContent("steve");
  });

  it("renders nothing before an owner is chosen", () => {
    render(<ViewingOwner owners={owners} owner="" />);
    expect(screen.queryByTestId("viewing-owner")).toBeNull();
  });
});
