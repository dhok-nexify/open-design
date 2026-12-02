import type {
  CreateNextoreTeamWorkspaceRequest,
  NextoreArtifactPublishRequest,
  NextoreArtifactRepresentation,
  NextoreArtifactShareRequest,
  NextoreBrandingResponse,
  NextoreModuleHealthResponse,
  NextoreTier,
  SaveNextoreProjectPermissionsRequest,
} from '@open-design/contracts';
import { openAsBlob } from 'node:fs';
import type { NextoreConfig } from './config.js';

const DEFAULT_TIMEOUT_MS = 8_000;
type FetchLike = typeof fetch;

export class NextoreClientError extends Error {
  constructor(
    readonly code: 'nextore_timeout' | 'nextore_unreachable' | 'nextore_response_invalid' | 'nextore_http_error',
    message: string,
    readonly statusCode?: number,
    readonly upstreamCode?: string,
  ) {
    super(message);
    this.name = 'NextoreClientError';
  }
}

export interface NextoreProjectCreateInput {
  workspaceId: number;
  name: string;
  /** The daemon's project id; the module stores it for the reverse mapping. */
  designerProjectId: string;
  designSystemId?: string | null;
  skillId?: string | null;
  designerUrl?: string | null;
}

export interface NextoreClientOptions {
  config: NextoreConfig;
  fetch?: FetchLike;
  timeoutMs?: number;
}

interface RequestOptions {
  accessToken?: string;
  signal?: AbortSignal;
  method?: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
  /** Share password, forwarded as a header so it never reaches a URL or a log. */
  sharePassword?: string;
}

/**
 * Version of the daemon→module wire contract. Bump this whenever a request or
 * response shape that both sides depend on changes, then update the module's
 * `GET /api/designer/contract` manifest in the same release. The daemon
 * self-test compares the two values so a half-deployed pair fails loudly
 * instead of failing later inside a feature.
 */
export const NEXTORE_MODULE_CONTRACT_VERSION = 2;

/** Static capability manifest returned by `GET /api/designer/contract`. */
export interface NextoreModuleContract {
  contractVersion?: number;
  features?: string[];
}

