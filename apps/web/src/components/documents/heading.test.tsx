// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { DocHeading, DocHeadingLevel } from './heading';

afterEach(cleanup);

describe('DocHeading (documents tab inside the Customer 360 page or side panel)', () => {
  it('defaults to h2 for the standalone documents page, and follows the base level it is mounted at', () => {
    render(<><DocHeading>A</DocHeading><DocHeading offset={1}>B</DocHeading></>);
    expect(screen.getByRole('heading', { name: 'A', level: 2 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'B', level: 3 })).toBeTruthy();
    cleanup();
    render(<DocHeadingLevel base={4}><DocHeading>C</DocHeading><DocHeading offset={2}>D</DocHeading></DocHeadingLevel>);
    expect(screen.getByRole('heading', { name: 'C', level: 4 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'D', level: 6 })).toBeTruthy();
  });
});
