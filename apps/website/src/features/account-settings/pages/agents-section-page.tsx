import {
  MCP_TOKEN_EXPIRATIONS,
  MCP_TOKEN_NAME_MAX_LENGTH,
  type CreateMcpTokenResponse,
  type McpScope,
  type McpTokenSummary,
} from "@lazuli/shared";
import { useState } from "react";
import { toast } from "sonner";

import { CopyIcon } from "@/components/icons.tsx";
import { ConfirmationDialog } from "@/components/confirmation-dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Dialog,
  DialogCancelButton,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";
import { getApiErrorMessage } from "@/lib/api-client.ts";
import {
  useCreateMcpToken,
  useMcpTokens,
  useRevokeMcpToken,
  useUpdateMcpToken,
} from "@/features/ai-agents/api/mcp-token-queries.ts";
import {
  describeMcpScopes,
  MCP_READ_ONLY_SCOPES,
  McpPermissionsField,
} from "@/features/ai-agents/components/mcp-permissions-field.tsx";
import {
  SettingsError,
  SettingsLoading,
  SettingsSectionHeader,
  SettingsSurface,
} from "../components/settings-ui.tsx";

const messages = {
  MCP_TOKEN_LIMIT_REACHED: "Você chegou ao limite de 20 chaves. Revogue uma que não usa mais.",
  MCP_TOKEN_NOT_FOUND: "Esta chave não existe mais.",
  RATE_LIMITED: "Muitas alterações em pouco tempo. Aguarde e tente novamente.",
};

const formatDate = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium" }).format(new Date(value));

const copy = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Copiado.");
  } catch {
    toast.error("Não foi possível copiar. Selecione o texto e copie manualmente.");
  }
};

const CopyField = ({ label, value }: { label: string; value: string }) => (
  <div className="flex min-w-0 items-center gap-2">
    <Input aria-label={label} className="font-mono text-xs" readOnly value={value} />
    <Button
      aria-label={`Copiar ${label.toLowerCase()}`}
      onClick={() => void copy(value)}
      size="icon"
      type="button"
      variant="outline"
    >
      <CopyIcon />
    </Button>
  </div>
);

const CodeBlock = ({ label, value }: { label: string; value: string }) => (
  <div className="min-w-0">
    <div className="mb-1.5 flex items-center justify-between gap-3">
      <p className="text-sm font-medium">{label}</p>
      <Button onClick={() => void copy(value)} size="sm" type="button" variant="ghost">
        <CopyIcon /> Copiar
      </Button>
    </div>
    <pre className="rounded-md bg-muted p-3 text-xs leading-relaxed break-all whitespace-pre-wrap">
      {value}
    </pre>
  </div>
);

const expirationLabel = (days: number | null) => (days === null ? "Sem validade" : `${days} dias`);

