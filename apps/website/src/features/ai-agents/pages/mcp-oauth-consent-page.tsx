import { mcpOauthAuthorizationRequestSchema, type McpScope } from "@lazuli/shared";
import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router";

import { HelpTip } from "@/components/help-tip.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { AuthFeedback } from "@/features/auth/components/auth-feedback.tsx";
import { AuthLayout } from "@/features/auth/components/auth-layout.tsx";
import { authClient } from "@/features/auth/auth-client.ts";
import { getApiErrorMessage } from "@/lib/api-client.ts";
import {
  useDecideMcpOauthAuthorization,
  useMcpOauthAuthorization,
} from "../api/mcp-token-queries.ts";
import { McpPermissionsField } from "../components/mcp-permissions-field.tsx";

/**
 * Where an app such as ChatGPT or Claude sends the person to connect to Lazúli: the app's name,
 * the permissions to grant, and a way back with the answer. It wears the sign-in page's layout,
 * since it is the same moment of trust.
 */
export default function McpOauthConsentPage() {
  const location = useLocation();
  const session = authClient.useSession();
  const search = location.search.replace(/^\?/, "");
  const request = useMemo(() => {
    const params: Record<string, string> = {};
    new URLSearchParams(search).forEach((value, key) => {
      params[key] = value;
    });
    return mcpOauthAuthorizationRequestSchema.safeParse(params);
  }, [search]);
  const info = useMcpOauthAuthorization(search);
  const decide = useDecideMcpOauthAuthorization();
  const [scopes, setScopes] = useState<McpScope[] | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (info.data && scopes === null) setScopes(info.data.requestedScopes);
  }, [info.data, scopes]);

  const answer = async (approved: boolean) => {
    if (!request.success) return;
    try {
      const { redirectTo } = await decide.mutateAsync({
        request: request.data,
        approved,
        ...(approved && { scopes: scopes ?? [] }),
      });
      setLeaving(true);
      window.location.assign(redirectTo);
    } catch {
      // The mutation state renders the error below.
    }
  };

  if (!request.success || info.isError)
    return (
      <AuthLayout>
        <div className="mb-6 space-y-2">
          <h1 className="page-title">Não foi possível conectar</h1>
        </div>
        <AuthFeedback kind="error">
          {getApiErrorMessage(
            info.error,
            "Este pedido de conexão é inválido ou expirou. Volte ao app e conecte de novo.",
          )}
        </AuthFeedback>
      </AuthLayout>
    );

  if (info.isPending || scopes === null)
    return (
      <AuthLayout>
        <div aria-label="Carregando" className="grid gap-4" role="status">
          <Skeleton className="h-9 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="mt-4 h-48 w-full" />
        </div>
      </AuthLayout>
    );

  const busy = decide.isPending || leaving;
  const name = info.data.client.name;

  return (
    <AuthLayout>
      <div className="mb-6 space-y-2">
        <div className="flex items-center gap-1.5">
          <h1 className="page-title">Conectar {name}</h1>
          <HelpTip label="Sobre esta conexão">
            {name} vai usar sua conta do Lazúli com as permissões marcadas. Você pode mudá-las ou
            desconectar quando quiser, em Configurações › Agentes de IA.
          </HelpTip>
        </div>
        <p className="text-sm leading-6 text-muted-foreground">Como {session.data?.user.email}</p>
      </div>

      <McpPermissionsField disabled={busy} onChange={setScopes} value={scopes} />

      {decide.isError && (
        <AuthFeedback className="mt-4" kind="error">
          {getApiErrorMessage(decide.error, "Não foi possível concluir. Tente novamente.")}
        </AuthFeedback>
      )}

      <div className="mt-6 grid gap-2">
        <Button
          className="h-10 w-full"
          disabled={!scopes.length || busy}
          onClick={() => void answer(true)}
          pending={busy}
        >
          Autorizar
        </Button>
        <Button
          className="h-10 w-full"
          disabled={busy}
          onClick={() => void answer(false)}
          variant="ghost"
        >
          Cancelar
        </Button>
      </div>
      <p className="mt-4 text-center text-xs text-muted-foreground">
        Depois você volta para {info.data.client.redirectHost}
      </p>
    </AuthLayout>
  );
}
