import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createAccount = vi.fn();

vi.mock("@/api", () => ({ createAccount: (...args: unknown[]) => createAccount(...args) }));
vi.mock("@/hooks/useDemoReadOnly", () => ({
  useDemoReadOnly: () => ({ demoReadOnly: false, reason: () => undefined }),
}));
vi.mock("@/hooks/useProviders", () => ({
  useProviders: () => ({ providers: [], loading: false, error: null }),
  notifyProvidersChanged: vi.fn(),
}));
vi.mock("@/components/ProviderField", () => ({ ProviderField: () => null }));

import { AddAccountForm } from "@/components/AddAccountForm";

describe("AddAccountForm submit guard", () => {
  beforeEach(() => {
    createAccount.mockReset();
    createAccount.mockResolvedValue({ account: "isa" });
  });

  it("does not create an account when the rate is out of range and the form is submitted directly", () => {
    const { container } = render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/interest rate/i), { target: { value: "30" } });

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    expect(createAccount).not.toHaveBeenCalled();
  });

  it("does not create an account when the day is out of range and the form is submitted directly", () => {
    const { container } = render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/interest day/i), { target: { value: "31" } });

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    expect(createAccount).not.toHaveBeenCalled();
  });

  it("omits interest fields when blank", async () => {
    const { container } = render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    await waitFor(() => expect(createAccount).toHaveBeenCalledTimes(1));
    const payload = createAccount.mock.calls[0][0];
    expect(payload).not.toHaveProperty("interest_rate");
    expect(payload).not.toHaveProperty("interest_day");
  });

  it("sends a valid rate and day", async () => {
    const { container } = render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/interest rate/i), { target: { value: "4.5" } });
    fireEvent.change(screen.getByLabelText(/interest day/i), { target: { value: "15" } });

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);

    await waitFor(() => expect(createAccount).toHaveBeenCalledTimes(1));
    expect(createAccount.mock.calls[0][0]).toMatchObject({ interest_rate: 4.5, interest_day: 15 });
  });
});
