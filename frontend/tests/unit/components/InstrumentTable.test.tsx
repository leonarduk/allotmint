import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, afterEach } from "vitest";
import { useState } from "react";
import type { InstrumentSummary } from "@/types";
import { configContext, type AppConfig } from "@/ConfigContext";
import { MemoryRouter } from "react-router-dom";

const defaultConfig: AppConfig = {
    relativeViewEnabled: false,
    theme: "system",
    reportingCurrency: "GBP",
    tabs: {
        group: true,
        market: true,
        owner: true,
        instrument: true,
        performance: true,
        transactions: true,
        trading: true,
        screener: true,
        timeseries: true,
        watchlist: true,
        allocation: true,
        rebalance: true,
        movers: true,
        instrumentadmin: true,
        dataadmin: true,
        virtual: true,
        support: true,
        settings: true,
        pension: true,
        reports: true,
        scenario: true,
    },
};

const TestProvider = ({ children }: { children: React.ReactNode }) => {
    const [relativeViewEnabled, setRelativeViewEnabled] = useState(false);
    return (
        <configContext.Provider
            value={{
                ...defaultConfig,
                relativeViewEnabled,
                setRelativeViewEnabled,
                refreshConfig: async () => {},
            }}
        >
            {children}
        </configContext.Provider>
    );
};

const renderWithConfig = (ui: React.ReactElement) =>
    render(
        <MemoryRouter>
            <TestProvider>{ui}</TestProvider>
        </MemoryRouter>,
    );

const {
    listInstrumentGroupsMock,
    assignInstrumentGroupMock,
    createInstrumentGroupMock,
    clearInstrumentGroupMock,
    listInstrumentGroupingDefinitionsMock,
} = vi.hoisted(() => ({
    listInstrumentGroupsMock: vi.fn(async () => ["Group A", "Group B"]),
    assignInstrumentGroupMock: vi.fn(async () => ({
        status: "assigned",
        group: "Group B",
        groups: ["Group A", "Group B"],
    })),
    createInstrumentGroupMock: vi.fn(async () => ({
        status: "created",
        group: "New Group",
        groups: ["Group A", "Group B", "New Group"],
    })),
    clearInstrumentGroupMock: vi.fn(async () => ({ status: "cleared" })),
    listInstrumentGroupingDefinitionsMock: vi.fn(async () => []),
}));

vi.mock("@/api", () => ({
    listInstrumentGroups: listInstrumentGroupsMock,
    assignInstrumentGroup: assignInstrumentGroupMock,
    createInstrumentGroup: createInstrumentGroupMock,
    clearInstrumentGroup: clearInstrumentGroupMock,
    listInstrumentGroupingDefinitions: listInstrumentGroupingDefinitionsMock,
}));

vi.mock("@/components/InstrumentDetail", () => ({
    InstrumentDetail: vi.fn(() => <div data-testid="instrument-detail" />),
}));

import { InstrumentTable } from "@/components/InstrumentTable";
afterEach(() => {
    vi.clearAllMocks();
});

