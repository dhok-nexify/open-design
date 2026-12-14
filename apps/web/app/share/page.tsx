// The public share page gets its own shell.
//
// `/share` used to be served the same index.html as the app, so a recipient
// saw the signed-in shell (left rail and all) for one paint before the client
// router swapped in the share page. A dedicated static route emits
// `out/share/index.html`, which the daemon serves for `/share` directly.
import { ShareApp } from './share-app';

export default function SharePage() {
  return <ShareApp />;
}