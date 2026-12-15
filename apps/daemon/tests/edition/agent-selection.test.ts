import { describe, expect, it } from 'vitest';

import { editionAgentGate } from '../../src/edition/agent-selection.js';
import { BYOK_OPENCODE_AGENT_ID } from '../../src/runtimes/byok-opencode.js';

describe('editionAgentGate', () => {
  it('leaves upstream selection untouched', () => {
    expect(editionAgentGate('upstream', 'claude')).toBeNull();
    expect(editionAgentGate('upstream', null)).toBeNull();
  });

  it('forces the single edition runtime', () => {
    expect(editionAgentGate('nextore', null)).toEqual({ agentId: BYOK_OPENCODE_AGENT_ID });
    expect(editionAgentGate('nextore', '')).toEqual({ agentId: BYOK_OPENCODE_AGENT_ID });
    expect(editionAgentGate('nextore', '  ')).toEqual({ agentId: BYOK_OPENCODE_AGENT_ID });
    expect(editionAgentGate('nextore', BYOK_OPENCODE_AGENT_ID)).toEqual({
      agentId: BYOK_OPENCODE_AGENT_ID,
    });
  });

  it('ignores a stale member choice instead of stranding the member', () => {
    // The member picker was removed, so an id in the request is leftover client
    // state. The run must still use the administrator's runtime; refusing would
    // leave a member with no UI to clear the value.
    expect(editionAgentGate('nextore', 'claude')).toEqual({ agentId: BYOK_OPENCODE_AGENT_ID });
    expect(editionAgentGate('nextore', 'codex')).toEqual({ agentId: BYOK_OPENCODE_AGENT_ID });
    expect(editionAgentGate('nextore', ' claude ')).toEqual({ agentId: BYOK_OPENCODE_AGENT_ID });
  });
});
