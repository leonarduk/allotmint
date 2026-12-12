import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useFormSections } from '@/hooks/useFormSections';

describe('useFormSections', () => {
  it('keeps the section last typed in open when the form folds mid-visit', () => {
    const { result, rerender } = renderHook(
      ({ folded }) => useFormSections(null, folded),
      { initialProps: { folded: false } }
    );
    act(() => result.current.section('pensions').onFocus?.());
    expect(result.current.section('pensions').collapsible).toBe(false);

    rerender({ folded: true });

    expect(result.current.section('pensions')).toMatchObject({
      collapsible: true,
      open: true,
    });
    expect(result.current.section('you').open).toBe(false);
  });

  it('folds everything when nothing was typed in', () => {
    const { result, rerender } = renderHook(
      ({ folded }) => useFormSections(null, folded),
      { initialProps: { folded: false } }
    );
    rerender({ folded: true });
    expect(result.current.section('you')).toMatchObject({
      collapsible: true,
      open: false,
    });
  });

  it('does not reopen a section for a form that arrived folded', () => {
    const { result } = renderHook(() => useFormSections(null, true));
    act(() => result.current.section('you').onFocus?.());
    expect(result.current.section('you').open).toBe(false);
  });
});
