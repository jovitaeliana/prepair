// Accepts WorkOS AuthKit access tokens for this app's client. The app signs in through the
// system browser and hands the token to its ConvexClient (src/main/auth.ts, src/main/sync.ts).
// AuthKit tokens carry no `aud`; the client-specific issuer is what ties them to this app.
import type { AuthConfig } from "convex/server";
import { env } from "./_generated/server";

const clientId = env.WORKOS_CLIENT_ID;
const api = env.WORKOS_API_URL;

export default {
  providers: [
    {
      type: "customJwt",
      issuer: `${api}/user_management/${clientId}`,
      algorithm: "RS256",
      jwks: `${api}/sso/jwks/${clientId}`,
    },
  ],
} satisfies AuthConfig;
