// Login app IDs for cloud sync. Each is public (not a secret). Empty = that service shows "not set up yet".
const CLOUD_IDS = {
  google: '',     // Google Cloud → OAuth client ID (type: Web application)
  microsoft: '',  // Microsoft Entra → App registration → Application (client) ID (platform: Single-page application)
  dropbox: '',    // Dropbox App Console → App key (access: App folder)
};
