// @vitest-environment jsdom

import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { TierToggle } from '../src/nextore/TierToggle';
import type { NextoreTier } from '@open-design/contracts';

afterEach(cleanup);

function Harness({ initial = 'expert' as NextoreTier, disabled = false }) {
  const [tier, setTier] = useState<NextoreTier>(initial);
  return <TierToggle value={tier} onChange={setTier} disabled={disabled} />;
}

describe('TierToggle', () => {
  it('renders a native radio group with the active option checked', () => {
    render(<Harness />);
    expect(screen.getByRole('radio', { name: 'Fast' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Expert' })).toBeChecked();
    expect(screen.getByRole('radiogroup', { name: 'Response tier' })).toBeTruthy();
  });

  it('switches the selection on click', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('radio', { name: 'Fast' }));
    expect(screen.getByRole('radio', { name: 'Fast' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Expert' })).not.toBeChecked();
  });

  it('does not change while disabled', () => {
    render(<Harness disabled />);
    expect(screen.getByRole('radio', { name: 'Fast' })).toBeDisabled();
  });
});
