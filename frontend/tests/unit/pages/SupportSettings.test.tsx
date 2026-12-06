import { render, screen, within, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetConfig = vi.hoisted(() => vi.fn());
const mockUpdateConfig = vi.hoisted(() => vi.fn());
const mockGetOwners = vi.hoisted(() => vi.fn());
const mockSavePushSubscription = vi.hoisted(() => vi.fn());
const mockDeletePushSubscription = vi.hoisted(() => vi.fn());
const mockCheckPortfolioHealth = vi.hoisted(() => vi.fn());
const mockFetch = vi.hoisted(() => vi.fn());
const mockRefreshPrices = vi.hoisted(() => vi.fn());
const mockGetRefreshPricesProgress = vi.hoisted(() => vi.fn());
const mockGetMcpTools = vi.hoisted(() => vi.fn());
const mockGetAppUpdateStatus = vi.hoisted(() => vi.fn());
const mockGetMcpServerStatus = vi.hoisted(() => vi.fn());
const mockGetDataSyncStatus = vi.hoisted(() => vi.fn());
const mockClearFetchCache = vi.hoisted(() => vi.fn());
const mockGetConfigSources = vi.hoisted(() => vi.fn());

vi.mock('@/utils/fetchCache', async () => {
  const actual =
    await vi.importActual<typeof import('@/utils/fetchCache')>(
      '@/utils/fetchCache'
    );
  return { ...actual, clearFetchCache: mockClearFetchCache };
});

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return {
    ...actual,
    API_BASE: '',
    getConfig: mockGetConfig,
    updateConfig: mockUpdateConfig,
    getOwners: mockGetOwners,
    savePushSubscription: mockSavePushSubscription,
    deletePushSubscription: mockDeletePushSubscription,
    checkPortfolioHealth: mockCheckPortfolioHealth,
    refreshPrices: mockRefreshPrices,
    getRefreshPricesProgress: mockGetRefreshPricesProgress,
    getMcpTools: mockGetMcpTools,
    getAppUpdateStatus: mockGetAppUpdateStatus,
    getMcpServerStatus: mockGetMcpServerStatus,
    getDataSyncStatus: mockGetDataSyncStatus,
    getConfigSources: mockGetConfigSources,
  };
});

import Support from '@/pages/Support';
import en from '@/locales/en/translation.json';
import { setAuthToken } from '@/api';
import { MCP_TOOL_SETUP_DOCS_URL } from '@/utils/docsLinks';

function renderSupport(search = '') {
  return render(
    <MemoryRouter initialEntries={[`/support${search}`]}>
      <Support />
    </MemoryRouter>
  );
}

function openGroup(group: string) {
  return renderSupport(`?view=settings&group=${group}`);
}

function saveButton(group: keyof typeof en.support.settings.groups) {
  const name = en.support.settings.saveGroup.replace(
    '{{group}}',
    en.support.settings.groups[group]
  );
  return screen.getByRole('button', { name });
}

async function retype(input: HTMLElement, text: string) {
  await userEvent.clear(input);
  if (text) await userEvent.type(input, text);
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  setAuthToken(null);
  mockFetch.mockResolvedValue({ ok: true, text: async () => 'log entry' });
  vi.stubGlobal('fetch', mockFetch);
  mockGetConfig.mockResolvedValue({
    flag: true,
    theme: 'system',
    tabs: {
      group: true,
      owner: true,
      instrument: true,
      trading: true,
      support: true,
      reports: true,
      allocation: false,
      scenario: false,
      market: true,
      rebalance: false,
      pension: true,
    },
  });
  mockGetOwners.mockResolvedValue([{ owner: 'alex', accounts: [] }]);
  mockGetConfigSources.mockResolvedValue({ overridden: {}, env_only: {} });
  // Default to a non-local deployment: the update route 404s and the
  // section stays hidden (covered in AppUpdateSection.test.tsx).
  mockGetAppUpdateStatus.mockRejectedValue(
    Object.assign(new Error('Not Found'), { status: 404 })
  );
  mockGetMcpServerStatus.mockRejectedValue(
    Object.assign(new Error('Not Found'), { status: 404 })
  );
  mockGetDataSyncStatus.mockRejectedValue(
    Object.assign(new Error('Forbidden'), { status: 403 })
  );
  mockGetMcpTools.mockResolvedValue({
    tools: [
      { name: 'get_portfolio', description: 'Portfolio', enabled: true },
      { name: 'read_data_file', description: 'Read a file', enabled: true },
    ],
    mcp_error: null,
  });
  mockRefreshPrices.mockResolvedValue({ status: 'ok', tickers: 0 });
  mockGetRefreshPricesProgress.mockResolvedValue({
    running: false,
    total: 0,
    completed: 0,
    current_ticker: null,
  });
});

