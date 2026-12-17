import { createClient } from "npm:@supabase/supabase-js@2.117.2";
import { withMfaRecoveryCors } from "./cors.mjs";
import { resetRecoveryFactors } from "./handler.mjs";

const url = Deno.env.get("SUPABASE_URL");
const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!url || !anonKey || !serviceKey) {
  throw new Error("Missing Supabase runtime configuration");
}

const auth = {
  autoRefreshToken: false,
  persistSession: false,
  detectSessionInUrl: false,
};
const server = createClient(url, serviceKey, { auth });

const configuredOrigin =
  Deno.env.get("MFA_RECOVERY_APP_ORIGIN") ?? Deno.env.get("ONBOARDING_APP_ORIGIN");
const appOrigin = configuredOrigin ? new URL(configuredOrigin) : null;
if (
  appOrigin &&
  (appOrigin.protocol !== "https:" || appOrigin.href !== appOrigin.origin + "/")
) {
  throw new Error("Invalid MFA recovery app origin");
}

Deno.serve(
  withMfaRecoveryCors(
    (request: Request) =>
      !appOrigin
        ? Response.json(
            { outcome: "reset_service_unavailable" },
            { status: 503, headers: { "Cache-Control": "no-store" } },
          )
        : resetRecoveryFactors(request, {
            async authorize(authorization: string, authorizationId: string) {
              const caller = createClient(url, anonKey, {
                auth,
                global: { headers: { Authorization: authorization } },
              });
              const { data, error } = await caller.rpc(
                "authorize_mfa_recovery_factor_reset",
                { p_authorization_id: authorizationId },
              );
              return error ? null : data;
            },
            async claim(authorizationId: string, actorUserId: string) {
              const { data, error } = await server.rpc(
                "claim_mfa_recovery_factor_reset",
                {
                  p_authorization_id: authorizationId,
                  p_actor_user_id: actorUserId,
                },
              );
              if (error) throw error;
              return data;
            },
            async revalidate(
              authorizationId: string,
              actorUserId: string,
              claimId: string,
            ) {
              const { data, error } = await server.rpc(
                "verify_mfa_recovery_factor_reset_claim",
                {
                  p_authorization_id: authorizationId,
                  p_actor_user_id: actorUserId,
                  p_claim_id: claimId,
                },
              );
              if (error) return false;
              return data === true;
            },
            async listUserFactors(targetUserId: string) {
              const { data, error } = await server.auth.admin.mfa.listFactors({
                userId: targetUserId,
              });
              if (error) throw error;
              return data?.factors ?? [];
            },
            async deleteUserFactor(factorId: string, targetUserId: string) {
              const { error } = await server.auth.admin.mfa.deleteFactor({
                id: factorId,
                userId: targetUserId,
              });
              return !error;
            },
            async finish(
              authorizationId: string,
              actorUserId: string,
              deletedFactorIds: string[],
              adminApiOk: boolean,
              claimId: string,
            ) {
              const { data, error } = await server.rpc(
                "finish_mfa_recovery_factor_reset",
                {
                  p_authorization_id: authorizationId,
                  p_actor_user_id: actorUserId,
                  p_deleted_factor_ids: deletedFactorIds,
                  p_admin_api_ok: adminApiOk,
                  p_claim_id: claimId,
                },
              );
              if (error) throw error;
              return data;
            },
          }),
    appOrigin?.origin ?? null,
  ),
);
