import { useEffect, useState } from 'react';
import { getOwners } from '../../api';
import type { OwnerSummary } from '../../types';
import { sanitizeOwners } from '../../utils/owners';

export function useOwners(): OwnerSummary[] {
  const [owners, setOwners] = useState<OwnerSummary[]>([]);
  useEffect(() => {
    getOwners()
      .then((list) => setOwners(sanitizeOwners(list)))
      .catch((err: unknown) => {
        console.error('Failed to load owners', err);
        setOwners([]);
      });
  }, []);
  return owners;
}
