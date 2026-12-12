import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiConfig } from '@/api';

const mockGet = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return { ...actual, getAiConfig: mockGet, updateAiConfig: mockUpdate };
});

import AiPicker from '@/components/support/AiPicker';
import en from '@/locales/en/translation.json';

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    providers: [
      {
        id: 'bedrock',
        available: false,
        models: [],
        reason: 'no_credentials',
      },
      {
        id: 'ollama',
        available: true,
        models: ['llama3:8b', 'qwen3.5:9b'],
        reason: null,
      },
      { id: 'deepseek', available: false, models: [], reason: 'no_api_key' },
    ],
    current: {
      provider: 'ollama',
      model: 'qwen3.5:9b',
      saved: false,
      available: true,
    },
    default: { provider: 'ollama', model: 'qwen3.5:9b' },
    features: ['chat', 'plan_brief'],
    ...overrides,
  };
}

const select = () => screen.findByLabelText(en.support.ai.label);
const saveButton = () =>
  screen.getByRole('button', { name: en.support.ai.save });

beforeEach(() => {
  vi.clearAllMocks();
  mockGet.mockResolvedValue(aiConfig());
});

describe('AiPicker', () => {
  it('offers only configured AI and says why others are not', async () => {
    render(<AiPicker />);
    await select();

    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual([
      'Server default (Ollama · qwen3.5:9b)',
      'Ollama · llama3:8b',
      'Ollama · qwen3.5:9b',
    ]);
    expect(screen.getByText(/DeepSeek API key not set/)).toBeInTheDocument();
    expect(screen.getByText('Used by: chat, plan brief.')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('saves the chosen AI', async () => {
    mockUpdate.mockResolvedValue(
      aiConfig({
        current: {
          provider: 'ollama',
          model: 'llama3:8b',
          saved: true,
          available: true,
        },
      })
    );
    render(<AiPicker />);

    await userEvent.selectOptions(await select(), 'Ollama · llama3:8b');
    await userEvent.click(saveButton());

    expect(mockUpdate).toHaveBeenCalledWith('ollama', 'llama3:8b');
    expect(
      await screen.findByText('In use now: Ollama · llama3:8b')
    ).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('says when no AI is configured and shows no drop-down', async () => {
    mockGet.mockResolvedValue(
      aiConfig({
        providers: [
          {
            id: 'ollama',
            available: false,
            models: [],
            reason: 'unreachable',
          },
        ],
        current: {
          provider: 'ollama',
          model: 'qwen3.5:9b',
          saved: false,
          available: false,
        },
      })
    );
    render(<AiPicker />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      en.support.ai.noneConfigured
    );
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('reports a failed save', async () => {
    mockUpdate.mockRejectedValue(new Error('400'));
    render(<AiPicker />);

    await userEvent.selectOptions(await select(), 'Ollama · llama3:8b');
    await userEvent.click(saveButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      en.support.ai.errors.save
    );
  });
});
