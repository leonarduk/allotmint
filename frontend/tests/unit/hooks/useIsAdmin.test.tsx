import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useIsAdmin } from '@/hooks/useIsAdmin';

const api = vi.hoisted(() => ({ getAccess: vi.fn() }));
vi.mock('@/api', () => api);
const auth = vi.hoisted(() => ({ user: { email: '' } }));
vi.mock('@/AuthContext', () => ({ useAuth: () => auth }));

describe('useIsAdmin', () => {
  let signIn = 0;
  beforeEach(() => {
    api.getAccess.mockReset();
    // A new sign-in per test, so no answer carries over.
    auth.user = { email: `user-${(signIn += 1)}@example.com` };
  });

  it('is true once the server says the caller is an admin', async () => {
    api.getAccess.mockResolvedValue({ is_admin: true });

    const { result } = renderHook(() => useIsAdmin());

    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('stays false for a non-admin', async () => {
    api.getAccess.mockResolvedValue({ is_admin: false });

    const { result } = renderHook(() => useIsAdmin());

    await waitFor(() => expect(api.getAccess).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it('is false when the server cannot be asked', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.getAccess.mockRejectedValue(new Error('offline'));

    const { result } = renderHook(() => useIsAdmin());

    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(result.current).toBe(false);
    warn.mockRestore();
  });

  it("does not hand one sign-in's answer to the next", async () => {
    api.getAccess.mockResolvedValue({ is_admin: true });
    const { result, rerender } = renderHook(() => useIsAdmin());
    await waitFor(() => expect(result.current).toBe(true));

    api.getAccess.mockResolvedValue({ is_admin: false });
    auth.user = { email: 'someone-else@example.com' };
    rerender();

    expect(result.current).toBe(false);
  });
});
