import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as api from "@/api";
import { AddAccountForm } from "@/components/AddAccountForm";
import { EditAccountForm } from "@/components/EditAccountForm";
import { ProviderLink } from "@/components/ProviderLink";
import { ProvidersCard } from "@/components/ProvidersCard";
import type { Account } from "@/types";
import { webUrl } from "@/utils/webUrl";

vi.mock("@/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api")>()),
  getProviders: vi.fn(),
  createProvider: vi.fn(),
  updateProvider: vi.fn(),
  deleteProvider: vi.fn(),
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
}));

const providers = [
  { id: "example-bank", name: "Example Bank", url: "https://example.com/" },
  { id: "plain-co", name: "Plain Co" },
];

const account = (extra: Partial<Account> = {}): Account => ({
  account_type: "sipp",
  currency: "GBP",
  value_estimate_gbp: 0,
  holdings: [],
  ...extra,
});

function editForm(extra: Partial<Account> = {}) {
  render(<EditAccountForm owner="alice" accounts={[account(extra)]} onSaved={vi.fn()} onCancel={vi.fn()} />);
}

const picker = () => screen.getByLabelText("Provider (optional)");
const save = () => screen.getByRole("button", { name: "Save" });
const listed = () => screen.findByRole("option", { name: "Example Bank" });

beforeEach(() => {
  vi.mocked(api.getProviders).mockReset().mockResolvedValue({ providers });
  vi.mocked(api.createProvider).mockReset();
  vi.mocked(api.updateProvider).mockReset().mockResolvedValue(providers[0]);
  vi.mocked(api.deleteProvider).mockReset();
  vi.mocked(api.createAccount).mockReset().mockResolvedValue({
    status: "created",
    owner: "alice",
    account: "sipp",
    currency: "GBP",
  });
  vi.mocked(api.updateAccount).mockReset().mockResolvedValue({ status: "updated", owner: "alice", account: "sipp" });
});

describe("account provider links (#11643)", () => {
  it("links the name to the provider's website, opened safely", async () => {
    render(<ProviderLink providerId="example-bank" />);

    const link = await screen.findByRole("link", { name: "Example Bank" });
    expect(link).toHaveAttribute("href", "https://example.com/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("shows plain text for a provider with no website", async () => {
    render(<ProviderLink providerId="plain-co" />);

    expect(await screen.findByText("Plain Co")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("asks for nothing on an account without a provider", () => {
    const { container } = render(<ProviderLink providerId={undefined} />);

    expect(container).toBeEmptyDOMElement();
    expect(api.getProviders).not.toHaveBeenCalled();
  });

  it.each(["javascript:alert(1)", "data:text/html,hi", "ftp://example.com", "//example.com", "https://", "", "https://user:pw@example.com", "https://example.com\\@evil.example"])(
    "never links to %j",
    (url) => {
      expect(webUrl(url)).toBeNull();
    },
  );
});

describe("choosing an account's provider (#11643)", () => {
  it.each(["sipp", "isa", "savings"])("offers the existing providers when adding a %s", async (type) => {
    render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);
    await listed();

    await userEvent.selectOptions(screen.getByLabelText("Account type"), type);
    await userEvent.selectOptions(picker(), "example-bank");
    await userEvent.click(screen.getByRole("button", { name: "Add account" }));

    expect(api.createAccount).toHaveBeenCalledWith(expect.objectContaining({ provider: "Example Bank" }));
  });

  it("takes a newly typed name when adding", async () => {
    render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);
    await listed();

    await userEvent.selectOptions(picker(), "New provider…");
    await userEvent.type(screen.getByLabelText("Provider name"), " Fresh Platform ");
    await userEvent.click(screen.getByRole("button", { name: "Add account" }));

    expect(api.createAccount).toHaveBeenCalledWith(expect.objectContaining({ provider: "Fresh Platform" }));
    await waitFor(() => expect(api.getProviders).toHaveBeenCalledTimes(2));
  });

  it("sends no provider when none is chosen", async () => {
    render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);
    await listed();

    await userEvent.click(screen.getByRole("button", { name: "Add account" }));

    expect(vi.mocked(api.createAccount).mock.calls[0][0]).not.toHaveProperty("provider");
  });

  it("changes and clears an existing account's provider", async () => {
    editForm({ provider_id: "example-bank" });
    await listed();
    expect(picker()).toHaveValue("example-bank");
    expect(save()).toBeDisabled();

    await userEvent.selectOptions(picker(), "");
    await userEvent.click(save());

    expect(api.updateAccount).toHaveBeenCalledWith("alice", "sipp", { provider: "" });
  });

  it("waits for a new name before saving it", async () => {
    editForm();
    await listed();

    await userEvent.selectOptions(picker(), "New provider…");
    expect(save()).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Provider name"), "Fresh Platform");
    await userEvent.click(save());

    expect(api.updateAccount).toHaveBeenCalledWith("alice", "sipp", { provider: "Fresh Platform" });
  });

  it("says so when the list cannot be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(api.getProviders).mockRejectedValue(new Error("down"));

    editForm();

    expect(await screen.findByText("The provider list could not be loaded.")).toBeInTheDocument();
  });
});

const expand = () => userEvent.click(screen.getByRole("button", { name: /^Providers/ }));

describe("managing providers (#11643)", () => {
  it("starts collapsed, expands on click and collapses again", async () => {
    render(<ProvidersCard />);
    const toggle = screen.getByRole("button", { name: /^Providers/ });
    await waitFor(() => expect(toggle).toHaveTextContent("(2)"));

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Example Bank")).not.toBeVisible();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBeVisible();
    expect(screen.getByRole("link", { name: "Example Bank" })).toBeVisible();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("link", { name: "Example Bank", hidden: true })).not.toBeVisible();
  });

  it("adds a website to a provider", async () => {
    render(<ProvidersCard />);
    await expand();
    await userEvent.click(await screen.findByRole("button", { name: "Edit Plain Co" }));

    await userEvent.type(screen.getByLabelText("Website (optional)"), "https://plain.example");
    await userEvent.click(save());

    expect(api.updateProvider).toHaveBeenCalledWith("plain-co", { name: "Plain Co", url: "https://plain.example" });
    await waitFor(() => expect(api.getProviders).toHaveBeenCalledTimes(2));
  });

  it("adds a provider", async () => {
    vi.mocked(api.createProvider).mockResolvedValue({ id: "new", name: "New" });
    render(<ProvidersCard />);
    expect(screen.getByRole("button", { name: "+ Add provider" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "+ Add provider" }));
    expect(screen.getByRole("button", { name: /^Providers/ })).toHaveAttribute("aria-expanded", "true");

    await userEvent.type(screen.getByLabelText("Provider name"), "New");
    await userEvent.click(save());

    expect(api.createProvider).toHaveBeenCalledWith({ name: "New", url: "" });
  });

  it("shows why a provider in use was not removed", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.deleteProvider).mockRejectedValue(new Error("Provider is used by 2 accounts"));
    render(<ProvidersCard />);
    await expand();

    await userEvent.click(await screen.findByRole("button", { name: "Remove Example Bank" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Provider is used by 2 accounts");
    expect(screen.getByRole("link", { name: "Example Bank" })).toBeInTheDocument();
  });
});