export interface NextoreClient {
  health(signal?: AbortSignal): Promise<NextoreModuleHealthResponse>;
  /** Static manifest used by the self-test to detect a half-deployed pair. */
  contract(signal?: AbortSignal): Promise<NextoreModuleContract>;
  branding(signal?: AbortSignal): Promise<NextoreBrandingResponse>;
  bootstrap<T>(accessToken: string, signal?: AbortSignal): Promise<T>;
  /**
   * OpenAI-shaped model list for one tier. The module answers 200 with an
   * empty `data` array when the tier has no model configured, 403 when the
   * caller may not use Designer, and 401 when the credential is rejected.
   * Only the self-test diagnostics call this; runs go through the provider
   * base URL instead.
   */
  tierModels<T>(accessToken: string, tier: NextoreTier, signal?: AbortSignal): Promise<T>;
  /** Readable platform model catalog, without endpoint or credential fields. */
  readableModels?<T>(accessToken: string, signal?: AbortSignal): Promise<T>;
  /** Agent runtimes the administrator declared, with the protocol each one speaks. */
  agentAllowlist?<T>(accessToken: string, signal?: AbortSignal): Promise<T>;
  /** Effective rights for one DesignProject, as the module computes them. */
  projectAccess<T>(accessToken: string, projectId: string, signal?: AbortSignal): Promise<T>;
  /** Deep link into the site's permission editor for one DesignProject. */
  projectPermissionUrl<T>(
    accessToken: string,
    projectId: string,
    returnUrl?: string | null,
    signal?: AbortSignal,
  ): Promise<T>;
  /** The caller's workspaces, with the personal one created on first use (N06). */
  workspaces<T>(accessToken: string, signal?: AbortSignal): Promise<T>;
  /** Projects the caller can read in one workspace (D08 listing). */
  workspaceProjects<T>(accessToken: string, workspaceId: number, signal?: AbortSignal): Promise<T>;
  /** Platform groups for the team-workspace dialog (DesignerAdmin, NXD-D40). */
  groups<T>(accessToken: string, query?: string, signal?: AbortSignal): Promise<T>;
  /** Creates a team workspace with per-group role grants (NXD-D40). */
  createWorkspace<T>(
    accessToken: string,
    body: CreateNextoreTeamWorkspaceRequest,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Creates the DesignProject record for a local project (D08). */
  createProject<T>(accessToken: string, body: NextoreProjectCreateInput, signal?: AbortSignal): Promise<T>;
  /** Deletes the DesignProject record; 404 is a no-op for the caller. */
  deleteProject<T>(accessToken: string, projectId: string, signal?: AbortSignal): Promise<T>;
}

/**
 * Permission methods implemented by the production client. Kept as an extension
 * interface so route tests and older mocks can still implement the base
 * NextoreClient surface without every new endpoint forcing a mock rewrite.
 */
export interface NextorePermissionClient {
  projectPermissions<T>(accessToken: string, projectId: string, signal?: AbortSignal): Promise<T>;
  saveProjectPermissions<T>(
    accessToken: string,
    projectId: string,
    body: SaveNextoreProjectPermissionsRequest,
    signal?: AbortSignal,
  ): Promise<T>;
  permissionGroups<T>(
    accessToken: string,
    projectId: string,
    query?: string,
    signal?: AbortSignal,
  ): Promise<T>;
  permissionMembers<T>(
    accessToken: string,
    projectId: string,
    query?: string,
    signal?: AbortSignal,
  ): Promise<T>;
}

/**
 * Artifact publication added in P04a. Kept as an extension interface for the
 * same reason as NextorePermissionClient: existing route mocks that only need
 * the base client must not be rewritten just because a new endpoint landed.
 */
export interface NextoreArtifactDownloadOptions {
  representation?: NextoreArtifactRepresentation;
  version?: number;
  /** Raw Range header forwarded to the module; the module decides support. */
  range?: string;
}

export interface NextoreArtifactClient {
  publishArtifact<T>(
    accessToken: string,
    projectId: string,
    artifactId: string,
    metadata: NextoreArtifactPublishRequest,
    file: { path: string; name: string; mimeType: string },
    signal?: AbortSignal,
  ): Promise<T>;
  /**
   * Open one published representation for streaming. The caller owns the body
   * and must consume or cancel it; no timeout is applied to the transfer.
   */
  downloadArtifact(
    accessToken: string,
    projectId: string,
    artifactId: string,
    options: NextoreArtifactDownloadOptions,
    signal?: AbortSignal,
  ): Promise<Response>;
  /** Open the project ZIP for streaming. The caller owns the body. */
  downloadProject(
    accessToken: string,
    projectId: string,
    options: { range?: string },
    signal?: AbortSignal,
  ): Promise<Response>;
  /** ACL-filtered list of the representations the module currently holds. */
  listArtifacts<T>(
    accessToken: string,
    projectId: string,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Create or replace a NexTore ShareObject for one representation. */
  shareArtifact<T>(
    accessToken: string,
    projectId: string,
    artifactId: string,
    body: NextoreArtifactShareRequest,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Anonymous share descriptor for the branded page (no NexTore session). */
  describePublicShare<T>(key: string, sharePassword?: string, signal?: AbortSignal): Promise<T>;
  /** Raw content response for the branded page. */
  fetchPublicShareContent(key: string, sharePassword?: string, signal?: AbortSignal): Promise<Response>;
  /** Descriptor for one node inside a shared folder. */
  describePublicShareItem<T>(
    key: string,
    itemId: number,
    sharePassword?: string,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Raw content response for one entry of a shared folder. */
  fetchPublicShareItemContent(
    key: string,
    itemId: number,
    sharePassword?: string,
    signal?: AbortSignal,
  ): Promise<Response>;
  /** NexTore PublicShare URL for a key, used as the fallback target. */
  publicShareFallbackUrl(key: string): string;
  /** Current file share link, without creating one. */
  describeArtifactShare<T>(
    accessToken: string,
    projectId: string,
    artifactId: string,
    representation: string | undefined,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Revoke the caller share link for one representation. */
  revokeArtifactShare<T>(
    accessToken: string,
    projectId: string,
    artifactId: string,
    representation: string | undefined,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Create or replace a NexTore ShareObject for the whole project folder. */
  shareProject<T>(
    accessToken: string,
    projectId: string,
    body: NextoreArtifactShareRequest,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Current folder share link, without creating one. */
  projectShare<T>(accessToken: string, projectId: string, signal?: AbortSignal): Promise<T>;
  /** Revoke the folder ShareObject; answers { revoked } so a repeat delete is harmless. */
  unshareProject<T>(
    accessToken: string,
    projectId: string,
    signal?: AbortSignal,
  ): Promise<T>;
}

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new NextoreClientError('nextore_response_invalid', 'NexTore returned malformed JSON.');
  }
}

function upstreamErrorCode(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const error = (payload as { error?: unknown }).error;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  const code = (payload as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * The human sentence the module attached to a rejected call. The Designer client
 * shows this verbatim for a rejected create, so dropping it reduces every failure
 * to the transport-shaped fallback below.
 */
function upstreamErrorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const message = (payload as { message?: unknown }).message;
  if (typeof message === 'string' && message.trim()) return message.trim();
  const error = (payload as { error?: unknown }).error;
  if (error && typeof error === 'object') {
    const nested = (error as { message?: unknown }).message;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  return undefined;
}

export function createNextoreClient(
  options: NextoreClientOptions,
): NextoreClient & NextorePermissionClient & NextoreArtifactClient {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const configuredBase = new URL(options.config.baseUrl);

  async function request<T>(path: string, requestOptions: RequestOptions = {}): Promise<T> {
    const url = new URL(path, configuredBase);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    requestOptions.signal?.addEventListener('abort', onAbort, { once: true });

    const headers: Record<string, string> = { accept: 'application/json' };
    if (requestOptions.accessToken) headers.APIkey = requestOptions.accessToken;
    if (requestOptions.sharePassword) headers['X-Share-Password'] = requestOptions.sharePassword;
    if (requestOptions.body !== undefined) headers['content-type'] = 'application/json';

    try {
      const response = await fetchImpl(url, {
        method: requestOptions.method ?? 'GET',
        headers,
        signal: controller.signal,
        ...(requestOptions.body !== undefined
          ? { body: JSON.stringify(requestOptions.body) }
          : {}),
      });
      const text = await response.text();
      const payload = parseJson(text);

      if (!response.ok) {
        const code = upstreamErrorCode(payload);
        throw new NextoreClientError(
          'nextore_http_error',
          upstreamErrorMessage(payload)
            ?? `NexTore rejected ${path} with HTTP ${response.status}.`,
          response.status,
          code,
        );
      }

      return payload as T;
    } catch (error) {
      if (error instanceof NextoreClientError) throw error;
      if (controller.signal.aborted) {
        throw new NextoreClientError('nextore_timeout', `NexTore request timed out after ${timeoutMs}ms.`);
      }
      throw new NextoreClientError(
        'nextore_unreachable',
        error instanceof Error ? `NexTore is unreachable: ${error.message}` : 'NexTore is unreachable.',
      );
    } finally {
      clearTimeout(timeout);
      requestOptions.signal?.removeEventListener('abort', onAbort);
    }
  }

  const uploadTimeoutMs = 600_000;

  async function requestMultipart<T>(
    path: string,
    form: FormData,
    accessToken: string,
    signal?: AbortSignal,
  ): Promise<T> {
    const url = new URL(path, configuredBase);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), uploadTimeoutMs);
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { accept: 'application/json', APIkey: accessToken },
        body: form,
        signal: controller.signal,
      });
      const text = await response.text();
      const payload = parseJson(text);

      if (!response.ok) {
        const code = upstreamErrorCode(payload);
        throw new NextoreClientError(
          'nextore_http_error',
          upstreamErrorMessage(payload)
            ?? `NexTore rejected ${path} with HTTP ${response.status}.`,
          response.status,
          code,
        );
      }

      return payload as T;
    } catch (error) {
      if (error instanceof NextoreClientError) throw error;
      if (controller.signal.aborted) {
        throw new NextoreClientError(
          'nextore_timeout',
          `NexTore upload timed out after ${uploadTimeoutMs}ms.`,
        );
      }
      throw new NextoreClientError(
        'nextore_unreachable',
        error instanceof Error ? `NexTore is unreachable: ${error.message}` : 'NexTore is unreachable.',
      );
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Streaming read used by the download proxy. Only the response head is bounded
   * by the request signal; the body stays open until the caller finishes it.
   */
  async function requestDownload(
    path: string,
    accessToken: string,
    range: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    const url = new URL(path, configuredBase);
    const headers: Record<string, string> = {
      accept: 'application/octet-stream',
      APIkey: accessToken,
    };
    if (range) headers.range = range;
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers,
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) {
        const text = await response.text();
        const payload = parseJson(text);
        throw new NextoreClientError(
          'nextore_http_error',
          upstreamErrorMessage(payload)
            ?? `NexTore rejected ${path} with HTTP ${response.status}.`,
          response.status,
          upstreamErrorCode(payload),
        );
      }
      return response;
    } catch (error) {
      if (error instanceof NextoreClientError) throw error;
      if (signal?.aborted) {
        throw new NextoreClientError('nextore_timeout', 'NexTore download was cancelled.');
      }
      throw new NextoreClientError(
        'nextore_unreachable',
        error instanceof Error ? `NexTore is unreachable: ${error.message}` : 'NexTore is unreachable.',
      );
    }
  }

  return {
    health(signal?: AbortSignal) {
      return request<NextoreModuleHealthResponse>(
        '/api/designer/health',
        signal ? { signal } : {},
      );
    },

    contract(signal?: AbortSignal) {
      return request<NextoreModuleContract>(
        '/api/designer/contract',
        signal ? { signal } : {},
      );
    },

    branding(signal?: AbortSignal) {
      return request<NextoreBrandingResponse>(
        '/api/designer/branding',
        signal ? { signal } : {},
      );
    },

    projectAccess<T>(accessToken: string, projectId: string, signal?: AbortSignal) {
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/access',
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    projectPermissions<T>(accessToken: string, projectId: string, signal?: AbortSignal) {
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/permissions',
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    saveProjectPermissions<T>(
      accessToken: string,
      projectId: string,
      body: SaveNextoreProjectPermissionsRequest,
      signal?: AbortSignal,
    ) {
      return request<T>('api/designer/projects/' + encodeURIComponent(projectId) + '/permissions', {
        accessToken,
        method: 'POST',
        body,
        ...(signal ? { signal } : {}),
      });
    },

    permissionGroups<T>(
      accessToken: string,
      projectId: string,
      query?: string,
      signal?: AbortSignal,
    ) {
      const suffix = query ? '?query=' + encodeURIComponent(query) : '';
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/permission-groups' + suffix,
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    permissionMembers<T>(
      accessToken: string,
      projectId: string,
      query?: string,
      signal?: AbortSignal,
    ) {
      const suffix = query ? '?query=' + encodeURIComponent(query) : '';
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/permission-members' + suffix,
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    projectPermissionUrl<T>(
      accessToken: string,
      projectId: string,
      returnUrl?: string | null,
      signal?: AbortSignal,
    ) {
      const query = returnUrl ? '?returnUrl=' + encodeURIComponent(returnUrl) : '';
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/permission-url' + query,
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    workspaces<T>(accessToken: string, signal?: AbortSignal) {
      return request<T>(
        'api/designer/workspaces',
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    workspaceProjects<T>(accessToken: string, workspaceId: number, signal?: AbortSignal) {
      return request<T>(
        'api/designer/workspaces/' + encodeURIComponent(String(workspaceId)) + '/projects',
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    groups<T>(accessToken: string, query?: string, signal?: AbortSignal) {
      const suffix = query ? '?query=' + encodeURIComponent(query) : '';
      return request<T>(
        'api/designer/groups' + suffix,
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    createWorkspace<T>(
      accessToken: string,
      body: CreateNextoreTeamWorkspaceRequest,
      signal?: AbortSignal,
    ) {
      return request<T>('api/designer/workspaces', {
        accessToken,
        method: 'POST',
        body,
        ...(signal ? { signal } : {}),
      });
    },

    createProject<T>(accessToken: string, body: NextoreProjectCreateInput, signal?: AbortSignal) {
      return request<T>('api/designer/projects', {
        accessToken,
        method: 'POST',
        body,
        ...(signal ? { signal } : {}),
      });
    },

    deleteProject<T>(accessToken: string, projectId: string, signal?: AbortSignal) {
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId),
        { accessToken, method: 'DELETE', ...(signal ? { signal } : {}) },
      );
    },

    async publishArtifact<T>(
      accessToken: string,
      projectId: string,
      artifactId: string,
      metadata: NextoreArtifactPublishRequest,
      file: { path: string; name: string; mimeType: string },
      signal?: AbortSignal,
    ) {
      const form = new FormData();
      // The collection route takes the artifact id from the metadata body.
      form.append('metadata', JSON.stringify({ artifactId, ...metadata }));
      const blob = await openAsBlob(file.path, { type: file.mimeType });
      form.append('file', blob, file.name);
      // The module publishes to the artifacts collection; the artifact id travels
      // inside the metadata body, not in the path.
      return requestMultipart<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/artifacts',
        form,
        accessToken,
        signal,
      );
    },

    downloadArtifact(
      accessToken: string,
      projectId: string,
      artifactId: string,
      options: NextoreArtifactDownloadOptions,
      signal?: AbortSignal,
    ) {
      const query = new URLSearchParams();
      if (options.representation) query.set('representation', options.representation);
      if (typeof options.version === 'number') query.set('version', String(options.version));
      const suffix = query.size > 0 ? '?' + query.toString() : '';
      return requestDownload(
        'api/designer/projects/' + encodeURIComponent(projectId)
          + '/artifacts/' + encodeURIComponent(artifactId) + '/download' + suffix,
        accessToken,
        options.range,
        signal,
      );
    },

    downloadProject(
      accessToken: string,
      projectId: string,
      options: { range?: string },
      signal?: AbortSignal,
    ) {
      return requestDownload(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/download',
        accessToken,
        options.range,
        signal,
      );
    },

    listArtifacts<T>(accessToken: string, projectId: string, signal?: AbortSignal) {
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/artifacts',
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    shareArtifact<T>(
      accessToken: string,
      projectId: string,
      artifactId: string,
      body: NextoreArtifactShareRequest,
      signal?: AbortSignal,
    ) {
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId)
          + '/artifacts/' + encodeURIComponent(artifactId) + '/share',
        { accessToken, method: 'POST', body, ...(signal ? { signal } : {}) },
      );
    },

    describePublicShare<T>(key: string, sharePassword?: string, signal?: AbortSignal) {
      return request<T>('api/designer/public-share/' + encodeURIComponent(key), {
        ...(sharePassword ? { sharePassword } : {}),
        ...(signal ? { signal } : {}),
      });
    },

    fetchPublicShareContent(key: string, sharePassword?: string, signal?: AbortSignal) {
      return fetchImpl(
        new URL('api/designer/public-share/' + encodeURIComponent(key) + '/content', configuredBase),
        {
          ...(sharePassword ? { headers: { 'X-Share-Password': sharePassword } } : {}),
          ...(signal ? { signal } : {}),
        },
      );
    },

    describePublicShareItem<T>(
      key: string,
      itemId: number,
      sharePassword?: string,
      signal?: AbortSignal,
    ) {
      return request<T>(
        'api/designer/public-share/' + encodeURIComponent(key) + '/item/' + itemId,
        {
          ...(sharePassword ? { sharePassword } : {}),
          ...(signal ? { signal } : {}),
        },
      );
    },

    fetchPublicShareItemContent(
      key: string,
      itemId: number,
      sharePassword?: string,
      signal?: AbortSignal,
    ) {
      return fetchImpl(
        new URL(
          'api/designer/public-share/' + encodeURIComponent(key) + '/item/' + itemId + '/content',
          configuredBase,
        ),
        {
          ...(sharePassword ? { headers: { 'X-Share-Password': sharePassword } } : {}),
          ...(signal ? { signal } : {}),
        },
      );
    },

    publicShareFallbackUrl(key: string) {
      return new URL('PublicShare?key=' + encodeURIComponent(key), configuredBase).toString();
    },

    describeArtifactShare<T>(
      accessToken: string,
      projectId: string,
      artifactId: string,
      representation: string | undefined,
      signal?: AbortSignal,
    ) {
      const query = representation ? '?representation=' + encodeURIComponent(representation) : '';
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId)
          + '/artifacts/' + encodeURIComponent(artifactId) + '/share' + query,
        { accessToken, method: 'GET', ...(signal ? { signal } : {}) },
      );
    },

    revokeArtifactShare<T>(
      accessToken: string,
      projectId: string,
      artifactId: string,
      representation: string | undefined,
      signal?: AbortSignal,
    ) {
      const query = representation ? '?representation=' + encodeURIComponent(representation) : '';
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId)
          + '/artifacts/' + encodeURIComponent(artifactId) + '/share' + query,
        { accessToken, method: 'DELETE', ...(signal ? { signal } : {}) },
      );
    },

    shareProject<T>(
      accessToken: string,
      projectId: string,
      body: NextoreArtifactShareRequest,
      signal?: AbortSignal,
    ) {
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/share',
        { accessToken, method: 'POST', body, ...(signal ? { signal } : {}) },
      );
    },

    projectShare<T>(accessToken: string, projectId: string, signal?: AbortSignal) {
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/share',
        { accessToken, ...(signal ? { signal } : {}) },
      );
    },

    unshareProject<T>(accessToken: string, projectId: string, signal?: AbortSignal) {
      return request<T>(
        'api/designer/projects/' + encodeURIComponent(projectId) + '/share',
        { accessToken, method: 'DELETE', ...(signal ? { signal } : {}) },
      );
    },

    tierModels<T>(accessToken: string, tier: NextoreTier, signal?: AbortSignal) {
      return request<T>(
        'api/designer/llm/' + encodeURIComponent(tier) + '/v1/models',
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    /** Readable platform model catalog; no endpoint URL or credential is returned. */
    readableModels<T>(accessToken: string, signal?: AbortSignal) {
      // The Designer module's own catalog. The platform's OpenAI listing only advertises
      // TreeObject ids, so a picker built on it shows numbers; LLMModule belongs to another
      // product and is not ours to change.
      return request<T>(
        'api/designer/model-catalog',
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    /** Administrator-declared agent runtimes and their protocols; no credential material. */
    agentAllowlist<T>(accessToken: string, signal?: AbortSignal) {
      return request<T>(
        'api/designer/agents',
        signal ? { accessToken, signal } : { accessToken },
      );
    },

    bootstrap<T>(accessToken: string, signal?: AbortSignal) {
      return request<T>(
        '/api/designer/bootstrap',
        signal ? { accessToken, signal } : { accessToken },
      );
    },
  };
}
