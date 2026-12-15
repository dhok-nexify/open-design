import { describe, expect, it } from 'vitest';

import { stampNextoreAssistantAgent } from '../src/routes/project/conversations.js';

const STORED = { role: 'assistant', runId: 'run-1' };

describe('stampNextoreAssistantAgent', () => {
  it('replaces a stale client label with the runtime that ran', () => {
    const stamped = stampNextoreAssistantAgent('nextore', STORED, 'gemini', {
      role: 'assistant',
      agentId: 'pi',
      agentName: 'pi · fast',
      content: 'done',
    });

    expect(stamped.agentId).toBe('gemini');
    // The client label is dropped so readers resolve the canonical name.
    expect(stamped.agentName).toBeNull();
    // Everything else the client wrote still lands.
    expect(stamped.content).toBe('done');
  });

  it('keeps an already correct row untouched', () => {
    const write = { agentId: 'gemini', agentName: null };
    expect(stampNextoreAssistantAgent('nextore', STORED, 'gemini', write)).toBe(write);
  });

  it('leaves rows that no run owns alone', () => {
    const write = { agentId: 'pi', agentName: 'pi' };
    for (const stored of [null, undefined, { role: 'assistant' }, { role: 'user', runId: 'run-1' }]) {
      expect(stampNextoreAssistantAgent('nextore', stored, 'gemini', write)).toBe(write);
    }
  });

  it('keeps the upstream behaviour', () => {
    const write = { agentId: 'pi', agentName: 'pi · fast' };
    expect(stampNextoreAssistantAgent('upstream', STORED, 'gemini', write)).toBe(write);
  });

  it('does nothing when the run cannot name a runtime', () => {
    const write = { agentId: 'pi', agentName: 'pi' };
    for (const agentId of [null, undefined, '', '   ']) {
      expect(stampNextoreAssistantAgent('nextore', STORED, agentId, write)).toBe(write);
    }
  });
});
