import { Fragment, type ReactNode } from 'react';

/** `nodes` separated by `separator`, for a list of account names in a sentence. */
export function joinNodes(
  nodes: { key: string; node: ReactNode }[],
  separator = ', '
): ReactNode {
  return nodes.map(({ key, node }, index) => (
    <Fragment key={key}>
      {index > 0 && separator}
      {node}
    </Fragment>
  ));
}

// A private-use character: never part of a translation or an account name.
const SLOT = '\uE000';

/**
 * A translated sentence with an element (usually an account link) wherever one
 * of its placeholders goes: pass a function that translates with that
 * placeholder set to the value it is given.
 */
export function withNode(
  translate: (slot: string) => string,
  node: ReactNode
): ReactNode {
  const parts = translate(SLOT).split(SLOT);
  if (parts.length === 1) return parts[0];
  return parts.map((part, index) => (
    // The parts of one fixed sentence never reorder.
    <Fragment key={index}>
      {index > 0 && node}
      {part}
    </Fragment>
  ));
}
