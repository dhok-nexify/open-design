// Short taglines shown beside an agent's name on its settings card.
//
// One map, shared by the upstream settings dialog and the NexTore execution
// page, so the same CLI is never described two ways depending on where a
// member happens to be looking.

export const AGENT_SHORT_DESCRIPTIONS: Record<string, string> = {
  claude: 'Anthropic official CLI',
  codex: 'OpenAI official CLI',
  'cursor-agent': 'Cursor command line',
  opencode: 'Open-source agent CLI',
  qwen: 'Qwen coding CLI',
  copilot: 'GitHub coding CLI',
  devin: 'Cognition terminal CLI',
  kimi: 'Moonshot Kimi CLI',
  qoder: 'Alibaba coding CLI',
  pi: 'Inflection chat CLI',
  kiro: 'Kiro agent CLI',
  kilo: 'Kilo Code CLI',
  vibe: 'Mistral open-source CLI',
  deepseek: 'DeepSeek terminal UI',
  hermes: 'ACP agent CLI',
  'grok-build': 'xAI coding CLI',
  reasonix: 'DeepSeek native coding CLI',
};

/**
 * Names the NexTore edition shows for a runtime.
 *
 * `byok-opencode` is OpenCode driven through the platform's model gateway, so
 * "BYOK" is implementation detail a member should never have to decode; the
 * native-provider twin stays distinguishable for the administrator who has to
 * know it cannot be brokered yet.
 */
const NEXTORE_AGENT_DISPLAY_NAMES: Record<string, string> = {
  'byok-opencode': 'OpenCode',
  opencode: 'OpenCode (native)',
};

export function nextoreAgentDisplayName(agent: {
  id: string;
  name?: string | null;
}): string {
  return NEXTORE_AGENT_DISPLAY_NAMES[agent.id] ?? agent.name ?? agent.id;
}

/**
 * Version strings from a CLI often repeat the product name
 * ("2.1.332 (Claude Code)"). The card already prints the name, so the
 * parenthetical only adds noise.
 */
export function cleanAgentVersionLabel(
  name: string,
  version: string | null | undefined,
): string {
  if (!version) return '';
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return version
    .replace(new RegExp(`\\s*\\(${escapedName}\\)\\s*$`, 'i'), '')
    .replace(new RegExp(`\\s+${escapedName}\\s*$`, 'i'), '')
    .trim();
}
