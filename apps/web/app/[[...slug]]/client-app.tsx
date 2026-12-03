'use client';

import dynamic from 'next/dynamic';

import { installErrorHandlers } from '../../src/analytics/error-tracking';
import { MatrixLoader } from '../../src/components/MatrixLoader';
import { installWebObservability } from '../../src/observability/install';
import { installChatScrollExperiments } from '../../src/runtime/chat-scroll-experiments';
import { installChatScrollTakeover } from '../../src/runtime/chat-scroll-takeover';
// The active guard lives in session-guard.ts; session.ts is the historical
// implementation kept in place for compatibility.
import { installNextoreActivityBeacon } from '../../src/nextore/activity-beacon';
import { installNextoreSessionRedirect } from '../../src/nextore/session-guard';
import { installNextoreAccessRequiredGuard } from '../../src/nextore/access-required';
import { DesignerSignedOut } from '../../src/nextore/DesignerSignedOut';
import { installAuthSync, isSignedOut } from '../../src/nextore/sign-out';

// Install browser exception handlers at module-load time, before any other
// client code can throw. The hooks buffer events until AnalyticsProvider
// finishes `bootstrapExceptionTracking()` with the PostHog key, so even
// errors thrown during the dynamic import of `src/App` are captured.
installErrorHandlers();

// Install the rest of the observability surface (long tasks, white-screen
// detector, resource-error capture, boot timing, visibility tracking).
// Same buffer + consent-bypass transport as the exception handler above
// so events fired before AnalyticsProvider initialises still flush.
installWebObservability();

// The consumer of the scroll-freeze probe's verdict that acts on it: when the
// chat log's compositor-side scroll extent goes stale, kick the compositor for
// one frame, watch the next wheel, and if that did not help answer the wheel
// and the keyboard from JavaScript. Deliberately NOT part of
// `installWebObservability()` — that entry point is for observers, and this
// changes behaviour. On by default (product decision, 2026-09-17); setting
// `open-design:chat-scroll-takeover` to `'0'` makes this call read one storage
// key and return without registering anything.
installChatScrollTakeover();

// 滚动冻结的两个未证伪假设(H2 自观察 / H3 msg-enter 的 fill:both)各有一个
// localStorage 开关,好让同一个包能做 A/B。两个都不设时这一调用读两个键就返回,
// 根节点上不留任何痕迹 —— 行为和没有这行时一模一样。
// 必须在 React 挂载**之前**跑:H3 是入场动画,类名晚一帧到就会先闪一次动画。
// 操作说明(怎么开、怎么关、开了会失去什么)写在模块顶部的 docblock 里。
installChatScrollExperiments();

// The NexTore edition signs in through the site's OAuthServerModule. A
// `SESSION_REQUIRED` answer from the daemon means that session is gone; the
// guard ends the shell on the signed-out page (or starts OAuth on a first
// visit) before individual callers report errors.
installNextoreSessionRedirect();
installNextoreActivityBeacon();

// Cross-tab logout: the daemon session row is shared, so every tab must leave
// the signed-in shell together. The listener marks this tab and lands it on
// the signed-out page; BroadcastChannel never delivers to the sending tab.
installAuthSync();

// A 403 DESIGNER_ACCESS_REQUIRED is a signed-in member without the Designer
// right. Classify it here so the shell renders one dedicated refusal page
// instead of letting each feature report its own error.
installNextoreAccessRequiredGuard();

// The product is a fully client-driven SPA — every component reads
// localStorage, window.location, etc. — so we opt out of static-time
// rendering for the entire tree. This keeps `next build --output export`
// from trying to evaluate browser-only code while still emitting a real
// shell HTML the daemon can serve as the SPA fallback.
const App = dynamic(() => import('../../src/App').then((m) => m.App), {
  ssr: false,
  // Keeps the `od-loading-shell` class on the outer node: the white-screen
  // detector filters this whole subtree out by that class when deciding
  // whether the app really mounted (`src/observability/white-screen.ts`).
  loading: () => (
    <div className="od-loading-shell">
      <MatrixLoader />
      <span>Loading NexTore Designer…</span>
    </div>
  ),
});

const PublicSharePage = dynamic(
  () => import('../../src/nextore/PublicSharePage').then((m) => m.PublicSharePage),
  { ssr: false },
);

const PUBLIC_SHARE_PATH = '/share';

function isPublicSharePath(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.pathname.replace(/\/+$/, '') === PUBLIC_SHARE_PATH;
}

export function ClientApp() {
  // The share page is for recipients without a Designer session: it must not
  // mount the signed-in shell or its session bootstrapping.
  if (isPublicSharePath()) return <PublicSharePage />;
  // A deliberate sign-out ends this tab's session, and the session wrapper
  // holds off on bouncing back into OAuth while that marker stands. Mounting
  // the shell anyway would only report SESSION_REQUIRED on every call, so this
  // is the page the user is left on until they choose to sign in again.
  if (isSignedOut()) return <DesignerSignedOut />;
  return <App />;
}
