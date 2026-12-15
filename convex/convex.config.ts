// Deployment env this app reads (node_modules/convex/docs/auth/authkit/_auth_config_ts.mdx).
// WORKOS_CLIENT_ID: the WorkOS client whose access tokens this deployment accepts.
// WORKOS_API_URL: where those tokens come from, https://api.workos.com on every real deployment;
// the pair test points it at the WorkOS emulator. The CLI requires both before a push.
import { defineApp } from "convex/server";
import { v } from "convex/values";

export default defineApp({
  env: { WORKOS_CLIENT_ID: v.string(), WORKOS_API_URL: v.string() },
});
