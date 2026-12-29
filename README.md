<div align="center">

<img src="apps/website/public/favicon.svg" alt="" width="56" height="56" />

# Lazúli

**Plataforma de estudo com retenção ativa.**<br />
Importe seus materiais, gere flashcards e quizzes com IA e revise cada assunto no dia certo.

[Funcionalidades](#funcionalidades) ·
[Arquitetura](#arquitetura) ·
[Desenvolvimento](#desenvolvimento-local) ·
[Produção](#produção)

</div>

![Página inicial do Lazúli](docs/screenshots/landing.webp)

## Sumário

- [Visão geral](#visão-geral)
- [Funcionalidades](#funcionalidades)
  - [Projetos e documentos](#projetos-e-documentos)
  - [Importação de arquivos](#importação-de-arquivos)
  - [Geração com IA](#geração-com-ia)
  - [Flashcards com repetição espaçada](#flashcards-com-repetição-espaçada)
  - [Quizzes](#quizzes)
  - [Fontes e rastreabilidade](#fontes-e-rastreabilidade)
  - [Sua pedra: progresso e meta diária](#sua-pedra-progresso-e-meta-diária)
  - [Estatísticas](#estatísticas)
  - [Agentes de IA (MCP)](#agentes-de-ia-mcp)
  - [Conta, planos e privacidade](#conta-planos-e-privacidade)
  - [Temas e telas pequenas](#temas-e-telas-pequenas)
- [Arquitetura](#arquitetura)
  - [Serviços](#serviços)
  - [Processos em segundo plano](#processos-em-segundo-plano)
  - [Stack](#stack)
  - [Estrutura do repositório](#estrutura-do-repositório)
- [Desenvolvimento local](#desenvolvimento-local)
- [Variáveis de ambiente](#variáveis-de-ambiente)
- [Scripts](#scripts)
- [Qualidade](#qualidade)
- [Produção](#produção)
- [Segurança e privacidade](#segurança-e-privacidade)
- [Documentação complementar](#documentação-complementar)

## Visão geral

O Lazúli transforma material de estudo em prática que se recupera da memória, não em mais material
acumulado. O ciclo é sempre o mesmo:

1. **Reunir** o que se estuda em projetos: documentos escritos no editor ou importados de PDF, DOCX,
   Markdown e texto.
2. **Transformar** esse conteúdo em flashcards e questões, à mão ou com IA, sempre com a origem
   ligada ao trecho exato do documento.
3. **Praticar** no momento certo: o agendamento usa FSRS, e cada revisão ajusta o próximo intervalo
   de cada flashcard.
4. **Acompanhar** o domínio de cada assunto pela pedra, que é lapidada conforme os itens são
   dominados, por uma meta diária e por estatísticas por período.

A interface é em português do Brasil, com tema claro e escuro e layout responsivo.

<p align="center">
  <img src="docs/screenshots/dashboard.webp" alt="Início: próximo estudo, pedra e meta do dia, e documentos recentes" />
</p>

O **Início** mostra o que revisar agora, o progresso da pedra e da meta do dia, e os documentos e
coleções abertos por último.

## Funcionalidades

### Projetos e documentos

- Projetos com capa ilustrada, pastas e documentos organizados em árvore, com arrastar e soltar.
- Editor de blocos (BlockNote): títulos, listas, citações, tabelas, imagens, código e blocos
  recolhíveis, com salvamento automático e controle de revisão contra edições concorrentes.
- Barra de formatação com ações de estudo: criar um flashcard ou uma questão a partir da seleção,
  conectar o trecho a um material que já existe e gerar materiais com IA.
- Exportação de documentos em Markdown.
- Busca global (`Ctrl K`) por projetos, documentos, coleções, flashcards e questões, além de
  favoritos e itens recentes na barra lateral.

![Editor de documentos com a árvore do projeto](docs/screenshots/document.webp)

### Importação de arquivos

- Formatos aceitos: **PDF**, **DOCX**, **Markdown** e **texto puro**, até 25 MB (5 MB para texto).
- A conversão roda numa _worker thread_ isolada e gera blocos editáveis, com títulos, listas,
  tabelas e imagens.
- As imagens dos PDFs são extraídas e regravadas no formato mais leve para cada uma: JPEG para fotos
  e PNG para diagramas e imagens com transparência.
- A fila de importação acompanha o progresso (enviado, convertendo, finalizando) e permite cancelar
  e tentar de novo.
- Flashcards também podem ser importados em lote de arquivos **CSV**, **TSV** ou **TXT**.

### Geração com IA

- **Gerar materiais com IA** a partir de até cinco documentos do projeto, de um trecho selecionado
  ou de uma imagem do documento.
- Escolha do tipo (flashcards ou questões), da quantidade (1 a 10, com uma sugestão baseada no
  tamanho do texto), da coleção de destino e de uma orientação opcional para a IA.
- Toda geração produz **propostas**: a pessoa revisa, edita ou descarta cada item antes de salvar.
- **Refinar com IA** melhora um flashcard ou questão existente: a versão sugerida só substitui a
  atual quando a pessoa aplica.
- A geração continua no servidor mesmo que a pessoa saia da página. O custo é cobrado em créditos,
  com reserva antes da chamada e acerto ao concluir.

![Diálogo de geração de materiais com IA](docs/screenshots/ai-dialog.webp)

### Flashcards com repetição espaçada

- Coleções de flashcards com pergunta e resposta em texto rico, organizadas por projeto, com busca,
  filtros por situação, seleção em lote, mover, arquivar e excluir.
- Agendamento com **FSRS** (`ts-fsrs`): cada avaliação (Repetir, Difícil, Bom, Fácil) mostra o
  próximo intervalo antes da escolha.
- Sessões de prática de 10, 20 ou 50 cartões, por coleção ou pelo projeto inteiro. A sessão fica
  salva e pode ser retomada depois.
- Atalhos de teclado durante a prática: `Espaço` mostra a resposta e `1` a `4` avaliam.

![Coleção de flashcards com o editor do item](docs/screenshots/collection.webp)

![Sessão de prática com as quatro avaliações e o próximo intervalo de cada uma](docs/screenshots/practice.webp)

### Quizzes

- Questões de múltipla escolha com 2 a 6 alternativas e exatamente uma correta, com imagens no
  enunciado.
- Tentativas com navegação entre questões. A correção aparece ao concluir, com o resultado por
  questão e o acesso à fonte de cada uma.
- Tentativas abandonadas podem ser retomadas ou descartadas.
- Importação de questões por arquivo, com revisão antes de salvar: CSV ou TSV (pergunta, 2 a 6
  alternativas e a correta por letra, número ou texto), TXT no formato Aiken (alternativas `A)` a
  `F)` e uma linha `Resposta: B`, ou a correta marcada com `*`) e JSON. Até 1.000 questões por vez.

![Quiz em andamento](docs/screenshots/quiz.webp)

### Fontes e rastreabilidade

- Cada flashcard ou questão pode ser conectado a um documento inteiro ou a um **trecho ancorado**
  nele.
- O trecho fica marcado no documento. A partir do material, "Ver no documento" abre o texto já
  rolado e destacado no ponto de origem, e o caminho de volta fica preservado.
- A lista de fontes mostra a prévia de cada trecho, e materiais gerados por IA já nascem ligados às
  passagens que os sustentam.

### Sua pedra: progresso e meta diária

- A pedra tem cinco níveis (**Bruta, Desbastada, Facetada, Lapidada e Polida**) que avançam com o
  número de itens dominados e nunca regridem.
- Um flashcard está dominado quando o agendamento o coloca a 21 dias ou mais. Uma questão está
  dominada quando é respondida corretamente em dois dias diferentes.
- **Meta diária** configurável: número de práticas por dia, o que conta (flashcards, quizzes ou
  ambos) e os dias de estudo da semana.
- O brilho da pedra reflete os dias estudados na última semana. Há também um calendário das
  últimas 12 semanas e o domínio por projeto.

![Sua pedra: nível, meta diária, calendário e domínio por projeto](docs/screenshots/stone.webp)

### Estatísticas

- Indicadores por período: dias de estudo, revisões, taxa de acerto e quizzes concluídos.
- Gráfico de prática por dia, semana ou mês, com comparação ao período anterior e alternância entre
  gráfico e tabela.
- Visões detalhadas: em flashcards, como cada um foi avaliado e quais estão com dificuldade; em
  quizzes, os acertos ao longo do tempo, as questões com mais erros e o histórico de tentativas.

![Estatísticas de estudo dos últimos 30 dias](docs/screenshots/statistics.webp)

### Agentes de IA (MCP)

- A API expõe um servidor [MCP](https://modelcontextprotocol.io) em `/mcp` (Streamable HTTP, sem
  estado), para assistentes como Claude, Cursor e VS Code criarem, editarem e excluírem projetos,
  coleções, flashcards e questões, e lerem ou ajustarem a meta diária.
- **Conectar por OAuth** (Claude, ChatGPT e outros apps com suporte): adicione `https://<api>/mcp` como
  conector personalizado. O app se registra sozinho (RFC 7591), abre a tela de autorização do
  Lazúli, onde a pessoa escolhe as permissões, e recebe tokens de 1 hora renovados por refresh token
  rotativo. Descoberta por `/.well-known/oauth-protected-resource` e
  `/.well-known/oauth-authorization-server`; PKCE S256 obrigatório.
- **Chaves de acesso** para clientes sem OAuth (`Authorization: Bearer lzl_mcp_...`), criadas em
  Configurações > Agentes de IA, com validade opcional.
- Cada conexão (app ou chave) tem permissões granulares por área (projetos, flashcards, quizzes,
  meta e progresso) e ação (ver, editar, excluir), e pode ser editada ou revogada a qualquer momento;
  as mudanças valem na próxima chamada.
- Exemplo com o Claude Code e uma chave:

  ```bash
  claude mcp add --transport http lazuli https://<api>/mcp --header "Authorization: Bearer lzl_mcp_..."
  ```

### Conta, planos e privacidade

- Cadastro por e-mail com verificação, ou com Google. Também há recuperação de senha, troca de
  e-mail e gerenciamento das sessões ativas.
- Planos **Básico** (gratuito), **Essencial** e **Especialista**, com assinatura via Stripe. Cada
  plano define o limite de projetos, o armazenamento e os créditos mensais de IA.

  | Plano        | Projetos  | Armazenamento | Créditos de IA/mês |
  | ------------ | --------- | ------------- | ------------------ |
  | Básico       | 5         | 500 MB        | 300                |
  | Essencial    | 20        | 5 GB          | 3.000              |
  | Especialista | ilimitado | 20 GB         | 10.000             |

- Painel de uso com armazenamento, projetos e extrato de créditos.
- **Exportação completa dos dados** em ZIP, gerada em segundo plano e entregue por link privado.
  A conta também pode ser excluída pela própria pessoa.
- Termos de Uso e Política de Privacidade versionados, com aceite registrado por versão.
- Analytics de produto apenas com consentimento explícito, que pode ser revogado nas configurações.

### Temas e telas pequenas

Tema claro e escuro (ou o do sistema), com a mesma hierarquia nos dois, e layout adaptado a
celulares: barra lateral recolhível, painéis em folha e alvos de toque maiores.

<table>
  <tr>
    <td width="72%"><img src="docs/screenshots/dashboard-dark.webp" alt="Início no tema escuro" /></td>
    <td width="28%"><img src="docs/screenshots/mobile.webp" alt="Início no celular" /></td>
  </tr>
</table>

> As capturas usam uma conta de demonstração com conteúdo de exemplo.

## Arquitetura

```mermaid
flowchart LR
  subgraph Cliente
    B[Navegador]
  end
  subgraph Cloudflare
    W[Worker com Static Assets<br/>SPA React]
  end
  subgraph Railway
    API[API Fastify<br/>+ workers internos]
    T[[Worker thread<br/>conversão de documentos]]
    DB[(PostgreSQL)]
    S3[(Bucket S3-compatible)]
  end
  B --> W
  B -->|HTTPS + cookies de sessão| API
  API --- T
  API --> DB
  API --> S3
  API -->|geração| OpenAI[OpenAI]
  API -->|assinaturas e webhooks| Stripe[Stripe]
  API -->|e-mails transacionais| Resend[Resend]
  API -->|eventos com consentimento| PostHog[PostHog]
  API -->|login social| Google[Google OAuth]
```

### Serviços

| Serviço           | Onde roda                         | Responsabilidade                                                                     |
| ----------------- | --------------------------------- | ------------------------------------------------------------------------------------ |
| **Website**       | Cloudflare Worker (Static Assets) | SPA React: landing, autenticação e toda a aplicação, com cabeçalhos HSTS e CSP.      |
| **API**           | Railway (imagem Docker, Node 22)  | Rotas HTTP, autenticação, regras de negócio, limites comerciais e os workers abaixo. |
| **PostgreSQL**    | Railway                           | Dados da aplicação, filas, extrato de créditos, auditoria e outbox de e-mails.       |
| **Armazenamento** | Bucket S3-compatible (Railway)    | Arquivos importados, imagens, capas e exportações de conta. Acesso sempre privado.   |
| **OpenAI**        | Externo                           | Geração e refinamento de flashcards e questões (via Vercel AI SDK).                  |
| **Stripe**        | Externo                           | Checkout, portal do cliente e webhooks de assinatura.                                |
| **Resend**        | Externo                           | Verificação de e-mail, recuperação de senha e e-mails do ciclo de vida da conta.     |
| **PostHog**       | Externo (opcional)                | Analytics de produto, só com consentimento.                                          |
| **Google OAuth**  | Externo (opcional)                | Login e vínculo de conta com Google.                                                 |

Em desenvolvimento, o `compose.yaml` sobe o PostgreSQL 17 e o MinIO, que fazem o papel do banco e
do bucket. As chamadas reais à IA ficam desligadas por padrão e são substituídas por um provedor
local de desenvolvimento.

### Processos em segundo plano

Os workers rodam no mesmo processo da API, com filas no PostgreSQL. São idempotentes e retomam o
trabalho depois de um reinício.

| Worker                          | Função                                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Importação de documentos        | Baixa o arquivo do bucket e converte PDF/DOCX/Markdown numa _worker thread_ isolada.                             |
| Geração de coleções com IA      | Processa gerações longas fora da requisição e grava as propostas para revisão.                                   |
| Reconciliação de créditos de IA | Libera reservas órfãs e mantém o saldo coerente com o extrato.                                                   |
| Exportação de conta             | Monta o ZIP com todos os dados da pessoa, envia ao bucket e avisa por e-mail.                                    |
| E-mails do ciclo de vida        | Entrega a outbox de e-mails transacionais com novas tentativas.                                                  |
| Manutenção comercial            | Renova os créditos mensais, concilia o armazenamento e as assinaturas e reprocessa webhooks pendentes do Stripe. |

### Stack

| Camada         | Tecnologias                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------- |
| Toolchain      | [Vite+](https://viteplus.dev) (Vite, Rolldown, Vitest, Oxlint, Oxfmt, tsdown), pnpm, TypeScript 5 |
| Frontend       | React 19, React Router, TanStack Query, Tailwind CSS 4, Radix UI, BlockNote, Motion, Recharts     |
| Backend        | Node 22, Fastify 5, Drizzle ORM, Better Auth, Zod 4, Pino                                         |
| Estudo         | `ts-fsrs` (agendamento), Vercel AI SDK com OpenAI                                                 |
| Documentos     | `pdfjs-dist`, Mammoth (DOCX), Sharp (imagens), `sanitize-html`, `@blocknote/server-util`          |
| Infraestrutura | Cloudflare Workers, Railway, PostgreSQL 17, S3/MinIO, Docker, Stripe, Resend, PostHog             |

### Estrutura do repositório

```text
lazuli/
├── apps/
│   ├── website/          # SPA React (Vite+): features/, components/, lib/
│   └── server/           # API Fastify: um diretório por domínio (projects, flashcards, quizzes,
│                         # ai, ai-credits, document-imports, stone, study-metrics, commercial…)
├── packages/
│   └── shared/           # Contratos Zod e regras compartilhadas entre cliente e servidor
├── docs/                 # Sistema de design, vistorias, runbooks e capturas de tela
├── tools/                # Desenvolvimento local, smoke test de produção e backup
├── Dockerfile            # Imagem da API (inclui migrations e a thread de conversão)
├── compose.yaml          # PostgreSQL e MinIO para desenvolvimento
└── wrangler.jsonc        # Publicação do website no Cloudflare
```

Os contratos de `packages/shared` validam as duas pontas: o servidor valida cada entrada com o
mesmo schema Zod que o cliente usa para tipar a resposta.

## Desenvolvimento local

**Pré-requisitos:** Node 22.12 ou superior, Docker e o CLI [`vp`](https://viteplus.dev/guide/).

1. Instale as dependências e copie a configuração local:

   ```bash
   vp install
   cp .env.example .env
   ```

2. Preencha no `.env` o que for usar. Para e-mails reais, troque `RESEND_API_KEY` pela sua chave.
   Sem ela, o restante funciona e os envios apenas falham no log.

3. Suba o PostgreSQL e o MinIO e aplique as migrations:

   ```bash
   vp run db:up
   ```

   ```bash
   vp run db:migrate
   ```

4. Inicie website e API juntos:

   ```bash
   vp run dev
   ```

| Endereço                 | O que é                              |
| ------------------------ | ------------------------------------ |
| `http://localhost:3000`  | Website                              |
| `http://localhost:3001`  | API (`GET /api/health`)              |
| `localhost:55432`        | PostgreSQL (`postgres` / `postgres`) |
| `http://localhost:59001` | Console do MinIO                     |

Também é possível executar cada processo separadamente com `vp run dev:website` e
`vp run dev:server`.

## Variáveis de ambiente

O arquivo [`.env.example`](.env.example) lista todas, com comentários. Resumo por grupo:

| Grupo         | Variáveis                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Website       | `WEBSITE_PORT`, `VITE_API_URL`, `VITE_ANALYTICS_ENABLED`, `VITE_POSTHOG_KEY`, `VITE_POSTHOG_HOST`                                         |
| Servidor      | `SERVER_HOST`, `SERVER_PORT` (ou `PORT`), `WEBSITE_URL`, `LOG_LEVEL`, `LOG_PRETTY`, `CLIENT_IP_HEADER`                                    |
| Banco         | `DATABASE_URL`                                                                                                                            |
| Autenticação  | `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                       |
| IA            | `AI_REAL_CALLS_ENABLED`, `AI_MODEL`, `AI_GENERATION_TIMEOUT_MS`, `OPENAI_API_KEY`                                                         |
| Planos        | `BILLING_ENABLED`, `COMMERCIAL_LIMITS_ENFORCED`, `BILLING_PAYMENT_GRACE_DAYS`, `STRIPE_*`                                                 |
| E-mail        | `RESEND_API_KEY`, `AUTH_EMAIL_FROM`                                                                                                       |
| Armazenamento | `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_CREATE_BUCKET_IF_MISSING` |
| Analytics     | `ANALYTICS_ENABLED`, `POSTHOG_API_KEY`, `POSTHOG_HOST`                                                                                    |

A configuração é validada com Zod na inicialização: a API não sobe com uma variável ausente ou
inválida.

## Scripts

| Comando                 | O que faz                                                  |
| ----------------------- | ---------------------------------------------------------- |
| `vp run dev`            | Website e API em modo de desenvolvimento                   |
| `vp run db:up`          | Sobe PostgreSQL e MinIO via Docker Compose                 |
| `vp run db:migrate`     | Aplica as migrations do Drizzle                            |
| `vp run db:generate`    | Gera uma migration a partir do schema                      |
| `vp run db:studio`      | Abre o Drizzle Studio                                      |
| `vp run ready`          | Formatação, lint, tipos, testes e build de todo o monorepo |
| `vp run docker:build`   | Constrói a imagem da API                                   |
| `vp run deploy:website` | Publica o website no Cloudflare                            |
| `vp run deploy:smoke`   | Smoke test contra a API e o website publicados             |
| `vp run db:backup`      | Backup manual do PostgreSQL com `pg_dump`                  |

Scripts administrativos da API (créditos, concessão de planos e reconciliação comercial) ficam em
[`apps/server/package.json`](apps/server/package.json), com prefixos `admin:` e `commercial:`.

## Qualidade

```bash
vp run ready
```

- **Formatação e lint:** Oxfmt e Oxlint, aplicados também no commit via lint-staged.
- **Tipos:** TypeScript estrito em todo o monorepo, com os contratos compartilhados em
  `packages/shared`.
- **Testes:** Vitest no cliente, no servidor e nos contratos. Cobrem regras de agendamento, limites
  comerciais, conversores de documentos, prompts e esquemas de IA, rotas e componentes.
- **Build da API:** verifica o bundle do servidor e o worker de conversão de documentos antes de
  gerar a imagem.

## Produção

O frontend é publicado como Cloudflare Worker com Static Assets. A API, seus workers internos, o
PostgreSQL e o bucket S3-compatible ficam no Railway. As configurações e os segredos de produção
não são versionados.

### API

O `Dockerfile` da raiz produz uma imagem Node 22 não privilegiada com a API, o executor de
migrations e a thread de conversão de documentos. Antes de publicar uma nova versão, execute as
migrations como comando separado:

```bash
node dist/migrate.mjs
```

O processo web inicia com `node dist/index.mjs`, escuta o `PORT` fornecido pelo Railway e encerra
corretamente ao receber `SIGTERM`. O health check público é `GET /api/health`.

### Frontend

- Diretório raiz: o repositório inteiro.
- Comando de build: `pnpm --filter website build`.
- Diretório de saída: `apps/website/dist`.
- Variável de build obrigatória: `VITE_API_URL=https://api.<domínio>`.

O arquivo `apps/website/public/_redirects` mantém as rotas do SPA funcionando em acessos diretos, e
`apps/website/public/_headers` define HSTS e a política de conteúdo.

### Smoke test

Após publicar API e frontend:

```bash
API_URL=https://api.<domínio> WEBSITE_URL=https://<domínio> vp run deploy:smoke
```

### Backup manual do PostgreSQL

Com `pg_dump` instalado e a URL privada ou pública do banco disponível:

```bash
DATABASE_URL='postgresql://...' BACKUP_DIRECTORY=./backups vp run db:backup
```

Os dumps são criados com permissões privadas e não devem ser commitados.

## Segurança e privacidade

- Sessões em cookies `HttpOnly`, verificação de e-mail obrigatória e limite de tentativas nas rotas
  de autenticação.
- Toda mutação exige origem confiável e passa por limites de taxa por pessoa.
- Cada consulta filtra pelo dono do recurso, e os arquivos ficam em bucket privado, servidos pela
  API após checagem de acesso.
- HTML importado é sanitizado. Redirecionamentos de retorno aceitam apenas caminhos da própria
  origem.
- Exportações CSV neutralizam fórmulas, contra injeção em planilhas.
- Analytics desligado por padrão e condicionado ao consentimento registrado.

## Documentação complementar

- [Sistema de design](docs/design-system.md) e o [plano de revisão](docs/design-system-review.md)
- [Vistorias de 20 de novembro de 2026](docs/vistorias-2026-11-20.md)
- [Documentos legais](docs/runbooks/legal-documents.md)
- [Retomada do Railway após o incidente de 21 de outubro de 2026](docs/runbooks/railway-security-incident-2026-10.md)
