import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/api", () => ({ getGroups: vi.fn().mockResolvedValue([]) }));
vi.mock("@/hooks/useFetch", () => ({
  default: () => ({ data: [] }),
}));
import {
  configContext,
  type ConfigContextValue,
} from "@/ConfigContext";
import { useRouteMode } from "@/hooks/useRouteMode";
import { type ReactNode, useRef } from "react";

/** Minimal config with all tabs enabled including trail. */
const allTabsConfig: ConfigContextValue = {
  ...configContext._currentValue,
  tabs: {
    ...configContext._currentValue.tabs,
    trail: true,
  },
};

describe("useRouteMode", () => {
  it("defaults to group mode on root path", async () => {
    window.history.pushState({}, "", "/");

    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={["/"]}>{children}</MemoryRouter>
    );

    const { result } = renderHook(
      () => ({ route: useRouteMode(), location: useLocation() }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.route.mode).toBe("group"));
    expect(result.current.location.pathname).toBe("/");
  });

  it("recognizes trail mode", async () => {
    window.history.pushState({}, "", "/trail");

    // trail is disabled in defaultTabs — supply a config that enables it so the
    // hook does not redirect away from /trail to the first enabled tab.
    const wrapper = ({ children }: { children: ReactNode }) => (
      <configContext.Provider value={allTabsConfig}>
        <MemoryRouter initialEntries={["/trail"]}>{children}</MemoryRouter>
      </configContext.Provider>
    );

    const { result } = renderHook(
      () => ({ route: useRouteMode(), location: useLocation() }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.route.mode).toBe("trail"));
    expect(result.current.location.pathname).toBe("/trail");
  });

  it("uses group slug from query string", async () => {
    window.history.pushState({}, "", "/?group=kids");

    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={["/?group=kids"]}>{children}</MemoryRouter>
    );

    const { result } = renderHook(
      () => ({ route: useRouteMode(), location: useLocation() }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.route.mode).toBe("group"));
    expect(result.current.route.selectedGroup).toBe("kids");
  });
  it.each([
    ["/?owner=steve&account=isa", "group", "steve", "isa"],
    ["/?account=isa", "group", "", "isa"],
    ["/portfolio/steve?account=isa", "owner", "steve", "isa"],
  ] as const)(
    "derives mode and complete URL scope from %s",
    async (entry, expectedMode, expectedOwner, expectedAccount) => {
      const previousUrl = window.location.href;
      try {
        window.history.pushState({}, "", entry);
        const wrapper = ({ children }: { children: ReactNode }) => (
          <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
        );
        const { result } = renderHook(() => useRouteMode(), { wrapper });
        await waitFor(() => expect(result.current.mode).toBe(expectedMode));
        expect(result.current.selectedOwner).toBe(expectedOwner);
        expect(result.current.selectedAccount).toBe(expectedAccount);
      } finally {
        window.history.replaceState({}, "", previousUrl);
      }
    },
  );
  it.each(["/", "/?owner=x", "/?owner=x&account=y"])(
    "settles without a render loop for %s",
    async (entry) => {
      window.history.pushState({}, "", entry);
      const wrapper = ({ children }: { children: ReactNode }) => (
        <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
      );
      const { result } = renderHook(
        () => {
          const renderCount = useRef(0);
          renderCount.current += 1;
          return { route: useRouteMode(), renderCount: renderCount.current };
        },
        { wrapper },
      );

      await waitFor(() => {
        expect(result.current.route.mode).toBe("group");
        expect(result.current.route.selectedOwner).toBe(
          entry.includes("owner=x") ? "x" : "",
        );
        expect(result.current.route.selectedAccount).toBe(
          entry.includes("account=y") ? "y" : "",
        );
      });

      expect(result.current.renderCount).toBeLessThanOrEqual(2);
    },
  );
  it("navigates to first enabled tab when movers is disabled", async () => {
    window.history.pushState({}, "", "/movers");

    const tabs = {
      group: false,
      owner: true,
      instrument: false,
      performance: false,
      transactions: false,
      trading: false,
      screener: false,
      timeseries: false,
      watchlist: false,
      movers: false,
      market: false,
      allocation: false,
      rebalance: false,
      instrumentadmin: false,
      dataadmin: false,
      virtual: false,
      support: false,
      settings: false,
      pension: false,
      scenario: false,
      reports: false,
    };

    const config: ConfigContextValue = {
      relativeViewEnabled: false,
      disabledTabs: ["movers"],
      tabs,
      theme: "system",
      refreshConfig: async () => {},
      setRelativeViewEnabled: () => {},
      reportingCurrency: "GBP",
    };

    const wrapper = ({ children }: { children: ReactNode }) => (
      <configContext.Provider value={config}>
        <MemoryRouter initialEntries={["/movers"]}>{children}</MemoryRouter>
      </configContext.Provider>
    );

    const { result } = renderHook(
      () => ({ route: useRouteMode(), location: useLocation() }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.route.mode).toBe("owner"));
  });

  it.each(["/pension/forecast", "/tax-tools"])(
    "opens %s on the owner a link names, without undoing a later pick (#12187)",
    async (path) => {
      window.history.pushState({}, "", "/");
      function Probe() {
        const { selectedOwner, setSelectedOwner } = useRouteMode();
        return (
          <>
            <p data-testid="owner">{selectedOwner}</p>
            <button type="button" onClick={() => setSelectedOwner("sam")}>
              pick sam
            </button>
            {/* A click, as the test setup stubs useNavigate out. */}
            <Link to={`${path}?owner=alex`}>alex</Link>
          </>
        );
      }
      render(
        <MemoryRouter initialEntries={["/"]}>
          <Probe />
        </MemoryRouter>,
      );
      const owner = screen.getByTestId("owner");

      fireEvent.click(screen.getByRole("link", { name: "alex" }));
      await waitFor(() => expect(owner).toHaveTextContent("alex"));
      fireEvent.click(screen.getByRole("button", { name: "pick sam" }));
      expect(owner).toHaveTextContent("sam");
      // The same link again, as from the plan status on the page itself.
      fireEvent.click(screen.getByRole("link", { name: "alex" }));
      await waitFor(() => expect(owner).toHaveTextContent("alex"));
    },
  );
});
