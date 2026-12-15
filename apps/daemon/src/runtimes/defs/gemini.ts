import { DEFAULT_MODEL_OPTION } from './shared.js';
import type { RuntimeAgentDef } from '../types.js';

/**
 * Google's Gemini CLI.
 *
 * The NexTore edition runs it in the CLI's own "gateway" auth mode: the daemon
 * points `GOOGLE_GEMINI_BASE_URL` at the module's Gemini-compatible surface and
 * supplies the member's session token as `GEMINI_API_KEY`, so the run stays on
 * the platform catalog instead of a personal Google account. Upstream retired
 * this runtime in favour of Antigravity, which only authenticates through a
 * Google account and routes to a server-side model enum — neither is usable
 * here, so this edition keeps the CLI that can be pointed at a gateway.
 */
export const geminiAgentDef = {
  id: 'gemini',
  name: 'Gemini CLI',
  bin: 'gemini',
  versionArgs: ['--version'],
  fallbackModels: [
    DEFAULT_MODEL_OPTION,
    // Gemini 3.x. In gateway mode the model string only labels the request;
    // the module resolves the real platform model from the endpoint path.
    { id: 'gemini-3-pro-preview', label: 'gemini-3-pro-preview' },
    { id: 'gemini-3-flash-preview', label: 'gemini-3-flash-preview' },
    { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro' },
    { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash' },
    // Cheapest 2.5 multimodal variant; useful for high-volume / low-latency work.
    { id: 'gemini-2.5-flash-lite', label: 'gemini-2.5-flash-lite' },
  ],
  // Gemini reads from stdin when `-p` is omitted and stdin is a pipe.
  // Passing the full composed prompt as a CLI arg causes ENAMETOOLONG on
  // Windows (CreateProcess limit ~32 KB) for any non-trivial prompt.
  // `--yolo` skips interactive approval prompts in the no-TTY web UI.
  // Workspace trust is provided via `GEMINI_CLI_TRUST_WORKSPACE` below
  // instead of `--skip-trust`; several Gemini CLI builds hide or reject the
  // flag even though they accept the documented environment variable.
  env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' },
  buildArgs: (_prompt, _imagePaths, _extra, options = {}) => {
    const args = ['--output-format', 'stream-json', '--yolo'];
    if (options.model && options.model !== DEFAULT_MODEL_OPTION.id) {
      args.push('--model', options.model);
    }
    return args;
  },
  promptViaStdin: true,
  streamFormat: 'json-event-stream',
  eventParser: 'gemini',
} satisfies RuntimeAgentDef;
