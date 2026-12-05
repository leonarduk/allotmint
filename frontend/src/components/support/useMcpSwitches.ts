import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getMcpTools, type McpToolsResponse } from '../../api';
import { splitId } from './settingsMeta';

/**
 * The MCP tool switches. Listing them connects to the MCP server, so nothing
 * is requested until `ensureLoaded` is called by the view that shows them.
 */
export function useMcpSwitches() {
  const { t } = useTranslation();
  const [response, setResponse] = useState<McpToolsResponse | null>(null);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    setRequested(true);
    getMcpTools()
      .then((res) => {
        setResponse(res);
        setError(res.mcp_error);
      })
      .catch((err: unknown) => {
        console.error('Failed to load MCP tools', err);
        setError(t('support.config.mcpToolsUnavailable'));
      });
  }, [t]);

  const ensureLoaded = useCallback(() => {
    if (!requested) reload();
  }, [requested, reload]);

  /** Re-list after a server restart, if a list was ever asked for. */
  const refresh = useCallback(() => {
    if (requested) reload();
  }, [requested, reload]);

  const tools = response?.tools ?? [];
  const toolsets = response?.toolsets ?? [];
  const savedValue = (id: string): boolean | undefined => {
    const { head, name } = splitId(id);
    const list =
      head === 'mcp_tools' ? tools : head === 'mcp_toolsets' ? toolsets : [];
    return list.find((item) => item.name === name)?.enabled;
  };

  return { tools, toolsets, error, reload, refresh, ensureLoaded, savedValue };
}