const TokenFormDialog = ({
  onOpenChange,
  open,
  serverUrl,
  token,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  serverUrl: string;
  /** The key being edited; none to create one. */
  token?: McpTokenSummary;
}) => {
  const [name, setName] = useState(token?.name ?? "");
  const [scopes, setScopes] = useState<McpScope[]>(token?.scopes ?? MCP_READ_ONLY_SCOPES);
  const [expiresInDays, setExpiresInDays] = useState<number | null>(90);
  const [created, setCreated] = useState<CreateMcpTokenResponse | null>(null);
  const create = useCreateMcpToken();
  const update = useUpdateMcpToken();
  const pending = create.isPending || update.isPending;

  const close = () => {
    if (pending) return;
    onOpenChange(false);
  };

  const submit = async () => {
    try {
      if (token) {
        await update.mutateAsync({ tokenId: token.id, input: { name, scopes } });
        toast.success("Permissões atualizadas. Valem a partir da próxima ação do agente.");
        onOpenChange(false);
      } else
        setCreated(
          await create.mutateAsync({
            name,
            scopes,
            expiresInDays: expiresInDays as (typeof MCP_TOKEN_EXPIRATIONS)[number] | null,
          }),
        );
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Não foi possível salvar a chave.", messages));
    }
  };

  if (created) {
    const config = JSON.stringify(
      {
        mcpServers: {
          lazuli: {
            type: "http",
            url: serverUrl,
            headers: { Authorization: `Bearer ${created.secret}` },
          },
        },
      },
      null,
      2,
    );
    return (
      <Dialog open={open} onOpenChange={(next) => !next && close()}>
        <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Chave criada</DialogTitle>
            <DialogDescription>
              Copie a chave agora: por segurança, ela não será exibida de novo.
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-w-0 gap-5">
            <CopyField label="Chave" value={created.secret} />
            <CodeBlock
              label="Claude Code"
              value={`claude mcp add --transport http lazuli ${serverUrl} --header "Authorization: Bearer ${created.secret}"`}
            />
            <CodeBlock label="Cursor, VS Code e outros clientes MCP (JSON)" value={config} />
            <p className="text-xs text-muted-foreground">
              Guarde a chave como uma senha. Quem a tiver pode fazer no Lazúli tudo o que as
              permissões dela permitem, até você revogá-la.
            </p>
          </div>
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)}>Concluir</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{token ? "Editar chave" : "Criar chave de acesso"}</DialogTitle>
          <DialogDescription>
            {token
              ? "As mudanças valem a partir da próxima ação do agente."
              : "Escolha só o que o agente precisa. Você pode mudar as permissões depois."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-5"
          id="mcp-token-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-1.5">
            <label className="text-sm font-medium" htmlFor="mcp-token-name">
              Nome
            </label>
            <Input
              autoFocus
              id="mcp-token-name"
              maxLength={MCP_TOKEN_NAME_MAX_LENGTH}
              onChange={(event) => setName(event.target.value)}
              placeholder="Ex.: Claude no notebook"
              value={name}
            />
          </div>
          {!token && (
            <div className="grid gap-1.5">
              <label className="text-sm font-medium" htmlFor="mcp-token-expiration">
                Validade
              </label>
              <Select
                onValueChange={(value) =>
                  setExpiresInDays(value === "never" ? null : Number(value))
                }
                value={expiresInDays === null ? "never" : String(expiresInDays)}
              >
                <SelectTrigger className="w-full" id="mcp-token-expiration">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MCP_TOKEN_EXPIRATIONS.map((days) => (
                    <SelectItem key={days} value={String(days)}>
                      {expirationLabel(days)}
                    </SelectItem>
                  ))}
                  <SelectItem value="never">{expirationLabel(null)}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="grid gap-1.5">
            <p className="text-sm font-medium">Permissões</p>
            <McpPermissionsField disabled={pending} onChange={setScopes} value={scopes} />
            <p className="text-xs text-muted-foreground">
              Excluir não pode ser desfeito. Sem essa permissão, o agente ainda pode arquivar.
            </p>
          </div>
        </form>
        <DialogFooter>
          <DialogCancelButton disabled={pending} onClick={close}>
            Cancelar
          </DialogCancelButton>
          <Button
            disabled={!name.trim() || !scopes.length || pending}
            form="mcp-token-form"
            pending={pending}
            type="submit"
          >
            {token ? "Salvar" : "Criar chave"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export const AgentsSectionPage = () => {
  const tokens = useMcpTokens();
  const revoke = useRevokeMcpToken();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<McpTokenSummary | null>(null);
  const [revoking, setRevoking] = useState<McpTokenSummary | null>(null);

  if (tokens.isPending) return <SettingsLoading />;
  if (tokens.isError || !tokens.data)
    return <SettingsError onRetry={() => void tokens.refetch()} />;
  const { items, serverUrl } = tokens.data;
  const now = Date.now();

  return (
    <div>
      <SettingsSectionHeader title="Agentes de IA" />

      <SettingsSurface className="mb-4" title="Conectar por MCP">
        <p className="max-w-xl text-sm text-muted-foreground">
          Assistentes compatíveis com MCP, como Claude, Cursor e VS Code, podem ler e organizar seus
          projetos, flashcards, quizzes e sua meta de estudo. Cada chave só permite o que você
          escolher, e você pode revogá-la a qualquer momento.
        </p>
        <div className="mt-4 grid gap-1.5">
          <p className="text-sm text-muted-foreground">Endereço do servidor</p>
          <CopyField label="Endereço" value={serverUrl} />
        </div>
      </SettingsSurface>

      <SettingsSurface
        action={
          <Button onClick={() => setFormOpen(true)} size="sm">
            Criar chave
          </Button>
        }
        meta={
          items.length
            ? `${items.length} ${items.length === 1 ? "chave" : "chaves"}`
            : "Nenhuma chave criada."
        }
        title="Chaves de acesso"
      >
        {items.length > 0 && (
          <ul className="mt-3 divide-y">
            {items.map((token) => {
              const expired =
                token.expiresAt !== null && new Date(token.expiresAt).getTime() <= now;
              return (
                <li className="grid gap-2.5 py-3" key={token.id}>
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {token.name}{" "}
                      <span className="font-mono text-xs font-normal text-muted-foreground">
                        {token.prefix}…
                      </span>
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {describeMcpScopes(token.scopes).join(" · ")}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Criada em {formatDate(token.createdAt)} ·{" "}
                      {token.lastUsedAt
                        ? `Último uso em ${formatDate(token.lastUsedAt)}`
                        : "Nunca usada"}{" "}
                      ·{" "}
                      {token.expiresAt ? (
                        expired ? (
                          <span className="text-destructive">
                            Expirou em {formatDate(token.expiresAt)}
                          </span>
                        ) : (
                          `Expira em ${formatDate(token.expiresAt)}`
                        )
                      ) : (
                        "Sem validade"
                      )}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <Button
                      disabled={expired}
                      onClick={() => setEditing(token)}
                      size="sm"
                      variant="outline"
                    >
                      Editar permissões
                    </Button>
                    <Button onClick={() => setRevoking(token)} size="sm" variant="ghost">
                      Revogar
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsSurface>

      {formOpen && (
        <TokenFormDialog onOpenChange={setFormOpen} open={formOpen} serverUrl={serverUrl} />
      )}
      {editing && (
        <TokenFormDialog
          key={editing.id}
          onOpenChange={(open) => !open && setEditing(null)}
          open
          serverUrl={serverUrl}
          token={editing}
        />
      )}
      <ConfirmationDialog
        actionLabel="Revogar chave"
        description={`Os agentes que usam “${revoking?.name ?? ""}” perdem o acesso na hora. Isso não pode ser desfeito.`}
        destructive
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await revoke.mutateAsync(revoking.id);
            toast.success("Chave revogada.");
            setRevoking(null);
          } catch (error) {
            toast.error(getApiErrorMessage(error, "Não foi possível revogar a chave.", messages));
          }
        }}
        onOpenChange={(open) => !open && setRevoking(null)}
        open={Boolean(revoking)}
        title="Revogar chave?"
      />
    </div>
  );
};

export default AgentsSectionPage;
