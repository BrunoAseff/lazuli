import {
  QUIZ_IMPORT_TEXT_MAX_LENGTH,
  QUIZ_OPTION_MAX_LENGTH,
  type QuizImportPreview,
  type QuizImportRow,
} from "@lazuli/shared";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FileSpreadsheetIcon,
  XIcon,
} from "@/components/icons.tsx";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button.tsx";
import { FileDropzone } from "@/components/file-dropzone.tsx";
import { Input } from "@/components/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import {
  Dialog,
  DialogCancelButton,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { OverflowTooltip } from "@/components/overflow-tooltip.tsx";
import { useImportQuizQuestions, usePreviewQuizImport } from "../api/quiz-queries.ts";
import { getQuizCollectionErrorMessage, quizImportMessages } from "../quiz-messages.ts";

const PREVIEW_PAGE_SIZE = 10;
const LETTERS = "ABCDEF";

/** What keeps a reviewed question from being imported, or null when it can go in. */
export const quizImportRowProblem = (row: QuizImportRow) => {
  if (!row.question.trim()) return "Informe a pergunta.";
  if (row.options.some((option) => !option.trim())) return "Preencha todas as alternativas.";
  const normalized = row.options.map((option) => option.trim().toLocaleLowerCase("pt-BR"));
  if (new Set(normalized).size !== normalized.length)
    return "As alternativas devem ser diferentes.";
  if (!row.options[row.correctIndex]) return "Escolha a alternativa correta.";
  return null;
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const QuizImportDialog = ({
  collectionId,
  onOpenChange,
  open,
}: {
  collectionId: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<QuizImportPreview | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const previewImport = usePreviewQuizImport(collectionId);
  const importQuestions = useImportQuizQuestions(collectionId);

  const reset = () => {
    setFile(null);
    setPreview(null);
    setPreviewPage(1);
  };

  const choose = async (next: File) => {
    reset();
    setFile(next);
    try {
      setPreview(await previewImport.mutateAsync(next));
    } catch (error) {
      setFile(null);
      toast.error(
        getQuizCollectionErrorMessage(error, "Não foi possível interpretar este arquivo."),
      );
    }
  };

  const resetAndClose = () => {
    reset();
    onOpenChange(false);
  };

  const close = () => {
    if (previewImport.isPending || importQuestions.isPending) return;
    resetAndClose();
  };

  const problems = preview?.rows.map(quizImportRowProblem) ?? [];
  const invalidRows = problems.filter(Boolean).length;

  const submit = async () => {
    if (!preview?.rows.length || invalidRows) return;
    try {
      const result = await importQuestions.mutateAsync({
        questions: preview.rows.map((row) => ({
          id: crypto.randomUUID(),
          question: row.question.trim(),
          options: row.options.map((option) => option.trim()),
          correctIndex: row.correctIndex,
        })),
      });
      toast.success(`${plural(result.imported, "questão importada", "questões importadas")}.`);
      resetAndClose();
    } catch (error) {
      toast.error(
        getQuizCollectionErrorMessage(
          error,
          "Não foi possível importar as questões.",
          quizImportMessages,
        ),
      );
    }
  };

  const updateRow = (index: number, change: (row: QuizImportRow) => QuizImportRow) =>
    setPreview((current) =>
      current
        ? {
            ...current,
            rows: current.rows.map((row, rowIndex) => (rowIndex === index ? change(row) : row)),
          }
        : current,
    );

  // A question the file recognized wrongly can be left out instead of being edited into shape.
  const removeRow = (index: number) =>
    setPreview((current) => {
      if (!current) return current;
      const rows = current.rows.filter((_, rowIndex) => rowIndex !== index);
      setPreviewPage((page) =>
        Math.min(page, Math.max(1, Math.ceil(rows.length / PREVIEW_PAGE_SIZE))),
      );
      return { ...current, rows };
    });

  const previewPages = preview ? Math.ceil(preview.rows.length / PREVIEW_PAGE_SIZE) : 0;
  const offset = (previewPage - 1) * PREVIEW_PAGE_SIZE;
  const visibleRows = preview?.rows.slice(offset, offset + PREVIEW_PAGE_SIZE) ?? [];

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-h-[calc(100vh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="px-6 py-5">
          <DialogTitle>Importar questões</DialogTitle>
          <DialogDescription>
            Revise as questões reconhecidas antes de adicioná-las à coleção.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto px-6 py-6 lazuli-thin-scrollbar">
          {!preview ? (
            <div className="grid gap-4">
              <FileDropzone
                accept=".csv,.tsv,.txt,.json,text/csv,text/tab-separated-values,text/plain,application/json"
                disabled={previewImport.isPending}
                busy={previewImport.isPending}
                buttonLabel="Escolher arquivo"
                onFiles={(files) => {
                  if (files[0]) void choose(files[0]);
                }}
                description="CSV ou TSV: pergunta, de 2 a 6 alternativas e a correta (letra, número ou texto). TXT: uma questão por bloco, com alternativas A) a F) e uma linha “Resposta: B”. JSON: lista de questões."
                hint="UTF-8 · até 2 MB · máximo de 1.000 questões"
              />
              <details className="rounded-lg border px-4 py-3 text-sm">
                <summary className="cursor-pointer font-medium">Ver exemplos de arquivo</summary>
                <div className="mt-3 grid gap-3 text-xs text-muted-foreground">
                  <div>
                    <p className="mb-1 font-medium text-foreground">CSV</p>
                    <pre className="overflow-x-auto rounded-md bg-muted p-3">
                      {`Pergunta,A,B,C,D,Correta\nQual é a capital da França?,Londres,Paris,Roma,Madri,B`}
                    </pre>
                  </div>
                  <div>
                    <p className="mb-1 font-medium text-foreground">TXT</p>
                    <pre className="overflow-x-auto rounded-md bg-muted p-3">
                      {`Qual é a capital da França?\nA) Londres\nB) Paris\nC) Roma\nResposta: B`}
                    </pre>
                  </div>
                  <div>
                    <p className="mb-1 font-medium text-foreground">JSON</p>
                    <pre className="overflow-x-auto rounded-md bg-muted p-3">
                      {`[{ "question": "Qual é a capital da França?",\n   "options": ["Londres", "Paris", "Roma"],\n   "answer": "B" }]`}
                    </pre>
                  </div>
                </div>
              </details>
            </div>
          ) : (
            <div>
              <div className="mb-5 flex items-center gap-3 rounded-lg border p-3">
                <FileSpreadsheetIcon className="size-5 shrink-0 text-muted-foreground" />
                <OverflowTooltip text={file?.name ?? "Arquivo"}>
                  {(ref) => (
                    <span className="min-w-0 flex-1 truncate" ref={ref}>
                      {file?.name}
                    </span>
                  )}
                </OverflowTooltip>
                <Button
                  aria-label="Escolher outro arquivo"
                  onClick={reset}
                  size="icon-sm"
                  variant="ghost"
                >
                  <XIcon />
                </Button>
              </div>
              <div className="mb-3 flex items-center justify-between gap-4">
                <p className="text-sm font-medium">
                  {plural(preview.rows.length, "questão encontrada", "questões encontradas")}
                </p>
                {preview.skippedRows > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {preview.skippedRows === 1
                      ? "1 questão incompleta ignorada"
                      : `${preview.skippedRows} questões incompletas ignoradas`}
                  </p>
                )}
              </div>
              {preview.rows.length === 0 ? (
                <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
                  Nenhuma questão para importar. Escolha outro arquivo ou cancele.
                </p>
              ) : (
                <ol className="grid gap-3">
                  {visibleRows.map((row, index) => {
                    const rowIndex = offset + index;
                    const problem = problems[rowIndex];
                    return (
                      <li className="rounded-lg border p-3" key={rowIndex}>
                        <div className="flex items-start gap-2">
                          <Textarea
                            aria-invalid={!row.question.trim()}
                            aria-label={`Pergunta da questão ${rowIndex + 1}`}
                            className="min-h-16 flex-1"
                            maxLength={QUIZ_IMPORT_TEXT_MAX_LENGTH}
                            onChange={(event) =>
                              updateRow(rowIndex, (current) => ({
                                ...current,
                                question: event.target.value,
                              }))
                            }
                            value={row.question}
                          />
                          <Button
                            aria-label={`Remover a questão ${rowIndex + 1} da importação`}
                            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            onClick={() => removeRow(rowIndex)}
                            size="icon-sm"
                            type="button"
                            variant="ghost"
                          >
                            <XIcon />
                          </Button>
                        </div>
                        <RadioGroup
                          aria-label={`Alternativa correta da questão ${rowIndex + 1}`}
                          className="mt-3 gap-1.5"
                          onValueChange={(value) =>
                            updateRow(rowIndex, (current) => ({
                              ...current,
                              correctIndex: Number(value),
                            }))
                          }
                          value={String(row.correctIndex)}
                        >
                          {row.options.map((option, optionIndex) => (
                            <div className="flex items-center gap-2.5" key={optionIndex}>
                              <RadioGroupItem
                                aria-label={`Marcar a alternativa ${LETTERS[optionIndex]} como correta`}
                                value={String(optionIndex)}
                              />
                              <span className="w-4 text-xs text-muted-foreground">
                                {LETTERS[optionIndex]}
                              </span>
                              <Input
                                aria-invalid={!option.trim()}
                                aria-label={`Alternativa ${LETTERS[optionIndex]} da questão ${rowIndex + 1}`}
                                className="h-8 flex-1"
                                maxLength={QUIZ_OPTION_MAX_LENGTH}
                                onChange={(event) =>
                                  updateRow(rowIndex, (current) => ({
                                    ...current,
                                    options: current.options.map((text, position) =>
                                      position === optionIndex ? event.target.value : text,
                                    ),
                                  }))
                                }
                                value={option}
                              />
                            </div>
                          ))}
                        </RadioGroup>
                        {problem && <p className="mt-2 text-xs text-destructive">{problem}</p>}
                      </li>
                    );
                  })}
                </ol>
              )}
              <div className="mt-3 flex min-h-8 items-center justify-between gap-4">
                <p className="text-xs text-muted-foreground">
                  {invalidRows > 0
                    ? `${plural(invalidRows, "questão precisa", "questões precisam")} de revisão.`
                    : null}
                </p>
                {previewPages > 1 && (
                  <div className="flex shrink-0 items-center gap-2 text-xs">
                    <Button
                      aria-label="Página anterior"
                      disabled={previewPage === 1}
                      onClick={() => setPreviewPage((current) => current - 1)}
                      size="icon-sm"
                      variant="outline"
                    >
                      <ChevronLeftIcon />
                    </Button>
                    <span>
                      {previewPage} de {previewPages}
                    </span>
                    <Button
                      aria-label="Próxima página"
                      disabled={previewPage === previewPages}
                      onClick={() => setPreviewPage((current) => current + 1)}
                      size="icon-sm"
                      variant="outline"
                    >
                      <ChevronRightIcon />
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="mx-0 mb-0 px-6 py-4">
          <DialogCancelButton
            disabled={previewImport.isPending || importQuestions.isPending}
            onClick={close}
          >
            Cancelar
          </DialogCancelButton>
          <Button
            pending={importQuestions.isPending}
            disabled={!preview?.rows.length || invalidRows > 0 || importQuestions.isPending}
            onClick={() => void submit()}
          >
            {preview?.rows.length
              ? `Importar ${plural(preview.rows.length, "questão", "questões")}`
              : "Importar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
