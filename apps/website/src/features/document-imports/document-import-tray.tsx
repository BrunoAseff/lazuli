import {
  DOCUMENT_IMPORT_MAX_PDF_PAGES,
  type DocumentImport,
  type StorageUsage,
} from "@lazuli/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowClockwiseIcon, CheckIcon, ChevronDownIcon, XIcon } from "@/components/icons.tsx";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { Button } from "@/components/ui/button.tsx";
import { DocumentDomainIcon } from "@/components/domain-icons.ts";
import { OverflowTooltip } from "@/components/overflow-tooltip.tsx";
import { Progress } from "@/components/ui/progress.tsx";
import { Spinner } from "@/components/ui/spinner.tsx";
import { getApiErrorMessage } from "@/lib/api-client.ts";
import { cn } from "@/lib/utils.ts";
import {
  abortDocumentImportUpload,
  cancelDocumentImport,
  retryDocumentImport,
} from "./document-import-api.ts";
import { getVisibleDocumentImports, isDocumentImportActive } from "./document-import-visibility.ts";

const documentImportListKey = ["document-imports"] as const;
const completedDismissedAtStorageKey = (userId: string) =>
  `lazuli-document-imports-completed-dismissed-at:${userId}`;

// One short line each: the tray is narrow, and a failure reads at a glance in red.
const failureMessages: Record<string, string> = {
  CONVERTED_DOCUMENT_TOO_LARGE: "Conteúdo grande demais para o editor.",
  DOCUMENT_TEXT_LIMIT_REACHED: "Limite de texto da conta atingido.",
  IMPORT_CONVERSION_TIMEOUT: "A conversão demorou demais.",
  INVALID_TEXT_ENCODING: "O arquivo não contém texto legível.",
  INVALID_DOCX_ARCHIVE: "DOCX corrompido ou incompleto.",
  INVALID_PDF: "PDF corrompido ou incompleto.",
  PDF_ENCRYPTED: "PDF protegido por senha.",
  PDF_PAGE_LIMIT_EXCEEDED: `PDF com mais de ${DOCUMENT_IMPORT_MAX_PDF_PAGES} páginas.`,
  PDF_WITHOUT_TEXT: "PDF sem texto selecionável.",
  STORAGE_LIMIT_REACHED: "Armazenamento do plano cheio.",
  PLAN_STORAGE_LIMIT_REACHED: "Armazenamento do plano cheio.",
  UNSUPPORTED_DOCUMENT_STRUCTURE: "Estrutura do arquivo não suportada.",
  UNSAFE_DOCX_ARCHIVE: "DOCX grande demais ao descompactar.",
  UNSUPPORTED_FILE_TYPE: "Formato de arquivo não suportado.",
  UPLOAD_EXPIRED: "O envio não terminou a tempo.",
};

/** The header says what finished: failures are counted, never filed under "concluídas". */
const trayTitle = (visible: DocumentImport[], active: number) => {
  const plural = (count: number, one: string, many: string) =>
    `${count} ${count === 1 ? one : many}`;
  if (active) return `${plural(active, "importação", "importações")} em andamento`;
  const failed = visible.filter((item) => item.status === "failed").length;
  const completed = visible.length - failed;
  if (!failed) return "Importações concluídas";
  if (!completed) return `${plural(failed, "importação", "importações")} com falha`;
  return `${plural(completed, "concluída", "concluídas")}, ${failed} com falha`;
};

const statusText = (item: DocumentImport) => {
  if (item.status === "uploading") return "Enviando arquivo…";
  if (item.status === "queued") return "Na fila";
  if (item.status === "processing") {
    if (item.phase === "validating") return "Validando arquivo…";
    if (item.phase === "extracting") return "Extraindo conteúdo…";
    return "Preparando documento…";
  }
  if (item.status === "finalizing") return "Finalizando…";
  if (item.status === "failed")
    return failureMessages[item.errorCode ?? ""] ?? "Não foi possível importar.";
  if (item.status === "canceled") return "Importação cancelada";
  return item.warnings.length ? "Concluído com avisos" : "Concluído";
};

