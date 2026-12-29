import {
  MCP_SCOPE_ACTIONS,
  MCP_SCOPE_AREAS,
  MCP_READ_SCOPES,
  MCP_SCOPES,
  type McpScope,
  type McpScopeAction,
  type McpScopeArea,
} from "@lazuli/shared";

import { Checkbox } from "@/components/ui/checkbox.tsx";

export const MCP_AREA_LABELS: Record<McpScopeArea, string> = {
  projects: "Projetos",
  flashcards: "Flashcards",
  quizzes: "Quizzes",
  study: "Meta e progresso",
};

export const MCP_ACTION_LABELS: Record<McpScopeAction, string> = {
  read: "Ver",
  write: "Editar",
  delete: "Excluir",
};

const exists = (scope: string): scope is McpScope =>
  (MCP_SCOPES as readonly string[]).includes(scope);

/** Read-only access to everything: a safe start the person widens on purpose. */
export const MCP_READ_ONLY_SCOPES = MCP_READ_SCOPES;

/** What a key allows in one area, in a few words: "Ver", "Ver e editar", "Acesso total". */
const levelOf = (actions: McpScopeAction[]) => {
  const write = actions.includes("write");
  const remove = actions.includes("delete");
  if (write && remove) return "Acesso total";
  if (write) return "Ver e editar";
  if (remove) return "Ver e excluir";
  return "Ver";
};

/** One entry per area the key reaches, for chips. */
export const summarizeMcpScopes = (scopes: McpScope[]) =>
  MCP_SCOPE_AREAS.flatMap((area) => {
    const actions = MCP_SCOPE_ACTIONS.filter((action) =>
      scopes.includes(`${area}:${action}` as McpScope),
    );
    if (!actions.length) return [];
    return [{ area, label: MCP_AREA_LABELS[area], level: levelOf(actions) }];
  });

/**
 * The permission grid: one row per area, one column per action. Changing or deleting needs
 * seeing, so ticking either ticks "Ver" and unticking "Ver" unticks them.
 */
export const McpPermissionsField = ({
  disabled = false,
  onChange,
  value,
}: {
  disabled?: boolean;
  onChange: (scopes: McpScope[]) => void;
  value: McpScope[];
}) => {
  const toggle = (area: McpScopeArea, action: McpScopeAction, checked: boolean) => {
    const next = new Set(value);
    const scope = `${area}:${action}` as McpScope;
    if (checked) {
      next.add(scope);
      next.add(`${area}:read` as McpScope);
    } else {
      next.delete(scope);
      if (action === "read")
        for (const other of MCP_SCOPE_ACTIONS) next.delete(`${area}:${other}` as McpScope);
    }
    onChange(MCP_SCOPES.filter((item) => next.has(item)));
  };

  return (
    <fieldset className="rounded-lg border" disabled={disabled}>
      <legend className="sr-only">Permissões</legend>
      <div className="grid grid-cols-[minmax(0,1fr)_repeat(3,4.25rem)] items-center gap-x-2 border-b px-3 py-2 text-xs text-muted-foreground">
        <span>Área</span>
        {MCP_SCOPE_ACTIONS.map((action) => (
          <span className="text-center" key={action}>
            {MCP_ACTION_LABELS[action]}
          </span>
        ))}
      </div>
      {MCP_SCOPE_AREAS.map((area) => (
        <div
          className="grid grid-cols-[minmax(0,1fr)_repeat(3,4.25rem)] items-center gap-x-2 border-b px-3 py-2.5 text-sm last:border-b-0"
          key={area}
        >
          <span>{MCP_AREA_LABELS[area]}</span>
          {MCP_SCOPE_ACTIONS.map((action) => {
            const scope = `${area}:${action}`;
            if (!exists(scope))
              return (
                <span aria-hidden="true" className="text-center text-muted-foreground" key={action}>
                  –
                </span>
              );
            return (
              <span className="flex justify-center" key={action}>
                <Checkbox
                  aria-label={`${MCP_AREA_LABELS[area]}: ${MCP_ACTION_LABELS[action]}`}
                  checked={value.includes(scope)}
                  onCheckedChange={(checked) => toggle(area, action, checked === true)}
                />
              </span>
            );
          })}
        </div>
      ))}
    </fieldset>
  );
};
