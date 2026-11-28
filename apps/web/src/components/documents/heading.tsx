'use client';
import { createContext, useContext, type HTMLAttributes } from 'react';

export type DocHeadingBase = 2 | 3 | 4;
const Base = createContext<DocHeadingBase>(2);

/**
 * The documents tab is mounted on its own page (top sections h2), on the Customer 360 page (h3, under the tab's h2)
 * and in the customers side panel (h4, under the tab's h3). Sections use DocHeading with an offset from that base.
 */
export function DocHeadingLevel({ base, children }: { base: DocHeadingBase; children: React.ReactNode }) {
  return <Base.Provider value={base}>{children}</Base.Provider>;
}

export function DocHeading({ offset = 0, ...props }: { offset?: 0 | 1 | 2 } & HTMLAttributes<HTMLHeadingElement>) {
  const level = Math.min(6, useContext(Base) + offset) as 2 | 3 | 4 | 5 | 6;
  const Tag = `h${level}` as const;
  return <Tag {...props} />;
}