/** Why "Tentar de novo" was refused: it shares the limits of a new import. */
const retryErrorMessages = {
  IMPORT_RATE_LIMITED: "Muitas importações em pouco tempo. Aguarde alguns minutos.",
  IMPORT_RETRIES_EXHAUSTED:
    "Esta importação já foi repetida várias vezes. Envie o arquivo de novo.",
  TOO_MANY_IMPORTS: "Aguarde uma importação em andamento terminar.",
};

/**
 * "Tentar de novo" holds still while the request runs: the icon turns into the spinner and the
 * button stops taking clicks, so a double click cannot send a second retry that the first one
 * has already made pointless (and report it as a failure).
 */
const RetryImportButton = ({
  importId,
  onRetried,
}: {
  importId: string;
  onRetried: () => Promise<unknown>;
}) => {
  const [pending, setPending] = useState(false);
  const retry = async () => {
    if (pending) return;
    setPending(true);
    try {
      await retryDocumentImport(importId);
      await onRetried();
    } catch (error) {
      toast.error(
        getApiErrorMessage(error, "Não foi possível repetir esta importação.", retryErrorMessages),
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <Button
      aria-busy={pending}
      disabled={pending}
      onClick={() => void retry()}
      className="mt-2"
      size="xs"
      variant="outline"
    >
      {pending ? (
        // The icon's size, so the button does not widen while it waits.
        <Spinner aria-hidden="true" className="size-3" role="presentation" />
      ) : (
        <ArrowClockwiseIcon />
      )}
      Tentar de novo
    </Button>
  );
};

export const DocumentImportTray = ({
  imports,
  storage,
  uploadProgress,
  userId,
}: {
  imports: DocumentImport[];
  storage?: StorageUsage;
  uploadProgress: Record<string, number>;
  userId: string;
}) => {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(true);
  const [hiddenThroughImportId, setHiddenThroughImportId] = useState<string | null>(null);
  const [completedDismissedAt, setCompletedDismissedAt] = useState(() => {
    const stored = Number(localStorage.getItem(completedDismissedAtStorageKey(userId)));
    return Number.isFinite(stored) && stored > 0 ? stored : 0;
  });
  const visible = getVisibleDocumentImports(imports, completedDismissedAt);
  const latestImportId = visible[0]?.id;
  if (!visible.length || latestImportId === hiddenThroughImportId) return null;
  const active = visible.filter(isDocumentImportActive).length;
  const dismissCompleted = () => {
    const dismissedAt = Date.now();
    localStorage.setItem(completedDismissedAtStorageKey(userId), String(dismissedAt));
    setCompletedDismissedAt(dismissedAt);
  };
  return (
    <section className="fixed right-4 bottom-4 z-50 w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-[var(--radius-overlay)] border bg-popover shadow-[var(--shadow-float)]">
      <header className="flex h-12 items-center gap-2 border-b px-4">
        <p className="min-w-0 flex-1 font-medium">{trayTitle(visible, active)}</p>
        <Button
          aria-label={open ? "Recolher" : "Expandir"}
          onClick={() => setOpen(!open)}
          size="icon-sm"
          variant="ghost"
        >
          <ChevronDownIcon className={open ? "" : "rotate-180"} />
        </Button>
        <Button
          aria-label="Fechar"
          onClick={() => {
            if (!latestImportId) return;
            if (active) setHiddenThroughImportId(latestImportId);
            else dismissCompleted();
          }}
          size="icon-sm"
          variant="ghost"
        >
          <XIcon />
        </Button>
      </header>
      {open && (
        <>
          <div className="lazuli-thin-scrollbar max-h-64 overflow-y-auto p-2">
            {visible.map((item) => {
              const total = item.progressTotal ?? 0;
              const value =
                item.status === "uploading"
                  ? uploadProgress[item.id]
                  : total
                    ? ((item.progressCurrent ?? 0) / total) * 100
                    : undefined;
              const canOpen = item.status === "completed" && Boolean(item.resultDocumentId);
              const openDocument = () => {
                if (!item.resultDocumentId) return;
                void navigate(`/documents/${item.projectId}/document/${item.resultDocumentId}`);
              };
              return (
                <div
                  aria-label={canOpen ? `Abrir ${item.originalName}` : undefined}
                  className={cn(
                    "group flex gap-3 rounded-lg px-2 py-2.5",
                    canOpen &&
                      "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                  )}
                  key={item.id}
                  onClick={canOpen ? openDocument : undefined}
                  onKeyDown={
                    canOpen
                      ? (event) => {
                          if (event.key !== "Enter" && event.key !== " ") return;
                          event.preventDefault();
                          openDocument();
                        }
                      : undefined
                  }
                  role={canOpen ? "link" : undefined}
                  tabIndex={canOpen ? 0 : undefined}
                >
                  <DocumentDomainIcon className="mt-0.5 size-[1.125rem] shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <OverflowTooltip side="top" text={item.originalName}>
                      {(ref) => (
                        <p
                          className={cn(
                            "truncate text-[0.9375rem] font-medium underline-offset-4",
                            canOpen && "group-hover:underline",
                          )}
                          ref={ref as React.RefObject<HTMLParagraphElement>}
                        >
                          {item.originalName}
                        </p>
                      )}
                    </OverflowTooltip>
                    <p
                      className={cn(
                        "text-xs",
                        item.status === "failed" ? "text-destructive" : "text-muted-foreground",
                      )}
                    >
                      {statusText(item)}
                    </p>
                    {item.status === "failed" &&
                      (item.canRetry ? (
                        <RetryImportButton
                          importId={item.id}
                          onRetried={() =>
                            client.invalidateQueries({ queryKey: documentImportListKey })
                          }
                        />
                      ) : (
                        // Retries used up, or the kept file expired: only a new upload helps.
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          Envie o arquivo outra vez para tentar de novo.
                        </p>
                      ))}
                    {item.warnings.length > 0 && (
                      <p className="mt-1 line-clamp-2 text-xs text-warning">
                        {item.warnings[0]}
                        {item.warnings.length > 1 ? ` (+${item.warnings.length - 1})` : ""}
                      </p>
                    )}
                    {!["completed", "failed"].includes(item.status) && (
                      <Progress className="mt-2 h-1" value={value} />
                    )}
                  </div>
                  {item.status === "completed" ? (
                    // The app's "done" mark: the same filled seal as a correct answer.
                    <span
                      aria-label="Concluído"
                      className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-success text-success-foreground"
                      role="img"
                    >
                      <CheckIcon aria-hidden="true" className="size-3" strokeWidth={2.4} />
                    </span>
                  ) : item.status === "failed" ? (
                    // The same seal as "done", in the danger color: the row failed.
                    <span
                      aria-label="Falhou"
                      className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-destructive text-destructive-foreground"
                      role="img"
                    >
                      <XIcon aria-hidden="true" className="size-3" strokeWidth={2.4} />
                    </span>
                  ) : !["failed", "canceled"].includes(item.status) ? (
                    <Button
                      aria-label={`Cancelar ${item.originalName}`}
                      onClick={() => {
                        abortDocumentImportUpload(item.id);
                        void cancelDocumentImport(item.id)
                          .then(() => client.invalidateQueries({ queryKey: documentImportListKey }))
                          .catch(() => toast.error("Não foi possível cancelar esta importação."));
                      }}
                      size="icon-sm"
                      variant="ghost"
                    >
                      <XIcon />
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
          {storage && (
            <p className="shrink-0 border-t px-4 py-2.5 text-xs text-muted-foreground">
              {Math.round(storage.usedBytes / 1024 / 1024)} MB de{" "}
              {Math.round(storage.limitBytes / 1024 / 1024)} MB usados
            </p>
          )}
        </>
      )}
    </section>
  );
};
