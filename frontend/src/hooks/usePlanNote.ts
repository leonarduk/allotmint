import { useEffect, useState } from 'react';
import { getPensionPlanNote, type PensionPlanNote } from '../api';

export type PlanNoteState = {
  owner: string;
  /** Null when the owner has saved none. */
  note: PensionPlanNote | null;
  failed: boolean;
};

/**
 * `owner`'s note on their saved plan (#12191). `loaded` is null until this
 * owner's answer arrives, so one owner's note is never shown as another's.
 */
export function usePlanNote(owner: string) {
  const [state, setState] = useState<PlanNoteState | null>(null);
  useEffect(() => {
    if (!owner) return;
    let current = true;
    Promise.resolve()
      .then(() => getPensionPlanNote(owner))
      .then(({ note }) => {
        if (current) setState({ owner, note, failed: false });
      })
      .catch((ex: unknown) => {
        console.warn('The plan note could not load', ex);
        if (current) setState({ owner, note: null, failed: true });
      });
    return () => {
      current = false;
    };
  }, [owner]);
  const setNote = (note: PensionPlanNote | null) =>
    setState({ owner, note, failed: false });
  return { loaded: state?.owner === owner ? state : null, setNote };
}