describe("InstrumentTable", () => {
    const rows: InstrumentSummary[] = [
        {
            ticker: "ABC",
            name: "ABC Corp",
            grouping: "Group A",
            exchange: "L",
            currency: "GBP",
            instrument_type: "Equity",
            units: 10,
            market_value_gbp: 1000,
            gain_gbp: 100,
            last_price_gbp: 100,
            last_price_date: "2024-01-01",
            change_7d_pct: 1,
            change_30d_pct: 2,
        },
        {
            ticker: "XYZ",
            name: "XYZ Inc",
            grouping: "Group A",
            exchange: "N",
            currency: "USD",
            instrument_type: "Equity",
            units: 5,
            market_value_gbp: 500,
            gain_gbp: -50,
            last_price_gbp: 50,
            last_price_date: "2024-01-02",
            change_7d_pct: -1,
            change_30d_pct: -2,
        },
        {
            ticker: "DEF",
            name: "DEF Ltd",
            grouping: "Group B",
            exchange: "L",
            currency: "GBX",
            instrument_type: "Equity",
            units: 3,
            market_value_gbp: 300,
            gain_gbp: 30,
            last_price_gbp: 10,
            last_price_date: "2024-01-03",
            change_7d_pct: 0.5,
            change_30d_pct: 1,
        },
        {
            ticker: "CADI",
            name: "CAD Inc",
            exchange: "T",
            currency: "CAD",
            instrument_type: "Equity",
            units: 2,
            market_value_gbp: 200,
            gain_gbp: 20,
            last_price_gbp: 100,
            last_price_date: "2024-01-04",
            change_7d_pct: 0,
            change_30d_pct: 0,
        },
    ];

    const getSummaryButton = (title: string) =>
        screen.getByRole("button", { name: new RegExp(`Toggle ${title}`, "i") });

    const getSummaryRow = (title: string) => {
        const button = getSummaryButton(title);
        const row = button.closest("tr");
        if (!row) {
            throw new Error(`Summary row for ${title} not found`);
        }
        return row as HTMLTableRowElement;
    };

    const openGroup = (title: string) => {
        const button = getSummaryButton(title);
        if (button.getAttribute("aria-expanded") !== "true") {
            fireEvent.click(button);
        }
        return button;
    };

    const getGroupTickers = (title: string) => {
        const summaryRow = getSummaryRow(title);
        const tickers: string[] = [];
        let current = summaryRow.nextElementSibling as HTMLTableRowElement | null;
        while (current) {
            const cell = current.cells[0];
            if (!cell) {
                break;
            }
            const tickerLink = cell.querySelector("a");
            if (!tickerLink) {
                break;
            }
            tickers.push(tickerLink.textContent ?? "");
            current = current.nextElementSibling as HTMLTableRowElement | null;
        }
        return tickers;
    };

    // Defined for potential future use — currently not called in tests
    const _getGroupOrder = () =>
        screen
            .getAllByRole("button", { name: /^Toggle / })
            .map((button) => {
                const spans = button.querySelectorAll("span");
                if (spans.length >= 2) {
                    return spans[1]?.textContent ?? "";
                }
                const label = button.getAttribute("aria-label");
                return label ? label.replace(/^Toggle\s+/, "") : "";
            });

    const _expectGroupsCollapsed = () => {
        screen
            .getAllByRole("button", { name: /^Toggle / })
            .forEach((button) =>
                expect(button).toHaveAttribute("aria-expanded", "false"),
            );
    };

    it("renders groups collapsed by default with aggregated totals", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });
        const table = screen.getByRole("table");
        expect(table).toBeInTheDocument();

        const groupASummary = getSummaryRow("Group A");
        expect(within(groupASummary).getByText("£1,500.00")).toBeInTheDocument();
        expect(within(groupASummary).getByText("▲£50.00")).toBeInTheDocument();
        expect(within(groupASummary).getByText("▲3.4%")).toBeInTheDocument();
        expect(within(groupASummary).getByText("▲0.3%")).toBeInTheDocument();
        expect(within(groupASummary).getByText("▲0.7%")).toBeInTheDocument();

        expect(screen.queryByText(/Total — Group A/i)).toBeNull();

        expect(screen.queryByText("ABC")).toBeNull();

        openGroup("Group A");
        expect(screen.getByText("ABC")).toBeInTheDocument();
    });

    it("shows 90d and 1y change columns with weighted group totals", async () => {
        const longRows = rows.map((row) =>
            row.ticker === "ABC"
                ? { ...row, change_90d_pct: 6, change_1y_pct: 12 }
                : row.ticker === "XYZ"
                  ? { ...row, change_90d_pct: -3, change_1y_pct: -6 }
                  : row,
        );
        renderWithConfig(<InstrumentTable rows={longRows} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });
        const table = screen.getByRole("table");
        expect(within(table).getByText(/^90d %/)).toBeInTheDocument();
        expect(within(table).getByText(/^1y price %/)).toHaveAttribute(
            "title",
            expect.stringContaining("Price change"),
        );

        // Market-value weighted: (6×1000 − 3×500) / 1500 = 3.0; (12×1000 − 6×500) / 1500 = 6.0
        const groupASummary = getSummaryRow("Group A");
        expect(within(groupASummary).getByText("▲3.0%")).toBeInTheDocument();
        expect(within(groupASummary).getByText("▲6.0%")).toBeInTheDocument();

        openGroup("Group A");
        expect(getGroupTickers("Group A")[0]).toBe("ABC");
        fireEvent.click(within(table).getByText(/^90d %/));
        expect(getGroupTickers("Group A")[0]).toBe("XYZ");
    });

    it("shows N/A gain/cost for an all-unreliable-cost group and — for multi-instrument units (#8531)", async () => {
        const unreliableRows: InstrumentSummary[] = [
            ...rows.filter((row) => row.grouping !== "Group B"),
            { ...rows[2], gain_gbp: 0, cost_basis_source: "unknown" },
        ];
        renderWithConfig(<InstrumentTable rows={unreliableRows} />);
        await screen.findByRole("button", { name: /Toggle Group B/i });

        const groupBSummary = getSummaryRow("Group B");
        expect(within(groupBSummary).getAllByText("N/A")).toHaveLength(2);
        expect(within(groupBSummary).queryByText("£0.00")).toBeNull();
        // Single-instrument group keeps its unit count.
        expect(within(groupBSummary).getByText("3")).toBeInTheDocument();

        // Group A mixes ABC and XYZ, so 10 + 5 units is not shown.
        const groupASummary = getSummaryRow("Group A");
        expect(within(groupASummary).queryByText("15")).toBeNull();
        expect(within(groupASummary).getByText("▲£50.00")).toBeInTheDocument();
    });

    it("keeps numeric Cost/Gain in the overall totals row for a mixed portfolio (#8531)", async () => {
        const mixedRows: InstrumentSummary[] = [
            ...rows,
            { ...rows[2], ticker: "UNK", name: "Unknown Co", gain_gbp: 0, cost_basis_source: "unknown" },
        ];
        const { container } = renderWithConfig(<InstrumentTable rows={mixedRows} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });

        // Footer cells: label, units, cost, market, gain, gain %, ...
        // Cost 900 + 550 + 270 + 180 and gain 100 - 50 + 30 + 20; the
        // unknown-cost row is left out of both.
        const footerCells = (container.querySelector("tfoot tr") as HTMLTableRowElement).cells;
        expect(footerCells[2]).toHaveTextContent(/^£1,900\.00$/);
        expect(footerCells[4]).toHaveTextContent(/^▲£100\.00$/);
    });

    it("shows — for overall Cost/Gain when no row has a reliable cost (#8531)", async () => {
        const unreliable = rows.map((row) => ({
            ...row,
            gain_gbp: 0,
            cost_basis_source: "unknown",
        }));
        const { container } = renderWithConfig(<InstrumentTable rows={unreliable} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });

        // Footer cells: label, units, cost, market, gain, gain %, ...
        const footerCells = (container.querySelector("tfoot tr") as HTMLTableRowElement).cells;
        expect(footerCells[0]).toHaveTextContent("Total");
        expect(footerCells[2]).toHaveTextContent(/^—$/);
        expect(footerCells[3]).toHaveTextContent("£2,000.00");
        expect(footerCells[4]).toHaveTextContent(/^—$/);
    });

    it("blanks the overall Units total across different instruments (#12055)", async () => {
        const { container } = renderWithConfig(<InstrumentTable rows={rows} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });

        const footerCells = (container.querySelector("tfoot tr") as HTMLTableRowElement).cells;
        expect(footerCells[1]).toHaveTextContent(/^—$/);
    });

    it("keeps the overall Units total for a single instrument (#12055)", async () => {
        const { container } = renderWithConfig(<InstrumentTable rows={[rows[0]]} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });

        const footerCells = (container.querySelector("tfoot tr") as HTMLTableRowElement).cells;
        expect(footerCells[1]).toHaveTextContent(/^10$/);
    });

    it("hides group totals when showGroupTotals is false", async () => {
        render(<InstrumentTable rows={rows} showGroupTotals={false} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });

        const groupASummary = getSummaryRow("Group A");
        expect(within(groupASummary).queryByText("£1,500.00")).toBeNull();
        expect(within(groupASummary).queryByText("▲£50.00")).toBeNull();
        expect(within(groupASummary).queryByText("▲3.4%")).toBeNull();
        expect(within(groupASummary).queryByText("▲0.3%")).toBeNull();
        expect(within(groupASummary).queryByText("▲0.7%")).toBeNull();

        expect(screen.queryByText(/Total — Group A/i)).toBeNull();
    });

    it("filters rows by exchange selection", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        expect(screen.getByText("Exchanges:")).toBeInTheDocument();

        const lCheckbox = screen.getByLabelText("L");
        const nCheckbox = screen.getByLabelText("N");
        const tCheckbox = screen.getByLabelText("T");

        expect(lCheckbox).toBeChecked();
        expect(nCheckbox).toBeChecked();
        expect(tCheckbox).toBeChecked();

        openGroup("Group A");
        openGroup("Group B");
        openGroup("Ungrouped");

        expect(screen.getByText("ABC")).toBeInTheDocument();
        expect(screen.getByText("XYZ")).toBeInTheDocument();
        expect(screen.getByText("DEF")).toBeInTheDocument();
        expect(screen.getByText("CADI")).toBeInTheDocument();

        fireEvent.click(lCheckbox);
        expect(lCheckbox).not.toBeChecked();
        expect(screen.queryByText("ABC")).toBeNull();
        expect(screen.queryByText("DEF")).toBeNull();
        expect(screen.getByText("XYZ")).toBeInTheDocument();

        fireEvent.click(nCheckbox);
        expect(nCheckbox).not.toBeChecked();
        expect(screen.queryByText("XYZ")).toBeNull();
        expect(screen.getByText("CADI")).toBeInTheDocument();

        fireEvent.click(tCheckbox);
        expect(tCheckbox).not.toBeChecked();
        await waitFor(() => expect(screen.getByText("No instruments.")).toBeInTheDocument());

        fireEvent.click(lCheckbox);
        expect(lCheckbox).toBeChecked();
        openGroup("Group A");
        await waitFor(() => expect(screen.getByText("ABC")).toBeInTheDocument());
    });

    it("links each ticker to its research page (#10576)", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });
        openGroup("Group A");
        expect(screen.getByText("GBP")).toBeInTheDocument();

        // A real link, so Ctrl/middle-click can open it in a new browser tab.
        expect(screen.getByRole("link", { name: "ABC" })).toHaveAttribute(
            "href",
            "/research/ABC",
        );
    });

    it("creates FX pair ticker links and skips GBX", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });
        openGroup("Group A");
        openGroup("Group B");
        openGroup("Ungrouped");
        expect(screen.getByRole('link', { name: 'USD' })).toHaveAttribute(
            'href',
            '/research/USDGBP.FX',
        );
        expect(screen.queryByRole('link', { name: 'GBX' })).toBeNull();
        expect(screen.getByRole('link', { name: 'CAD' })).toBeInTheDocument();
    });

    it("sorts by ticker when header clicked", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });
        openGroup("Group A");
        // initial sort is ticker ascending => ABC first
        let tickers = getGroupTickers("Group A");
        expect(tickers[0]).toBe("ABC");

        fireEvent.click(within(screen.getByRole("table")).getByText(/^Ticker/));
        tickers = getGroupTickers("Group A");
        expect(tickers[0]).toBe("XYZ");
    });


    it("keeps cash instruments ahead of others across sort orders", async () => {
        const mixedRows: InstrumentSummary[] = [
            {
                ticker: "BETA",
                name: "Beta PLC",
                currency: "GBP",
                instrument_type: "Equity",
                units: 10,
                market_value_gbp: 1000,
                gain_gbp: 50,
            },
            {
                ticker: "CASHGBP",
                name: "Cash Balance",
                currency: "GBP",
                instrument_type: "Cash",
                units: 1,
                market_value_gbp: 200,
                gain_gbp: 0,
            },
            {
                ticker: "ALPHA",
                name: "Alpha Corp",
                currency: "USD",
                instrument_type: "Equity",
                units: 5,
                market_value_gbp: 500,
                gain_gbp: 25,
            },
            {
                ticker: "CASHALT",
                name: "Alt Cash",
                currency: "EUR",
                instrument_type: "ETF",
                units: 2,
                market_value_gbp: 150,
                gain_gbp: 5,
            },
        ];

        renderWithConfig(<InstrumentTable rows={mixedRows} />);
        await screen.findByRole("button", { name: /Toggle Ungrouped/i });
        openGroup("Ungrouped");

        const table = screen.getByRole("table");
        const tickerHeader = within(table).getByText(/^Ticker/);

        let tickers = getGroupTickers("Ungrouped");
        expect(tickers).toEqual(["CASHALT", "CASHGBP", "ALPHA", "BETA"]);

        fireEvent.click(tickerHeader);

        tickers = getGroupTickers("Ungrouped");
        expect(tickers).toEqual(["CASHGBP", "CASHALT", "BETA", "ALPHA"]);
    });

    it("allows toggling columns", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });
        openGroup("Group A");
        const table = screen.getByRole('table');
        expect(within(table).getByRole('columnheader', {name: /Gain %/})).toBeInTheDocument();
        const checkbox = screen.getByLabelText("Gain %");
        fireEvent.click(checkbox);
        expect(within(screen.getByRole('table')).queryByRole('columnheader', {name: /Gain %/})).toBeNull();
    });

    it("shows absolute columns when relative view disabled", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        await screen.findByRole("button", { name: /Toggle Group A/i });
        openGroup("Group A");
        const table = screen.getByRole('table');
        expect(within(table).getByRole('columnheader', { name: 'Units' })).toBeInTheDocument();
        expect(within(table).getByRole('columnheader', { name: 'Cost £' })).toBeInTheDocument();
        expect(within(table).getByRole('columnheader', { name: 'Market £' })).toBeInTheDocument();
        expect(within(table).getByRole('columnheader', { name: 'Gain £' })).toBeInTheDocument();
        expect(within(table).getByRole('columnheader', { name: 'Last £' })).toBeInTheDocument();
    });

    it("toggles relative view to hide absolute columns", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        openGroup("Group A");
        const table = () => screen.getByRole('table');
        expect(within(table()).getByRole('columnheader', { name: 'Units' })).toBeInTheDocument();
        const toggle = screen.getByLabelText('Relative view');
        await userEvent.click(toggle);
        const updatedTable = table();
        expect(within(updatedTable).queryByRole('columnheader', { name: 'Units' })).toBeNull();
        expect(within(updatedTable).queryByRole('columnheader', { name: 'Cost £' })).toBeNull();
        expect(within(updatedTable).queryByRole('columnheader', { name: 'Market £' })).toBeNull();
        expect(within(updatedTable).queryByRole('columnheader', { name: 'Gain £' })).toBeNull();
        expect(within(updatedTable).queryByRole('columnheader', { name: 'Last £' })).toBeNull();
        expect(within(updatedTable).getByRole('columnheader', { name: 'Gain %' })).toBeInTheDocument();
    });

    it("assigns an existing group via the action menu", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        openGroup("Group A");
        await waitFor(() => expect(listInstrumentGroupsMock).toHaveBeenCalled());
        const select = screen.getByLabelText("Change group for ABC");
        fireEvent.change(select, { target: { value: "Group B" } });

        await waitFor(() => expect(assignInstrumentGroupMock).toHaveBeenCalledWith("ABC", "L", "Group B"));
        const container = select.parentElement as HTMLElement;
        await waitFor(() => expect(within(container).getByText("Group B")).toBeInTheDocument());
    });

    it("creates a new group and assigns it", async () => {
        createInstrumentGroupMock.mockResolvedValueOnce({
            status: "created",
            group: "Income",
            groups: ["Group A", "Group B", "Income"],
        });
        assignInstrumentGroupMock.mockResolvedValueOnce({
            status: "assigned",
            group: "Income",
            groups: ["Group A", "Group B", "Income"],
        });
        const promptSpy = vi.spyOn(window, "prompt").mockReturnValue(" Income ");

        renderWithConfig(<InstrumentTable rows={rows} />);
        openGroup("Group A");
        await waitFor(() => expect(listInstrumentGroupsMock).toHaveBeenCalled());
        const select = screen.getByLabelText("Change group for ABC");
        fireEvent.change(select, { target: { value: "__create__" } });

        await waitFor(() => expect(createInstrumentGroupMock).toHaveBeenCalledWith("Income"));
        await waitFor(() => expect(assignInstrumentGroupMock).toHaveBeenCalledWith("ABC", "L", "Income"));
        const container = select.parentElement as HTMLElement;
        await waitFor(() => expect(within(container).getByText("Income")).toBeInTheDocument());
        promptSpy.mockRestore();
    });

    it("clears an assigned group", async () => {
        renderWithConfig(<InstrumentTable rows={rows} />);
        openGroup("Group A");
        await waitFor(() => expect(listInstrumentGroupsMock).toHaveBeenCalled());
        const select = screen.getByLabelText("Change group for ABC");
        fireEvent.change(select, { target: { value: "__clear__" } });

        await waitFor(() => expect(clearInstrumentGroupMock).toHaveBeenCalledWith("ABC", "L"));
        const container = select.parentElement as HTMLElement;
        await waitFor(() => expect(within(container).getByText("—")).toBeInTheDocument());
    });
});

