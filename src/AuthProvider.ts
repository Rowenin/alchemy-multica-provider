import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv, getEnvRedacted } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  storedValueText,
} from "alchemy/Auth/StoredAuthProvider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export const MULTICA_AUTH_PROVIDER_NAME = "Multica";
export const DEFAULT_SERVER_URL = "https://api.multica.ai";

/** Credentials and workspace selection for the Multica server API. */
export interface MulticaResolvedCredentials {
  token: Redacted.Redacted<string>;
  serverUrl: string;
  workspaceId?: string;
}

const readEnvironment = Effect.gen(function* () {
  const token = yield* getEnvRedacted("MULTICA_TOKEN");
  if (!token)
    return yield* AuthError.make({ message: "Multica credentials not found. Set MULTICA_TOKEN." });
  return {
    token,
    serverUrl: (yield* getEnv("MULTICA_SERVER_URL")) ?? DEFAULT_SERVER_URL,
    workspaceId: yield* getEnv("MULTICA_WORKSPACE_ID"),
  };
});

const multicaAuth = makeStoredAuthProvider<MulticaResolvedCredentials>({
  provider: MULTICA_AUTH_PROVIDER_NAME,
  fields: [
    { name: "token", label: "Multica personal access token", secret: true },
    {
      name: "serverUrl",
      label: "Multica server URL",
      optional: true,
      placeholder: DEFAULT_SERVER_URL,
    },
    {
      name: "workspaceId",
      label: "Workspace ID (needed when the token can see several workspaces and the stack sets none)",
      optional: true,
    },
  ],
  toResolved: (values) => ({
    token: storedSecret(values.token) ?? Redacted.make(""),
    serverUrl: storedValueText(values.serverUrl) ?? DEFAULT_SERVER_URL,
    workspaceId: storedValueText(values.workspaceId),
  }),
  readEnvironment,
  environment: [
    {
      name: "MULTICA_TOKEN",
      required: true,
      secret: true,
      description: "Multica personal access token.",
    },
    {
      name: "MULTICA_SERVER_URL",
      required: false,
      description: "Server URL for a self-hosted installation.",
    },
    {
      name: "MULTICA_WORKSPACE_ID",
      required: false,
      description: "Workspace UUID; required when the token can see several workspaces and the stack sets none. A workspace set in code must match it.",
    },
  ],
});

/** Registers the Multica auth provider so `alchemy profile edit --add Multica` can configure it. */
export const MulticaAuth = multicaAuth.layer;

/** Schema of Multica's stored profile values. */
export const MulticaStoredCredentials = multicaAuth.storedSchema;
export type MulticaStoredCredentials = typeof MulticaStoredCredentials.Type;
