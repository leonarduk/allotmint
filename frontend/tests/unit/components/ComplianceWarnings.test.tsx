import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import { ComplianceWarnings, DISMISSED_STORAGE_KEY } from "@/components/ComplianceWarnings";
import { getCompliance, getTransactionsWithCompliance } from "@/api";
import { useConfig } from "@/ConfigContext";

vi.mock("@/api", () => ({
    getCompliance: vi.fn(),
    getTransactionsWithCompliance: vi.fn(),
}));

vi.mock("@/ConfigContext", () => ({
    useConfig: vi.fn(),
}));

beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem(DISMISSED_STORAGE_KEY);
    (getTransactionsWithCompliance as unknown as Mock).mockResolvedValue({ transactions: [] });
});

function mockComplianceTab(enabled: boolean) {
    (useConfig as unknown as Mock).mockReturnValue({
        tabs: { "trade-compliance": enabled },
        disabledTabs: enabled ? [] : ["trade-compliance"],
    });
}

async function expand() {
    fireEvent.click(await screen.findByRole("button", { expanded: false }));
}

describe("ComplianceWarnings", () => {
    it("does not render when there are no warnings", async () => {
        mockComplianceTab(true);
        const mock = getCompliance as unknown as Mock;
        mock.mockResolvedValue({ owner: "alice", warnings: [], trade_counts: {} });

        render(<ComplianceWarnings owners={["alice"]} />);

        await waitFor(() => {
            expect(mock).toHaveBeenCalled();
        });

        expect(screen.queryByText("alice")).not.toBeInTheDocument();
    });

    it("renders warnings when present", async () => {
        mockComplianceTab(true);
        const mock = getCompliance as unknown as Mock;
        mock.mockResolvedValue({ owner: "alice", warnings: ["Issue"], trade_counts: {} });

        render(<ComplianceWarnings owners={["alice"]} />);

        await expand();
        await screen.findByText("Issue");
    });

    it("collapses to a summary and shows owner display names when expanded", async () => {
        mockComplianceTab(true);
        const mock = getCompliance as unknown as Mock;
        mock.mockResolvedValue({ owner: "alice", warnings: ["Issue", "Other"], trade_counts: {} });

        render(<ComplianceWarnings owners={["alice"]} ownerNames={{ alice: "Alice Smith" }} />);

        await expand();
        expect(screen.getAllByText(/Alice Smith/).length).toBeGreaterThan(0);
        expect(screen.queryByText(/alice/)).not.toBeInTheDocument();
        expect(screen.getByText("Issue")).toBeInTheDocument();
    });

    it("keeps warnings hidden until the summary is expanded", async () => {
        mockComplianceTab(true);
        const mock = getCompliance as unknown as Mock;
        mock.mockResolvedValue({ owner: "alice", warnings: ["Issue"], trade_counts: {} });

        render(<ComplianceWarnings owners={["alice"]} />);

        await screen.findByRole("button", { expanded: false });
        expect(screen.queryByText("Issue")).not.toBeInTheDocument();
    });

    it("only shows owners with warnings", async () => {
        mockComplianceTab(true);
        const mock = getCompliance as unknown as Mock;
        mock
            .mockResolvedValueOnce({ owner: "alice", warnings: [], trade_counts: {} })
            .mockResolvedValueOnce({ owner: "bob", warnings: ["Issue"], trade_counts: {} });

        render(<ComplianceWarnings owners={["alice", "bob"]} />);

        await expand();
        await screen.findByText("Issue");
        await waitFor(() =>
            expect(screen.queryByText("alice")).not.toBeInTheDocument(),
        );
        expect(screen.getByText(/\(bob\)/)).toBeInTheDocument();
    });

    it("does not fetch or render when the trade-compliance tab is disabled", async () => {
        mockComplianceTab(false);
        const mock = getCompliance as unknown as Mock;
        mock.mockResolvedValue({ owner: "alice", warnings: ["Issue"], trade_counts: {} });

        render(<ComplianceWarnings owners={["alice"]} />);

        expect(mock).not.toHaveBeenCalled();
        expect(screen.queryByText("Issue")).not.toBeInTheDocument();
    });

    it("drops an owner instead of showing a fake warning when the fetch fails (e.g. a 402)", async () => {
        mockComplianceTab(true);
        const mock = getCompliance as unknown as Mock;
        mock.mockRejectedValue(new Error("402 Payment Required"));

        render(<ComplianceWarnings owners={["alice"]} />);

        await waitFor(() => {
            expect(mock).toHaveBeenCalled();
        });

        expect(screen.queryByText("Failed to load warnings")).not.toBeInTheDocument();
        expect(screen.queryByText("alice")).not.toBeInTheDocument();
    });

    it("hides the banner when dismissed and keeps it hidden on remount", async () => {
        mockComplianceTab(true);
        const mock = getCompliance as unknown as Mock;
        mock.mockResolvedValue({ owner: "alice", warnings: ["Issue"], trade_counts: {} });

        const { unmount } = render(<ComplianceWarnings owners={["alice"]} />);
        fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
        expect(screen.queryByText("Issue")).not.toBeInTheDocument();
        unmount();

        expect(window.localStorage.getItem(DISMISSED_STORAGE_KEY)).toContain("Issue");

        render(<ComplianceWarnings owners={["alice"]} />);
        await act(async () => {});
        expect(screen.queryByText("Issue")).not.toBeInTheDocument();
    });

    it("shows the banner again when the warnings change after a dismissal", async () => {
        mockComplianceTab(true);
        const mock = getCompliance as unknown as Mock;
        mock.mockResolvedValue({ owner: "alice", warnings: ["Issue"], trade_counts: {} });

        const { unmount } = render(<ComplianceWarnings owners={["alice"]} />);
        fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
        unmount();

        mock.mockResolvedValue({
            owner: "alice",
            warnings: ["Issue", "New issue"],
            trade_counts: {},
        });
        render(<ComplianceWarnings owners={["bob", "alice"]} />);
        await expand();
        expect(await screen.findAllByText(/New issue/)).not.toHaveLength(0);
    });

    describe("grouping", () => {
        const sold = "Sold VOD.L without approval";

        it("groups the same warning across owners into one line", async () => {
            mockComplianceTab(true);
            (getCompliance as unknown as Mock).mockImplementation(async (o: string) => ({
                owner: o,
                warnings: [sold],
                trade_counts: {},
            }));

            render(<ComplianceWarnings owners={["alice", "bob"]} />);
            await expand();

            expect(screen.getAllByText(/Sold VOD\.L without approval/)).toHaveLength(1);
            expect(screen.getByText(/×2/)).toBeInTheDocument();
            expect(screen.getByText(/alice, bob/)).toBeInTheDocument();
            expect(screen.getByText(/2 record-keeping flags/)).toBeInTheDocument();
        });

        it("explains 'without approval' only when such a warning is present", async () => {
            mockComplianceTab(true);
            const mock = getCompliance as unknown as Mock;
            mock.mockResolvedValue({ owner: "alice", warnings: ["Issue"], trade_counts: {} });
            const { unmount } = render(<ComplianceWarnings owners={["alice"]} />);
            await expand();
            expect(screen.queryByText(/not a problem with your holdings/)).not.toBeInTheDocument();
            unmount();

            mock.mockResolvedValue({ owner: "carol", warnings: [sold], trade_counts: {} });
            render(<ComplianceWarnings owners={["carol"]} />);
            await expand();
            expect(screen.getByText(/not a problem with your holdings/)).toBeInTheDocument();
        });

        it("labels an all-approval summary as record-keeping flags before expanding", async () => {
            mockComplianceTab(true);
            (getCompliance as unknown as Mock).mockResolvedValue({
                owner: "alice",
                warnings: [sold, "Sold ABC without approval"],
                trade_counts: {},
            });
            (getTransactionsWithCompliance as unknown as Mock).mockResolvedValue({
                transactions: [
                    { date: "2020-03-04", warnings: [sold] },
                    { date: "2020-05-06", warnings: ["Sold ABC without approval"] },
                ],
            });

            render(<ComplianceWarnings owners={["alice"]} />);

            expect(
                await screen.findByText(
                    /2 record-keeping flags on past trades, none about your holdings/,
                ),
            ).toBeInTheDocument();
            expect(screen.queryByText(/Sold VOD/)).not.toBeInTheDocument();
            expect(screen.getByRole("button", { expanded: false })).toBeInTheDocument();
        });

        // #11964 point 4: the label has to be readable without expanding the banner.
        it("labels a single approval flag while the banner is collapsed (#11964)", async () => {
            mockComplianceTab(true);
            (getCompliance as unknown as Mock).mockResolvedValue({
                owner: "alice",
                warnings: [sold],
                trade_counts: {},
            });

            render(<ComplianceWarnings owners={["alice"]} />);

            const summary = await screen.findByRole("button", { expanded: false });
            expect(summary).toHaveTextContent(
                "1 record-keeping flag on past trades, none about your holdings",
            );
            expect(summary).not.toHaveTextContent(/warning/);
        });

        it("keeps the plain warning count when a non-approval warning is present", async () => {
            mockComplianceTab(true);
            (getCompliance as unknown as Mock).mockResolvedValue({
                owner: "alice",
                warnings: [sold, "Issue"],
                trade_counts: {},
            });

            render(<ComplianceWarnings owners={["alice"]} />);

            expect(await screen.findByText(/2 warnings/)).toBeInTheDocument();
            expect(screen.queryByText(/record-keeping flags on past trades/)).not.toBeInTheDocument();
        });

        it("collapses historic warnings by default and shows their year", async () => {
            mockComplianceTab(true);
            (getCompliance as unknown as Mock).mockResolvedValue({
                owner: "alice",
                warnings: [sold, "Sold ABC without approval"],
                trade_counts: {},
            });
            const thisYear = new Date().getFullYear();
            (getTransactionsWithCompliance as unknown as Mock).mockResolvedValue({
                transactions: [
                    { date: "2020-03-04", warnings: [sold] },
                    { date: `${thisYear}-01-01`, warnings: ["Sold ABC without approval"] },
                ],
            });

            render(<ComplianceWarnings owners={["alice"]} />);
            await expand();

            expect(screen.getByText(/Sold ABC without approval/)).toBeInTheDocument();
            expect(screen.queryByText(/Sold VOD/)).not.toBeInTheDocument();

            fireEvent.click(screen.getByRole("button", { name: /Show 1 older warning/ }));
            expect(screen.getByText(/Sold VOD\.L without approval/)).toBeInTheDocument();
            expect(screen.getByText(/from 2020/)).toBeInTheDocument();
        });

        it("keeps warnings with unknown dates visible", async () => {
            mockComplianceTab(true);
            (getCompliance as unknown as Mock).mockResolvedValue({
                owner: "alice",
                warnings: [sold],
                trade_counts: {},
            });
            (getTransactionsWithCompliance as unknown as Mock).mockRejectedValue(new Error("boom"));

            render(<ComplianceWarnings owners={["alice"]} />);
            await expand();
            expect(screen.getByText(/Sold VOD\.L without approval/)).toBeInTheDocument();
            expect(screen.queryByRole("button", { name: /older warning/ })).not.toBeInTheDocument();
        });
    });
});