describe("InstrumentTable unknown cost basis (#7785)", () => {
    it("shows N/A instead of a confident £0.00 gain for unknown-cost rows", () => {
        const rows: InstrumentSummary[] = [
            {
                ticker: "UNK",
                name: "Unknown Cost Corp",
                grouping: "Group A",
                exchange: "L",
                currency: "GBP",
                instrument_type: "Equity",
                units: 10,
                market_value_gbp: 1000,
                gain_gbp: 0,
                gain_pct: 0,
                cost_basis_source: "unknown",
                last_price_gbp: 100,
                last_price_date: "2024-01-01",
                change_7d_pct: 1,
                change_30d_pct: 2,
            },
        ];
        renderWithConfig(<InstrumentTable rows={rows} />);
        fireEvent.click(screen.getByRole("button", { name: /Toggle Group A/i }));
        const row = screen.getByText("Unknown Cost Corp").closest("tr") as HTMLElement;
        expect(within(row).getAllByText("N/A").length).toBe(3);
        expect(within(row).queryByText("0.0%")).toBeNull();
    });

    it("shows N/A with the implausible-book-cost tooltip for book_suspect rows (#8472)", () => {
        const rows: InstrumentSummary[] = [
            {
                ticker: "AV",
                name: "Aviva",
                grouping: "Group A",
                exchange: "L",
                currency: "GBP",
                instrument_type: "Equity",
                units: 50,
                market_value_gbp: 33620,
                gain_gbp: 0,
                gain_pct: null,
                cost_basis_source: "book_suspect",
                last_price_gbp: 672.4,
                last_price_date: "2024-01-01",
                change_7d_pct: 1,
                change_30d_pct: 2,
            },
        ];
        renderWithConfig(<InstrumentTable rows={rows} />);
        fireEvent.click(screen.getByRole("button", { name: /Toggle Group A/i }));
        const row = screen.getByText("Aviva").closest("tr") as HTMLElement;
        expect(within(row).getAllByText("N/A").length).toBe(3);
        expect(
            within(row).getAllByTitle(
                "Book cost looks implausible against the price — gain hidden until it is checked",
            ).length,
        ).toBe(3);
    });
});
