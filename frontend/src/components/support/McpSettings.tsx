import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import McpToolSwitches from '../McpToolSwitches';
import type { SettingsForm } from './useSettingsForm';

/** MCP tool switches; the list is requested when this is first shown. */
export default function McpSettings({ form }: { form: SettingsForm }) {
  const { t } = useTranslation();
  const { tools, toolsets, error, ensureLoaded } = form.mcp;
  useEffect(() => {
    ensureLoaded();
  }, [ensureLoaded]);
  const edited = <T extends { name: string; enabled: boolean }>(
    list: T[],
    prefix: string
  ): T[] =>
    list.map((item) => ({
      ...item,
      enabled: Boolean(form.value(`${prefix}.${item.name}`)),
    }));
  return (
    <div>
      <h4 className="mb-1 font-semibold">{t('support.config.mcpTools')}</h4>
      <p className="mb-1 text-sm opacity-80">
        {t('support.config.mcpToolsHint')}
      </p>
      {error && <p className="mb-1 text-sm text-amber-600">{error}</p>}
      <McpToolSwitches
        tools={edited(tools, 'mcp_tools')}
        toolsets={edited(toolsets, 'mcp_toolsets')}
        onToolsetChange={(name, on) => form.change(`mcp_toolsets.${name}`, on)}
        onToolChange={(name, on) => form.change(`mcp_tools.${name}`, on)}
      />
    </div>
  );
}
