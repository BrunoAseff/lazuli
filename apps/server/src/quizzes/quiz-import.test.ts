import { QUIZ_IMPORT_MAX_BYTES, QUIZ_IMPORT_MAX_ROWS } from "@lazuli/shared";
import { describe, expect, it } from "vitest";

import { parseQuizImport, QuizImportError, resolveCorrect } from "./quiz-import.ts";

const expectImportError = (run: () => unknown, code: QuizImportError["code"]) => {
  try {
    run();
    throw new Error("Expected the import to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(QuizImportError);
    expect((error as QuizImportError).code).toBe(code);
  }
};

const parse = (name: string, text: string) => parseQuizImport(name, Buffer.from(text));

describe("quiz import parser", () => {
  it("reads CSV with headers, letters for the answer and blank alternatives", () => {
    const result = parse(
      "quiz.csv",
      [
        "Pergunta,A,B,C,D,Correta",
        '"Capital da França, na Europa?",Londres,Paris,Roma,,B',
        "Quanto é 2 + 2?,3,4,,,2",
      ].join("\n"),
    );
    expect(result.format).toBe("csv");
    expect(result.rows).toEqual([
      {
        question: "Capital da França, na Europa?",
        options: ["Londres", "Paris", "Roma"],
        correctIndex: 1,
      },
      { question: "Quanto é 2 + 2?", options: ["3", "4"], correctIndex: 1 },
    ]);
  });

  it("reads headers with accents and the answer as the text of an alternative", () => {
    const result = parse(
      "quiz.csv",
      "Questão;Alternativa A;Alternativa B;Alternativa C;Resposta correta\nCor do céu?;Verde;Azul;Roxo;azul",
    );
    expect(result.rows).toEqual([
      { question: "Cor do céu?", options: ["Verde", "Azul", "Roxo"], correctIndex: 1 },
    ]);
  });

  it("reads TSV without a header: question, alternatives, answer last", () => {
    const result = parse(
      "quiz.tsv",
      "Maior planeta?\tTerra\tJúpiter\tMarte\tB\nSem resposta\tA\tB\t",
    );
    expect(result.rows).toEqual([
      { question: "Maior planeta?", options: ["Terra", "Júpiter", "Marte"], correctIndex: 1 },
    ]);
    expect(result.skippedRows).toBe(1);
  });

  it("reads the Aiken format and the ways the right alternative is marked by hand", () => {
    const result = parse(
      "quiz.txt",
      [
        "Qual é a capital da França?",
        "A) Londres",
        "B) Paris",
        "C) Roma",
        "ANSWER: B",
        "",
        "Quem escreveu Dom Casmurro?",
        "a. José de Alencar",
        "*b. Machado de Assis",
        "",
        "Qual é o símbolo do ouro?",
        "- [ ] Ag",
        "- [x] Au",
        "",
        "Primeiro elemento da tabela?",
        "A) Hélio",
        "B) Hidrogênio (correta)",
      ].join("\n"),
    );
    expect(result.format).toBe("txt");
    expect(result.rows.map(({ correctIndex, options }) => options[correctIndex])).toEqual([
      "Paris",
      "Machado de Assis",
      "Au",
      "Hidrogênio",
    ]);
  });

  it("reads JSON in its accepted shapes", () => {
    const result = parse(
      "quiz.json",
      JSON.stringify({
        questions: [
          { question: "1 + 1?", options: ["1", "2"], correctIndex: 1 },
          { pergunta: "Cor do sol?", alternativas: ["Amarelo", "Azul"], resposta: "A" },
          {
            question: "Maior oceano?",
            options: [{ text: "Atlântico" }, { text: "Pacífico", correct: true }],
          },
          { question: "Sem alternativas", options: [] },
        ],
      }),
    );
    expect(result.rows.map(({ correctIndex, options }) => options[correctIndex])).toEqual([
      "2",
      "Amarelo",
      "Pacífico",
    ]);
    expect(result.skippedRows).toBe(1);
  });

  it("skips questions with repeated alternatives or more than six", () => {
    const result = parse(
      "quiz.json",
      JSON.stringify([
        { question: "Igual?", options: ["Sim", " sim "], correctIndex: 0 },
        { question: "Muitas?", options: ["1", "2", "3", "4", "5", "6", "7"], correctIndex: 0 },
        { question: "Válida?", options: ["Sim", "Não"], correctIndex: 0 },
      ]),
    );
    expect(result.rows).toHaveLength(1);
    expect(result.skippedRows).toBe(2);
  });

  it("names the alternative by letter, position or text", () => {
    const options = ["Um", "Dois", "Três"];
    expect(resolveCorrect("c", options)).toBe(2);
    expect(resolveCorrect("(B)", options)).toBe(1);
    expect(resolveCorrect("1", options)).toBe(0);
    expect(resolveCorrect("dois", options)).toBe(1);
    expect(resolveCorrect("Quatro", options)).toBeNull();
  });

  it("refuses files it cannot read", () => {
    expectImportError(() => parse("quiz.pdf", "x"), "INVALID_FILE");
    expectImportError(() => parse("quiz.json", "{"), "INVALID_FILE");
    expectImportError(() => parseQuizImport("quiz.csv", Buffer.from([0xff, 0xfe])), "INVALID_FILE");
    expectImportError(() => parse("quiz.txt", "Só uma pergunta"), "NO_VALID_ROWS");
    expectImportError(
      () => parseQuizImport("quiz.csv", Buffer.alloc(QUIZ_IMPORT_MAX_BYTES + 1, "a")),
      "TOO_LARGE",
    );
    const many = Array.from(
      { length: QUIZ_IMPORT_MAX_ROWS + 1 },
      (_, index) => `P${index}?,A,B,A`,
    ).join("\n");
    expectImportError(() => parse("quiz.csv", many), "TOO_MANY_ROWS");
  });
});
