/** @module nextore/agents/catalogue */
import type { NextoreModelSource } from '@open-design/contracts';

import type { RuntimeAgentDef } from '../../runtimes/types.js';
import type { DetectedAgent } from '../../runtimes/types.js';
import type { NextoreAgentPolicy, NextoreAgentProtocol } from './policy.js';
import {
  nextoreExternalSupport,
  nextorePlatformSupport,
  type NextoreRuntimeSourceSupport,
} from './capabilities.js';

/**
 * The whole upstream runtime list, judged rather than filtered.
 *
 * `/api/agents` answers "what may this member run", which is the right question
 * for a picker and the wrong one for an administrator: it hides exactly the
 * runtimes an admin needs to see in order to decide whether to expose them.
 * This view keeps every definition and states, per runtime, who has not
 * granted it, what the platform can broker, and what an external provider
 * would need.
 *
 * It deliberately does not probe binaries. Detection spawns each CLI, and an
 * inventory read must not become twenty-seven subprocesses; the page merges
 * installed state from the probe it already runs.
 */

export interface NextoreRuntimeRow {
  agentId: string;
  name: string;
  bin: string;
  docsUrl?: string;
  installUrl?: string;
  /** Whether the administrator's grant exposes this runtime to members at all. */
  exposed: boolean;
  /** Protocol from the grant, or the one the built-in runtime always has. */
  protocol: NextoreAgentProtocol | null;
  /** Sources the grant allows; empty means the grant allows nothing. */
  grantedSources: NextoreModelSource[];
  capability: Record<NextoreModelSource, NextoreRuntimeSourceSupport>;
  /** Why the runtime is not usable even where a source could be. */
  blockers: string[];
  /**
   * `null` until an explicit probe has run. Listing the inventory must not
   * spawn twenty-seven version checks, so the answer is honestly "unknown"
   * rather than a guessed "not installed".
   */
  installed: boolean | null;
  version: string | null;
  /** Pinned package the administrator allows installing, when there is one. */
  installable: { packageSpec: string } | null;
}

export interface NextoreRuntimeProbeResult {
  installed: boolean;
  version: string | null;
}

export function nextoreRuntimeRows(
  defs: readonly RuntimeAgentDef[],
  policy: NextoreAgentPolicy,
  envForAgent: (agentId: string) => Record<string, string>,
  probed?: ReadonlyMap<string, NextoreRuntimeProbeResult>,
): NextoreRuntimeRow[] {
  return defs.map((def) => {
    const probe = probed?.get(def.id);
    const packageSpec = policy.installables.get(def.id) ?? null;
    const protocol = policy.protocols.get(def.id) ?? null;
    const granted = policy.sources.get(def.id);
    const grantedSources: NextoreModelSource[] = granted ? [...granted] : [];
    const exposed = policy.enabled.has(def.id);
    const gate = (source: NextoreModelSource, support: NextoreRuntimeSourceSupport) => (
      // Two facts stay separate on purpose. `exposed` says whether the grant
      // lets members run it at all; `capability` says whether a source could
      // work. An ungranted runtime therefore still reports its real obstacle
      // (vendor login, missing gateway) so the administrator can judge whether
      // granting it would help, while a granted runtime reports only the
      // sources the grant actually allows.
      exposed && !grantedSources.includes(source)
        ? { available: false, reason: 'source_not_enabled' }
        : support
    );
    const capability = {
      platform: gate('platform', nextorePlatformSupport(protocol, policy.endpoints, def.id)),
      external: gate('external', nextoreExternalSupport(def.id, envForAgent(def.id))),
    };

    const blockers: string[] = [];
    if (!exposed) blockers.push('not_granted');
    if (exposed
      && !capability.platform.available
      && !capability.external.available) {
      blockers.push('no_usable_source');
    }

    return {
      agentId: def.id,
      name: def.name,
      bin: def.bin,
      ...(def.docsUrl ? { docsUrl: def.docsUrl } : {}),
      ...(def.installUrl ? { installUrl: def.installUrl } : {}),
      exposed,
      protocol,
      grantedSources,
      capability,
      blockers,
      installed: probe ? probe.installed : null,
      version: probe?.version ?? null,
      installable: packageSpec ? { packageSpec } : null,
    };
  });
}

/** Reduce a detection result to the two facts the inventory shows. */
export function nextoreRuntimeProbeFrom(agent: DetectedAgent): NextoreRuntimeProbeResult {
  return { installed: agent.available === true, version: agent.version ?? null };
}
