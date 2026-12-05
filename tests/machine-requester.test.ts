import { describe, expect, it } from 'vitest';
import { describeChoice } from '../src/ui/machine-requester';

describe('describeChoice', () => {
  const options = { machine: 'default', running: new Set(['default', 'lab']), existing: new Set(['default', 'lab', 'old']) };

  it('offers a new machine or one that exists', () => {
    expect(describeChoice('default-2', options)).toEqual({ problem: null, note: 'Starts a new machine "default-2" with fresh disks.' });
    expect(describeChoice('old', options)).toEqual({ problem: null, note: 'Starts the machine "old" as it was left.' });
  });

  it('refuses a running machine and a bad name', () => {
    expect(describeChoice('default', options).problem).toBe('"default" is running in another tab too');
    expect(describeChoice('lab', options).problem).toBe('"lab" is running in another tab too');
    expect(describeChoice('', options).problem).toMatch(/needs a name/);
    expect(describeChoice('no spaces', options).problem).toMatch(/lower-case letters/);
  });
});
