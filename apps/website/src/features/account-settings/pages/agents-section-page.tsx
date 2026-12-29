import {
  MCP_READ_SCOPES,
  MCP_SCOPES,
  MCP_TOKEN_EXPIRATIONS,
  MCP_TOKEN_NAME_MAX_LENGTH,
  type CreateMcpTokenResponse,
  type McpScope,
  type McpTokenSummary,
} from "@lazuli/shared";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmationDialog } from "@/components/confirmation-dialog.tsx";
import { CopyButton } from "@/components/copy-button.tsx";
import { HelpTip } from "@/components/help-tip.tsx";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.tsx";
import { getApiErrorMessage } from "@/lib/api-client.ts";
import {
  useCreateMcpToken,
  useMcpTokens,
  useRevokeMcpToken,
  useUpdateMcpToken,
} from "@/features/ai-agents/api/mcp-token-queries.ts";
import { McpPermissionsField } from "@/features/ai-agents/components/mcp-permissions-field.tsx";
import {
  InlineFeedback,
  SettingsError,
  SettingsField,
  SettingsLoading,
  SettingsSectionHeader,
  SettingsSurface,
} from "../components/settings-ui.tsx";

const messages = {
  MCP_TOKEN_LIMIT_REACHED: "Você chegou ao limite de 20 chaves. Revogue uma que não usa mais.",
  MCP_TOKEN_NOT_FOUND: "Esta conexão não existe mais.",
  RATE_LIMITED: "Muitas alterações em pouco tempo. Aguarde e tente novamente.",
};

const formatDate = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short" }).format(new Date(value));

const sameScopes = (left: readonly McpScope[], right: readonly McpScope[]) =>
  left.length === right.length && left.every((scope) => right.includes(scope));

const READ_WRITE_SCOPES = MCP_SCOPES.filter((scope) => !scope.endsWith(":delete"));

/** The access in a word or two; the grid in "Gerenciar" has the detail. */
const accessLabel = (scopes: McpScope[]) => {
  if (sameScopes(scopes, MCP_SCOPES)) return "Acesso total";
  if (sameScopes(scopes, MCP_READ_SCOPES)) return "Somente leitura";
  if (sameScopes(scopes, READ_WRITE_SCOPES)) return "Leitura e edição";
  return "Personalizado";
};

const isExpired = (token: McpTokenSummary, now: number) =>
  token.expiresAt !== null && new Date(token.expiresAt).getTime() <= now;

/** "Chave · Somente leitura · Usada em 29 de dez." */
const describeConnection = (token: McpTokenSummary, now: number) =>
  [
    token.client ? "App" : "Chave",
    accessLabel(token.scopes),
    isExpired(token, now)
      ? "Expirada"
      : token.lastUsedAt
        ? `Usada em ${formatDate(token.lastUsedAt)}`
        : "Ainda não usada",
  ].join(" · ");

const PermissionsLabel = () => (
  <div className="flex items-center gap-1">
    <p className="text-sm">Permissões</p>
    <HelpTip label="Sobre as permissões">
      Editar inclui criar. Editar e excluir incluem ver. Excluir não pode ser desfeito; sem essa
      permissão o agente ainda pode arquivar. Mudanças valem na próxima ação do agente.
    </HelpTip>
  </div>
);

