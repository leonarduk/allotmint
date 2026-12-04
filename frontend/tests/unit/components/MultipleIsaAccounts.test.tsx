import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { AddAccountForm } from "@/components/AddAccountForm";
import { OwnerAccountTabs } from "@/components/OwnerAccountTabs";
import { CsvImportForm } from "@/components/CsvImportForm";
import { bedFromAccount, bedIconFor } from "@/gamified/plotModel";
import { buildOwnerTabs } from "@/lib/ownerTabs";
import { createAccount } from "@/api";
import type { Account } from "@/types";
import {
  accountLabel,
  accountTypeLabel,
  findDisplayName,
  isAdultIsaAccount,
  isTaxShelteredAccount,
} from "@/utils/accountTypes";

vi.mock("@/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api")>()),
  createAccount: vi.fn(),
}));

const account = (accountType: string, displayName?: string): Account => ({
  owner: "alice",
  account_type: accountType,
  display_name: displayName,
  currency: "GBP",
  value_estimate_gbp: 0,
  holdings: [],
});

const accounts = [account("ISA"), account("ISA-2", "Rainy day"), account("isa-3")];

describe("several ISAs per owner (#11551)", () => {
  beforeEach(() => {
    vi.mocked(createAccount).mockReset();
    vi.mocked(createAccount).mockResolvedValue({
      status: "created",
      owner: "alice",
      account: "isa-2",
      currency: "GBP",
    });
  });

  it("sends the chosen ISA kind and name", async () => {
    const onCreated = vi.fn();
    render(<AddAccountForm owner="alice" onCreated={onCreated} />);

    fireEvent.change(screen.getByLabelText(/isa kind/i), { target: { value: "cash" } });
    fireEvent.change(screen.getByLabelText(/name \(optional\)/i), {
      target: { value: "  Rainy day " },
    });
    fireEvent.click(screen.getByRole("button", { name: /add account/i }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("isa-2"));
    expect(createAccount).toHaveBeenCalledWith({
      owner: "alice",
      account_type: "isa",
      currency: "GBP",
      isa_kind: "cash",
      display_name: "Rainy day",
    });
  });

  it("offers a stocks and shares ISA by default and no ISA fields for other types", () => {
    render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);
    expect(screen.getByLabelText(/isa kind/i)).toHaveValue("stocks_and_shares");

    fireEvent.change(screen.getByLabelText(/account type/i), { target: { value: "sipp" } });

    expect(screen.queryByLabelText(/isa kind/i)).not.toBeInTheDocument();
  });

  it("explains that the name is taken", async () => {
    const err = Object.assign(new Error("HTTP 422"), { status: 422 });
    vi.mocked(createAccount).mockRejectedValue(err);
    render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /add account/i }));

    expect(await screen.findByText(/already has that name/i)).toBeInTheDocument();
  });

  it("labels numbered and named accounts, leaving old ones as they were", () => {
    expect(accounts.map(accountLabel)).toEqual(["ISA", "Rainy day", "ISA 3"]);
    expect(accountTypeLabel("stocks-isa")).toBe("Stocks & Shares ISA");
    expect(findDisplayName({ "isa-2": "Rainy day" }, "ISA-2")).toBe("Rainy day");
    expect(findDisplayName(null, "isa")).toBeUndefined();
  });

  it("keeps treating every ISA as an ISA", () => {
    for (const { account_type: type } of accounts) {
      expect(isAdultIsaAccount(type)).toBe(true);
      expect(isTaxShelteredAccount(type)).toBe(true);
      expect(bedIconFor(type)).toBe(bedIconFor("isa"));
    }
    expect(bedFromAccount(accounts[1], 0).name).toBe("Rainy day");
  });

  it("gives each ISA its own tab, named where it has a name", () => {
    const select = vi.fn();
    render(
      <OwnerAccountTabs
        ownerTabs={buildOwnerTabs(accounts, new Map())}
        activeOwner="alice"
        activeAccountType={null}
        onOwnerChange={vi.fn()}
        onAccountTypeChange={select}
      />,
    );

    expect(screen.getByRole("tab", { name: "ISA" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "ISA 3" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Rainy day" }));

    expect(select).toHaveBeenCalledWith("ISA-2");
  });

  it("shows the name in account pickers while submitting the id", () => {
    render(
      <CsvImportForm
        owner="alice"
        accountTypes={["ISA", "ISA-2"]}
        accountNames={{ "ISA-2": "Rainy day" }}
        onImported={vi.fn()}
      />,
    );

    expect(screen.getByRole("option", { name: "Rainy day" })).toHaveValue("ISA-2");
    expect(screen.getByRole("option", { name: "ISA" })).toHaveValue("ISA");
  });
});
