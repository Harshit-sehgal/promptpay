import { defineCloudflareConfig } from '@opennextjs/cloudflare';
import staticAssetsIncrementalCache from '@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache';

// No ISR here: prerendered pages are served read-only from the static assets.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
});