const CreateKeyDialog = ({
  onCreated,
  onOpenChange,
  open,
}: {
  onCreated: (created: CreateMcpTokenResponse) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) => {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<McpScope[]>(MCP_READ_SCOPES);
  const [expiresInDays, setExpiresInDays] = useState<number | null>(90);
  const create = useCreateMcpToken();

  const reset = () => {
    setName("");
    setScopes(MCP_READ_SCOPES);
    setExpiresInDays(90);
    create.reset();
  };

  const submit = async () => {
    try {
      const created = await create.mutateAsync({
        name,
        scopes,
        expiresInDays: expiresInDays as (typeof MCP_TOKEN_EXPIRATIONS)[number] | null,
      });
      onOpenChange(false);
      reset();
      onCreated(created);
    } catch {
      // The mutation state renders the error in the form.
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (create.isPending) return;
        onOpenChange(next);
        if (!next) reset();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Criar chave de acesso</DialogTitle>
          <DialogDescription className="sr-only">
            Dê um nome à chave, escolha a validade e as permissões.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          id="create-mcp-key-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
            <label className="grid gap-1.5 text-sm" htmlFor="mcp-key-name">
              Nome
              <Input
                autoFocus
                id="mcp-key-name"
                maxLength={MCP_TOKEN_NAME_MAX_LENGTH}
                onChange={(event) => setName(event.target.value)}
                placeholder="Cursor no notebook"
                value={name}
              />
            </label>
            <div className="grid gap-1.5 text-sm">
              <label htmlFor="mcp-key-expiration">Validade</label>
              <Select
                onValueChange={(value) =>
                  setExpiresInDays(value === "never" ? null : Number(value))
                }
                value={expiresInDays === null ? "never" : String(expiresInDays)}
              >
                <SelectTrigger className="w-full" id="mcp-key-expiration">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MCP_TOKEN_EXPIRATIONS.map((days) => (
                    <SelectItem key={days} value={String(days)}>
                      {days} dias
                    </SelectItem>
                  ))}
                  <SelectItem value="never">Sem validade</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-1.5">
            <PermissionsLabel />
            <McpPermissionsField disabled={create.isPending} onChange={setScopes} value={scopes} />
          </div>
          {create.isError && (
            <InlineFeedback kind="error">
              {getApiErrorMessage(create.error, "Não foi possível criar a chave.", messages)}
            </InlineFeedback>
          )}
        </form>
        <DialogFooter>
          <DialogCancelButton disabled={create.isPending}>Cancelar</DialogCancelButton>
          <Button
            disabled={!name.trim() || !scopes.length || create.isPending}
            form="create-mcp-key-form"
            pending={create.isPending}
            type="submit"
          >
            Criar chave
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const CreatedKeyDialog = ({
  created,
  onClose,
  serverUrl,
}: {
  created: CreateMcpTokenResponse | null;
  onClose: () => void;
  serverUrl: string;
}) => {
  const secret = created?.secret ?? "";
  const setups = [
    {
      id: "claude-code",
      label: "Claude Code",
      value: `claude mcp add --transport http lazuli ${serverUrl} --header "Authorization: Bearer ${secret}"`,
    },
    {
      id: "json",
      label: "Cursor e VS Code",
      value: JSON.stringify(
        {
          mcpServers: {
            lazuli: {
              type: "http",
              url: serverUrl,
              headers: { Authorization: `Bearer ${secret}` },
            },
          },
        },
        null,
        2,
      ),
    },
  ];
  return (
    <Dialog open={Boolean(created)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Chave criada</DialogTitle>
          <DialogDescription className="sr-only">
            Copie a chave ou a configuração pronta para o seu app.
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-5">
          <div className="grid gap-1.5">
            <div className="flex min-w-0 gap-2">
              <Input
                aria-label="Chave"
                className="font-mono text-xs"
                onFocus={(event) => event.currentTarget.select()}
                readOnly
                value={secret}
              />
              <CopyButton value={secret} />
            </div>
            <p className="text-xs text-warning">Esta chave não aparece de novo.</p>
          </div>
          <Tabs defaultValue="claude-code">
            <TabsList className="mb-3" variant="line">
              {setups.map((setup) => (
                <TabsTrigger key={setup.id} value={setup.id}>
                  {setup.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {setups.map((setup) => (
              <TabsContent className="grid min-w-0 gap-2" key={setup.id} value={setup.id}>
                <pre className="max-h-56 overflow-auto rounded-[var(--radius)] bg-muted p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
                  {setup.value}
                </pre>
                <div className="justify-self-end">
                  <CopyButton label="Copiar configuração" value={setup.value} />
                </div>
              </TabsContent>
            ))}
          </Tabs>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Concluir</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const ManageDialog = ({
  onClose,
  onRevoke,
  token,
}: {
  onClose: () => void;
  onRevoke: () => void;
  token: McpTokenSummary;
}) => {
  const [name, setName] = useState(token.name);
  const [scopes, setScopes] = useState<McpScope[]>(token.scopes);
  const update = useUpdateMcpToken();
  const changed = name.trim() !== token.name || !sameScopes(scopes, token.scopes);

  const save = async () => {
    try {
      await update.mutateAsync({
        tokenId: token.id,
        input: token.client ? { scopes } : { name, scopes },
      });
      toast.success("Alterações salvas.");
      onClose();
    } catch {
      // The mutation state renders the error in the form.
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && !update.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{token.name}</DialogTitle>
          <DialogDescription className="sr-only">
            Altere as permissões desta conexão ou revogue o acesso.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          id="manage-mcp-connection-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {!token.client && (
            <label className="grid gap-1.5 text-sm" htmlFor="mcp-connection-name">
              Nome
              <Input
                id="mcp-connection-name"
                maxLength={MCP_TOKEN_NAME_MAX_LENGTH}
                onChange={(event) => setName(event.target.value)}
                value={name}
              />
            </label>
          )}
          <div className="grid gap-1.5">
            <PermissionsLabel />
            <McpPermissionsField disabled={update.isPending} onChange={setScopes} value={scopes} />
          </div>
          {update.isError && (
            <InlineFeedback kind="error">
              {getApiErrorMessage(update.error, "Não foi possível salvar.", messages)}
            </InlineFeedback>
          )}
        </form>
        <DialogFooter className="sm:justify-between">
          <Button disabled={update.isPending} onClick={onRevoke} variant="destructive">
            {token.client ? "Desconectar" : "Revogar chave"}
          </Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <DialogCancelButton disabled={update.isPending}>Cancelar</DialogCancelButton>
            <Button
              disabled={!changed || !scopes.length || !name.trim() || update.isPending}
              form="manage-mcp-connection-form"
              pending={update.isPending}
              type="submit"
            >
              Salvar
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export const AgentsSectionPage = () => {
  const tokens = useMcpTokens();
  const revoke = useRevokeMcpToken();
  const [createOpen, setCreateOpen] = useState(false);
  const [created, setCreated] = useState<CreateMcpTokenResponse | null>(null);
  const [managing, setManaging] = useState<McpTokenSummary | null>(null);
  const [revoking, setRevoking] = useState<McpTokenSummary | null>(null);

  if (tokens.isPending) return <SettingsLoading />;
  if (tokens.isError || !tokens.data)
    return <SettingsError onRetry={() => void tokens.refetch()} />;
  const { items, serverUrl } = tokens.data;
  const now = Date.now();
  const count = `${items.length} ${items.length === 1 ? "conexão" : "conexões"}`;

  return (
    <div>
      <SettingsSectionHeader title="Agentes de IA" />

      <SettingsSurface
        help={{
          label: "Como conectar",
          content:
            "No Claude ou no ChatGPT, adicione um conector personalizado com este endereço. O app abre o Lazúli para você escolher as permissões e autorizar.",
        }}
        title="Servidor MCP"
      >
        <SettingsField
          action={<CopyButton value={serverUrl} />}
          htmlFor="mcp-server-url"
          label="Endereço"
        >
          <Input
            className="font-mono text-xs"
            id="mcp-server-url"
            onFocus={(event) => event.currentTarget.select()}
            readOnly
            value={serverUrl}
          />
        </SettingsField>
      </SettingsSurface>

      <SettingsSurface
        action={
          <Button onClick={() => setCreateOpen(true)} variant="outline">
            Criar chave
          </Button>
        }
        className="mt-4"
        help={{
          label: "Sobre as chaves",
          content:
            "Apps que não abrem a autorização do Lazúli, como Cursor e VS Code, usam uma chave colada na configuração deles.",
        }}
        meta={items.length ? count : "Nenhum app conectado"}
        title="Conexões"
      >
        {items.length > 0 && (
          <div className="mt-2 grid gap-1 rounded-[var(--radius)] bg-background/80 p-1">
            {items.map((token) => (
              <div
                className="grid gap-3 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                key={token.id}
              >
                <div className="min-w-0">
                  <p className="truncate text-sm">{token.name}</p>
                  <p
                    className={
                      isExpired(token, now)
                        ? "mt-1 text-xs text-destructive"
                        : "mt-1 text-xs text-muted-foreground"
                    }
                  >
                    {describeConnection(token, now)}
                  </p>
                </div>
                <Button
                  className="justify-self-start sm:justify-self-end"
                  onClick={() => setManaging(token)}
                  variant="outline"
                >
                  Gerenciar
                </Button>
              </div>
            ))}
          </div>
        )}
      </SettingsSurface>

      <CreateKeyDialog onCreated={setCreated} onOpenChange={setCreateOpen} open={createOpen} />
      <CreatedKeyDialog created={created} onClose={() => setCreated(null)} serverUrl={serverUrl} />
      {managing && (
        <ManageDialog
          key={managing.id}
          onClose={() => setManaging(null)}
          onRevoke={() => setRevoking(managing)}
          token={managing}
        />
      )}
      <ConfirmationDialog
        actionLabel={revoking?.client ? "Desconectar" : "Revogar chave"}
        description={`${revoking?.name ?? ""} perde o acesso na hora.`}
        destructive
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await revoke.mutateAsync(revoking.id);
            setRevoking(null);
            setManaging(null);
          } catch (error) {
            toast.error(getApiErrorMessage(error, "Não foi possível concluir.", messages));
          }
        }}
        onOpenChange={(open) => !open && setRevoking(null)}
        open={Boolean(revoking)}
        pending={revoke.isPending}
        title={revoking?.client ? `Desconectar ${revoking.name}?` : "Revogar chave?"}
      />
    </div>
  );
};

export default AgentsSectionPage;
