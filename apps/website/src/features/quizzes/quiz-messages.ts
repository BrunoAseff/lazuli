import { IMAGE_MAX_BYTES, QUIZ_IMPORT_MAX_BYTES, QUIZ_IMPORT_MAX_ROWS } from "@lazuli/shared";

import { getApiErrorMessage } from "@/lib/api-client.ts";

const megabytes = (bytes: number) => bytes / (1024 * 1024);

/** What each server refusal means for the person, as the flashcards say theirs. */
const messages: Record<string, string> = {
  QUIZ_QUESTION_LIMIT_REACHED:
    "Sua conta atingiu o limite de questões. Exclua questões que não usa mais.",
  PROJECT_NOT_FOUND: "O projeto escolhido não está mais disponível.",
  COLLECTION_NOT_FOUND: "Esta coleção não está mais disponível.",
  QUESTION_NOT_FOUND: "Esta questão não está mais disponível.",
  ATTEMPT_NOT_FOUND: "Esta tentativa não está mais disponível.",
  ATTEMPT_NOT_ACTIVE: "Esta tentativa já foi encerrada.",
  ACTIVE_ATTEMPT_EXISTS: "Já existe uma tentativa em andamento nesta coleção.",
  EMPTY_QUIZ: "Crie ao menos uma questão antes de iniciar.",
  INCOMPLETE_ATTEMPT: "Responda todas as questões antes de concluir.",
  QUIZ_TOO_LARGE: "Este quiz deve ter no máximo 200 questões por tentativa.",
  INVALID_QUIZ: "Revise as questões e alternativas antes de iniciar.",
  INVALID_ASSETS: "Uma das imagens não está mais disponível.",
  STORAGE_LIMIT_REACHED: "Seu limite de armazenamento foi atingido.",
  PLAN_STORAGE_LIMIT_REACHED: "Seu limite de armazenamento foi atingido.",
  IMAGE_TOO_LARGE: `A imagem deve ter no máximo ${megabytes(IMAGE_MAX_BYTES)} MB.`,
  QUIZ_IMPORT_INVALID_FILE: "Use um arquivo CSV, TSV, TXT ou JSON válido em UTF-8.",
  QUIZ_IMPORT_TOO_LARGE: `O arquivo deve ter no máximo ${megabytes(QUIZ_IMPORT_MAX_BYTES)} MB.`,
  QUIZ_IMPORT_TOO_MANY_ROWS: `Importe no máximo ${QUIZ_IMPORT_MAX_ROWS.toLocaleString("pt-BR")} questões por vez.`,
  QUIZ_IMPORT_NO_VALID_ROWS: "Nenhuma questão com alternativas e resposta correta foi encontrada.",
  QUIZ_IMPORT_CONFLICT: "Não foi possível concluir esta importação. Tente novamente.",
  RATE_LIMITED: "Muitas alterações foram feitas em pouco tempo. Aguarde e tente novamente.",
};

export const getQuizCollectionErrorMessage = (
  error: unknown,
  fallback: string,
  overrides: Record<string, string> = {},
) => getApiErrorMessage(error, fallback, { ...messages, ...overrides });

/** An import is refused whole when it does not fit: a smaller one may still go in. */
export const quizImportMessages = {
  QUIZ_QUESTION_LIMIT_REACHED:
    "Esta importação passa do limite de questões da conta. Importe menos questões ou exclua as que não usa mais.",
};