afterEach(() => {
  window.history.replaceState(null, '', window.location.pathname);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Support settings', () => {
  it('lists MCP tools, all on, and saves a switched-off tool under the mcp section', async () => {
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('chat');

    expect(
      await screen.findByRole('heading', { name: en.support.config.mcpTools })
    ).toBeInTheDocument();
    const readFile = await screen.findByLabelText('read_data_file');
    expect(readFile).toBeChecked();
    expect(screen.getByLabelText('get_portfolio')).toBeChecked();

    await act(async () => {
      await userEvent.click(readFile);
    });
    await act(async () => {
      await userEvent.click(saveButton('chat'));
    });

    expect(mockUpdateConfig).toHaveBeenCalledWith({
      mcp: { mcp_tools: { get_portfolio: true, read_data_file: false } },
    });
  });

  it('edits mcp_github_repo as an ordinary config parameter', async () => {
    mockGetConfig.mockResolvedValue({
      theme: 'system',
      mcp_github_repo: 'octo/tracker',
      mcp_tools: { read_data_file: false },
      tabs: { group: true },
    });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('chat');

    const repo = await screen.findByDisplayValue('octo/tracker');
    await act(async () => {
      await userEvent.clear(repo);
      await userEvent.type(repo, 'octo/new-repo');
    });
    await act(async () => {
      await userEvent.click(saveButton('chat'));
    });

    // The mcp_tools map is never echoed back from the generic form.
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      mcp_github_repo: 'octo/new-repo',
    });
  });

  it('groups MCP tools by toolset with a toggle per toolset (#8587)', async () => {
    mockGetMcpTools.mockResolvedValue({
      tools: [
        {
          name: 'create_price_trigger',
          description: '',
          enabled: true,
          toolset: 'triggers',
        },
        {
          name: 'get_portfolio',
          description: 'Portfolio',
          enabled: true,
          toolset: 'portfolio',
        },
        {
          name: 'navigate_to_page',
          description: 'Open a page',
          enabled: true,
          toolset: null,
        },
      ],
      toolsets: [
        { name: 'portfolio', enabled: true },
        { name: 'triggers', enabled: false },
      ],
      mcp_error: null,
    });
    openGroup('chat');

    const portfolio = await screen.findByRole('group', {
      name: 'portfolio toolset',
    });
    expect(within(portfolio).getByLabelText('get_portfolio')).toBeEnabled();
    const triggers = screen.getByRole('group', { name: 'triggers toolset' });
    expect(
      within(triggers).getByLabelText('triggers toolset')
    ).not.toBeChecked();
    // A tool keeps its own switch, but cannot be used while its toolset is off.
    const trigger = within(triggers).getByLabelText('create_price_trigger');
    expect(trigger).toBeChecked();
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAccessibleDescription(
      en.support.config.mcpToolsetOff
    );
    const other = screen.getByRole('group', {
      name: en.support.config.mcpOtherTools,
    });
    expect(within(other).getByLabelText('navigate_to_page')).toBeEnabled();
  });

  it('saves a toolset switch together with the tool switches', async () => {
    mockUpdateConfig.mockResolvedValue(undefined);
    mockGetMcpTools.mockResolvedValue({
      tools: [
        {
          name: 'get_portfolio',
          description: '',
          enabled: true,
          toolset: 'portfolio',
        },
      ],
      toolsets: [
        { name: 'portfolio', enabled: true },
        { name: 'web', enabled: true },
      ],
      mcp_error: null,
    });
    openGroup('chat');

    await userEvent.click(await screen.findByLabelText('portfolio toolset'));
    expect(screen.getByLabelText('get_portfolio')).toBeDisabled();
    await act(async () => {
      await userEvent.click(saveButton('chat'));
    });

    expect(mockUpdateConfig).toHaveBeenCalledWith({
      mcp: {
        mcp_tools: { get_portfolio: true },
        mcp_toolsets: { portfolio: false, web: true },
      },
    });
  });

  it('shows why the MCP tool list is incomplete', async () => {
    mockGetMcpTools.mockResolvedValue({
      tools: [],
      mcp_error: 'MCP_SERVER_URL is not set',
    });
    openGroup('chat');

    expect(
      await screen.findByText('MCP_SERVER_URL is not set')
    ).toBeInTheDocument();
  });

  it('marks an MCP tool the server reports as not configured, keeping its switch', async () => {
    const reason =
      'Web search is not configured: set ALLOTMINT_MCP_BRAVE_API_KEY to a Brave Search API key.';
    mockGetMcpTools.mockResolvedValue({
      tools: [
        {
          name: 'get_portfolio',
          description: 'Portfolio',
          enabled: true,
          not_configured: null,
        },
        {
          name: 'search_web',
          description: 'Search',
          enabled: true,
          not_configured: reason,
        },
      ],
      mcp_error: null,
    });
    openGroup('chat');

    const searchWeb = await screen.findByLabelText('search_web');
    expect(searchWeb).toBeChecked();
    expect(searchWeb).toHaveAccessibleDescription(
      `${en.support.config.mcpToolNotConfigured}: ${reason} ${en.support.config.mcpToolSetupLink}`
    );
    const setupLinks = screen.getAllByRole('link', {
      name: en.support.config.mcpToolSetupLink,
    });
    expect(setupLinks).toHaveLength(1);
    // The anchor itself is checked against the runbook in docsLinks.test.ts.
    expect(setupLinks[0]).toHaveAttribute('href', MCP_TOOL_SETUP_DOCS_URL);
    expect(setupLinks[0]).toHaveAttribute('target', '_blank');
    expect(setupLinks[0]).toHaveAttribute('rel', 'noopener noreferrer');
    expect(
      screen.getByLabelText('get_portfolio')
    ).not.toHaveAccessibleDescription();
    expect(
      screen.getAllByText(new RegExp(en.support.config.mcpToolNotConfigured))
    ).toHaveLength(1);
    // The note's id comes from the tool name, not its list position.
    expect(searchWeb).toHaveAttribute(
      'aria-describedby',
      'mcp-tool-status-search_web'
    );
  });

  it('derives a safe note id from MCP tool names with characters invalid in an id', async () => {
    mockGetMcpTools.mockResolvedValue({
      tools: [
        {
          name: 'web search.v2',
          description: 'Search',
          enabled: true,
          not_configured: 'missing key',
        },
      ],
      mcp_error: null,
    });
    openGroup('chat');

    const tool = await screen.findByLabelText('web search.v2');
    expect(tool).toHaveAttribute(
      'aria-describedby',
      'mcp-tool-status-web-search-v2'
    );
    expect(tool).toHaveAccessibleDescription(
      `${en.support.config.mcpToolNotConfigured}: missing key ${en.support.config.mcpToolSetupLink}`
    );
  });

  it('keeps the old local login link working (#11625)', async () => {
    window.history.replaceState(null, '', '#local-login-override');
    renderSupport();
    expect(
      await screen.findByLabelText(en.support.localLogin.label)
    ).toBeVisible();
  });

  it('lists page switches under their menu names and saves them', async () => {
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('pages');
    const instrument = await screen.findByRole('checkbox', {
      name: en.app.modes.instrument,
    });
    expect(instrument).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: en.app.modes.allocation })
    ).not.toBeChecked();
    await userEvent.click(instrument);
    await userEvent.click(saveButton('pages'));
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      ui: { tabs: expect.objectContaining({ instrument: false, group: true }) },
    });
  });

  it('saves only the fields that changed in that group (#7896)', async () => {
    mockGetConfig.mockResolvedValue({
      uvicorn_port: 5,
      data_root: '/data',
      stooq_timeout: 10,
      tabs: { group: true },
    });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('market');
    await retype(await screen.findByDisplayValue('10'), '12');
    // An unsaved edit survives a change of group and is not saved with another.
    await userEvent.selectOptions(
      screen.getByLabelText(en.support.settings.groupSelect),
      'advanced'
    );
    const port = await screen.findByRole('textbox', {
      name: en.support.config.labels.uvicorn_port,
    });
    await retype(port, '7');
    await userEvent.click(saveButton('advanced'));
    expect(mockUpdateConfig).toHaveBeenCalledWith({ uvicorn_port: 7 });
    await userEvent.selectOptions(
      screen.getByLabelText(en.support.settings.groupSelect),
      'market'
    );
    expect(await screen.findByDisplayValue('12')).toBeInTheDocument();
    expect(saveButton('market')).toBeEnabled();
  });

  it('has nothing to save until something changes, and can discard', async () => {
    mockGetConfig.mockResolvedValue({ stooq_timeout: 10, tabs: {} });
    openGroup('market');
    const input = await screen.findByDisplayValue('10');
    expect(saveButton('market')).toBeDisabled();
    await retype(input, '11');
    expect(saveButton('market')).toBeEnabled();
    await userEvent.click(
      screen.getByRole('button', { name: en.support.settings.discard })
    );
    expect(input).toHaveValue('10');
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('sends each type of value as the backend expects it', async () => {
    mockGetConfig.mockResolvedValue({
      count: 5,
      repo_name: 'abc',
      allowed_emails: ['a@x.com'],
      demo_identity: 'steve',
      demo_link_ttl_hours: 72,
      tabs: {},
    });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('signin');
    const labels = en.support.config.labels;
    await retype(
      await screen.findByRole('textbox', { name: labels.allowed_emails }),
      'a@x.com{enter}b@x.com'
    );
    await retype(
      screen.getByRole('textbox', { name: labels.demo_identity }),
      '123'
    );
    await retype(
      screen.getByRole('textbox', { name: labels.demo_link_ttl_hours }),
      '24'
    );
    // allowed_emails can lock people out, so it is confirmed first.
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: en.support.settings.confirmDangerous,
      })
    );
    await userEvent.click(saveButton('signin'));
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      allowed_emails: ['a@x.com', 'b@x.com'],
      demo_identity: '123',
      demo_link_ttl_hours: 24,
    });
  });

  it('keeps unknown keys editable under Advanced, with their old typing (#11623)', async () => {
    mockGetConfig.mockResolvedValue({ count: 5, repo_name: 'abc', tabs: {} });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('advanced');
    await retype(await screen.findByRole('textbox', { name: 'count' }), '8');
    await retype(screen.getByRole('textbox', { name: 'repo_name' }), '123');
    await userEvent.click(saveButton('advanced'));
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      count: 8,
      repo_name: '123',
    });
  });

  it('edits object settings field by field under their section', async () => {
    mockGetConfig.mockResolvedValue({
      trend_watch: { min_signals: 2, max_tool_calls: 8 },
      error_summary: { default_command: ['x'] },
      tabs: {},
    });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('trading');
    const input = await screen.findByRole('textbox', {
      name: en.support.config.objectLabels.trend_watch.min_signals,
    });
    await retype(input, '3');
    await userEvent.click(saveButton('trading'));
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      trading: { trend_watch: { min_signals: 3 } },
    });
    expect(screen.queryByText(/\[object Object\]/)).toBeNull();
  });

  it("shows the server's reason next to the rejected setting (#11623)", async () => {
    const reason =
      "uvicorn_port: must be a whole number from 1 to 65535, got 'abc'";
    mockGetConfig.mockResolvedValue({ uvicorn_port: 5, tabs: {} });
    mockUpdateConfig.mockRejectedValue(
      Object.assign(new Error(reason), {
        body: { detail: reason, field: 'uvicorn_port' },
      })
    );
    openGroup('advanced');
    const input = await screen.findByRole('textbox', {
      name: en.support.config.labels.uvicorn_port,
    });
    await retype(input, 'abc');
    await userEvent.click(saveButton('advanced'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(reason);
    expect(input.parentElement).toContainElement(alert);
    expect(
      screen.getByText(`${en.support.status.error}: ${reason}`)
    ).toBeInTheDocument();
    expect(input).toHaveValue('abc');
  });

  it('does not re-send local_login_email on Save after the override was changed (#7933)', async () => {
    mockGetOwners.mockResolvedValue([
      { owner: 'alex', email: 'alex@example.com', accounts: [] },
      { owner: 'steve', email: 'steve@example.com', accounts: [] },
    ]);
    mockGetConfig.mockResolvedValue({
      local_login_email: 'alex@example.com',
      demo_identity: 'steve',
      tabs: {},
    });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('signin');
    const select = await screen.findByLabelText(en.support.localLogin.label);
    await within(select).findByRole('option', { name: /steve@example\.com/ });
    await userEvent.selectOptions(select, 'steve@example.com');
    await userEvent.click(
      screen.getByRole('button', { name: en.support.localLogin.confirm })
    );
    await waitFor(() => expect(select).not.toBeDisabled());
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      auth: { local_login_email: 'steve@example.com' },
    });
    expect(saveButton('signin')).toBeDisabled();
    await retype(
      screen.getByRole('textbox', {
        name: en.support.config.labels.demo_identity,
      }),
      'alex'
    );
    await userEvent.click(saveButton('signin'));
    expect(mockUpdateConfig).toHaveBeenLastCalledWith({
      demo_identity: 'alex',
    });
  });

  it('labels and describes settings, keeping the key visible', async () => {
    mockGetConfig.mockResolvedValue({
      app_env: 'local',
      theme: 'system',
      not_a_known_key: 'x',
      tabs: {},
    });
    openGroup('advanced');
    const appEnv = await screen.findByRole('combobox', {
      name: en.support.config.labels.app_env,
    });
    expect(appEnv).toHaveAccessibleDescription(
      [
        en.support.config.descriptions.app_env,
        en.support.settings.flags.restart,
        en.support.settings.flags.dangerous,
      ].join(' ')
    );
    expect(screen.getByText('app_env')).toBeInTheDocument();
    const unknown = screen.getByRole('textbox', { name: 'not_a_known_key' });
    expect(unknown).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(/support\.config\./)).toBeNull();
  });

  it('selects the theme from a named group of radios', async () => {
    openGroup('appearance');
    const group = await screen.findByRole('group', {
      name: en.support.config.labels.theme,
    });
    const dark = within(group).getByRole('radio', { name: 'dark' });
    await userEvent.click(dark);
    expect(dark).toBeChecked();
  });

  it('finds settings in any group by label, key or page name', async () => {
    mockGetConfig.mockResolvedValue({
      stooq_timeout: 10,
      demo_identity: 'steve',
      tabs: { instrument: true },
    });
    openGroup('signin');
    const search = await screen.findByRole('searchbox', {
      name: en.support.settings.search,
    });
    await userEvent.type(search, 'stooq');
    expect(await screen.findByDisplayValue('10')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('steve')).toBeNull();
    await retype(search, en.app.modes.instrument);
    expect(
      await screen.findByRole('checkbox', { name: en.app.modes.instrument })
    ).toBeChecked();
    await retype(search, 'zzzz');
    expect(
      await screen.findByText(
        en.support.settings.matches.replace('{{count}}', '0')
      )
    ).toBeInTheDocument();
  });

  it('reports a failed load and retries', async () => {
    mockGetConfig.mockRejectedValueOnce(new Error('boom'));
    openGroup('market');
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
    await userEvent.click(
      screen.getByRole('button', { name: en.common.retry })
    );
    expect(
      await screen.findByRole('button', { name: /^Save / })
    ).toBeInTheDocument();
  });

  it('lists pending changes before they are saved (#11625)', async () => {
    mockGetConfig.mockResolvedValue({
      stooq_timeout: 10,
      offline_mode: false,
      tabs: {},
    });
    openGroup('market');
    expect(
      screen.queryByRole('region', { name: en.support.settings.pendingChanges })
    ).toBeNull();
    await retype(await screen.findByDisplayValue('10'), '12');
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: en.support.config.labels.offline_mode,
      })
    );
    const summary = screen.getByRole('region', {
      name: en.support.settings.pendingChanges,
    });
    const items = within(summary).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(
      `${en.support.config.labels.stooq_timeout}: 10 → 12`
    );
    expect(items[1]).toHaveTextContent(
      `${en.support.config.labels.offline_mode}: ${en.support.settings.off} → ${en.support.settings.on}`
    );
    // Nothing risky, so nothing to confirm.
    expect(within(summary).queryByRole('checkbox')).toBeNull();
    expect(saveButton('market')).toBeEnabled();
  });

  it('asks for confirmation before saving a risky change, again after a further edit', async () => {
    mockGetConfig.mockResolvedValue({
      app_env: 'local',
      uvicorn_port: 5,
      tabs: {},
    });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('advanced');
    const appEnv = await screen.findByRole('combobox', {
      name: en.support.config.labels.app_env,
    });
    await userEvent.selectOptions(appEnv, 'production');
    expect(saveButton('advanced')).toBeDisabled();
    const confirm = screen.getByRole('checkbox', {
      name: en.support.settings.confirmDangerous,
    });
    await userEvent.click(confirm);
    expect(saveButton('advanced')).toBeEnabled();
    // The confirmation covers those values only.
    await userEvent.selectOptions(appEnv, 'aws');
    expect(confirm).not.toBeChecked();
    expect(saveButton('advanced')).toBeDisabled();
    // Enter in a text box does not get round it either.
    await userEvent.type(
      screen.getByRole('textbox', {
        name: en.support.config.labels.uvicorn_port,
      }),
      '{enter}'
    );
    expect(mockUpdateConfig).not.toHaveBeenCalled();
    await userEvent.click(confirm);
    await userEvent.click(saveButton('advanced'));
    expect(mockUpdateConfig).toHaveBeenCalledWith({ app_env: 'aws' });
  });

  it('needs a fresh confirmation after a risky edit is undone and made again', async () => {
    mockGetConfig.mockResolvedValue({ app_env: 'local', tabs: {} });
    openGroup('advanced');
    const appEnv = await screen.findByRole('combobox', {
      name: en.support.config.labels.app_env,
    });
    await userEvent.selectOptions(appEnv, 'production');
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: en.support.settings.confirmDangerous,
      })
    );
    await userEvent.selectOptions(appEnv, 'local');
    await userEvent.selectOptions(appEnv, 'production');
    expect(
      screen.getByRole('checkbox', {
        name: en.support.settings.confirmDangerous,
      })
    ).not.toBeChecked();
    expect(saveButton('advanced')).toBeDisabled();
  });

  it('shows the restart notice only in the group that was saved', async () => {
    mockGetConfig.mockResolvedValue({ uvicorn_port: 5, tabs: {} });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('advanced');
    await retype(
      await screen.findByRole('textbox', {
        name: en.support.config.labels.uvicorn_port,
      }),
      '7'
    );
    mockGetConfig.mockResolvedValue({ uvicorn_port: 7, tabs: {} });
    await userEvent.click(saveButton('advanced'));
    const notice = en.support.settings.savedNeedsRestart.replace(
      '{{settings}}',
      en.support.config.labels.uvicorn_port
    );
    expect(await screen.findByText(notice)).toBeInTheDocument();
    await userEvent.selectOptions(
      screen.getByLabelText(en.support.settings.groupSelect),
      'market'
    );
    expect(
      await screen.findByText(en.support.settings.noChanges)
    ).toBeInTheDocument();
    expect(screen.queryByText(notice)).toBeNull();
  });

  it('says which saved changes wait for a restart (#11625)', async () => {
    mockGetConfig.mockResolvedValue({
      uvicorn_port: 5,
      snapshot_warm_days: 3,
      tabs: {},
    });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('advanced');
    const port = await screen.findByRole('textbox', {
      name: en.support.config.labels.uvicorn_port,
    });
    expect(port).toHaveAccessibleDescription(
      `${en.support.config.descriptions.uvicorn_port} ${en.support.settings.flags.restart}`
    );
    await retype(port, '7');
    expect(
      screen.getByRole('region', { name: en.support.settings.pendingChanges })
    ).toHaveTextContent(en.support.settings.flags.restartShort);
    mockGetConfig.mockResolvedValue({
      uvicorn_port: 7,
      snapshot_warm_days: 3,
      tabs: {},
    });
    await userEvent.click(saveButton('advanced'));
    expect(
      await screen.findByText(
        en.support.settings.savedNeedsRestart.replace(
          '{{settings}}',
          en.support.config.labels.uvicorn_port
        )
      )
    ).toHaveAttribute('role', 'status');
  });

  it('keeps the Support page switch on, so the page cannot hide itself (#11625)', async () => {
    openGroup('pages');
    const support = await screen.findByRole('checkbox', {
      name: en.app.modes.support,
    });
    expect(support).toBeChecked();
    expect(support).toBeDisabled();
    expect(support).toHaveAccessibleDescription(
      en.support.settings.supportLocked
    );
    // Saving another page switch keeps it on.
    mockUpdateConfig.mockResolvedValue(undefined);
    await userEvent.click(
      screen.getByRole('checkbox', { name: en.app.modes.instrument })
    );
    await userEvent.click(saveButton('pages'));
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      ui: {
        tabs: expect.objectContaining({ support: true, instrument: false }),
      },
    });
  });

  it('lets the Support page switch be turned on when config.yaml left it off', async () => {
    mockGetConfig.mockResolvedValue({ tabs: { support: false } });
    mockUpdateConfig.mockResolvedValue(undefined);
    openGroup('pages');
    const support = await screen.findByRole('checkbox', {
      name: en.app.modes.support,
    });
    expect(support).toBeEnabled();
    await userEvent.click(support);
    await userEvent.click(saveButton('pages'));
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      ui: { tabs: expect.objectContaining({ support: true }) },
    });
  });

  it('asks before the local login override switches user, and can cancel (#11625)', async () => {
    mockGetOwners.mockResolvedValue([
      { owner: 'alex', email: 'alex@example.com', accounts: [] },
      { owner: 'steve', email: 'steve@example.com', accounts: [] },
    ]);
    mockGetConfig.mockResolvedValue({
      local_login_email: 'alex@example.com',
      tabs: {},
    });
    openGroup('signin');
    const select = await screen.findByLabelText(en.support.localLogin.label);
    await within(select).findByRole('option', { name: /steve@example\.com/ });
    await userEvent.selectOptions(select, 'steve@example.com');
    const prompt = screen.getByRole('group', {
      name: en.support.localLogin.confirmTitle,
    });
    expect(prompt).toHaveTextContent(/steve@example\.com/);
    expect(mockUpdateConfig).not.toHaveBeenCalled();
    await userEvent.click(
      within(prompt).getByRole('button', { name: en.support.localLogin.cancel })
    );
    expect(select).toHaveValue('alex@example.com');
    expect(
      screen.queryByRole('group', { name: en.support.localLogin.confirmTitle })
    ).toBeNull();
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('shows settings an environment variable sets as read-only, naming it (#11625)', async () => {
    mockGetConfig.mockResolvedValue({
      data_root: '/srv/data',
      uvicorn_port: 5,
      chat_model: 'model-x',
      tabs: {},
    });
    mockGetConfigSources.mockResolvedValue({
      overridden: { data_root: 'DATA_ROOT' },
      env_only: { chat_model: 'CHAT_MODEL' },
    });
    openGroup('advanced');
    const dataRoot = await screen.findByRole('textbox', {
      name: en.support.config.labels.data_root,
    });
    await waitFor(() => expect(dataRoot).toHaveAttribute('readonly'));
    expect(dataRoot).toHaveValue('/srv/data');
    expect(dataRoot).toHaveAccessibleDescription(
      en.support.settings.envOverridden.replace('{{variable}}', 'DATA_ROOT')
    );
    // Settings the environment does not set stay editable.
    expect(
      screen.getByRole('textbox', {
        name: en.support.config.labels.uvicorn_port,
      })
    ).not.toHaveAttribute('readonly');

    await userEvent.selectOptions(
      screen.getByLabelText(en.support.settings.groupSelect),
      'chat'
    );
    const model = await screen.findByRole('textbox', {
      name: en.support.config.labels.chat_model,
    });
    expect(model).toHaveAttribute('readonly');
    expect(model).toHaveAccessibleDescription(
      en.support.settings.envOnly.replace('{{variable}}', 'CHAT_MODEL')
    );
  });

  it('keeps every setting editable when the sources cannot be loaded', async () => {
    mockGetConfigSources.mockRejectedValue(new Error('Not Found'));
    mockGetConfig.mockResolvedValue({ data_root: '/srv/data', tabs: {} });
    openGroup('advanced');
    const dataRoot = await screen.findByRole('textbox', {
      name: en.support.config.labels.data_root,
    });
    expect(dataRoot).not.toHaveAttribute('readonly');
  });

  it('offers one control for the local login override (#11625)', async () => {
    mockGetConfig.mockResolvedValue({
      local_login_email: 'alex@example.com',
      tabs: {},
    });
    openGroup('signin');
    await screen.findByLabelText(en.support.localLogin.label);
    expect(screen.getAllByText('local_login_email')).toHaveLength(1);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(
      screen.getByRole('combobox', { name: en.support.localLogin.label })
    ).toBeInTheDocument();
  });
});
