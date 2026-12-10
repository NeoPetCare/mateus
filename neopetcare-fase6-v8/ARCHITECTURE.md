# Arquitetura do NeoPetCare

Guia para quem vai dar manutenção ou evoluir o código. Para instalar e usar no dia a dia, veja o [README](README.md).
Este documento descreve o código como ele está hoje (v6, novembro de 2026). Quando algo mudar, atualize a seção afetada na mesma entrega.

## 1. Visão em uma frase

Um site estático (HTML, CSS e JavaScript puro, sem etapa de build) conversa com uma API em Node.js sem framework, que guarda tudo em PostgreSQL. Não há fila, cache, Redis nem serviço externo além do servidor de e-mail (SMTP, opcional).

```
Visitante ──► navegador (html site/*.html + *.js)
                 │  fetch /api/...  (JSON, cookie sid)
                 ▼
          server.js (Node, node:http)  ──► notify.js ──► SMTP (e-mail, opcional)
                 │  pg (Pool)
                 ▼
          PostgreSQL  (schema em db/schema.sql, aplicado a cada boot)
```

## 2. Mapa do repositório

| Caminho | O que é | Quando você mexe nele |
| --- | --- | --- |
| `server.js` | API, regras de negócio, validação, sessões, mídia (fotos), arquivos estáticos e a inicialização. Um arquivo só, cerca de 1.350 linhas. | Quase toda mudança de comportamento. Veja a seção 4. |
| `config.js` | Checagens de configuração ao subir o servidor. Função pura: recebe o ambiente e devolve avisos. Não derruba o servidor. | Quando uma variável nova precisar de aviso. |
| `notify.js` | Envio de e-mails (nodemailer). Duas filas com teto por hora: avisos para a moderação e e-mails de conta. | Mudar texto, limites ou provedor de e-mail. |
| `db/schema.sql` | Todas as tabelas, índices e restrições. Idempotente: roda inteiro a cada boot. | Toda vez que um campo ou tabela muda. Veja a seção 6. |
| `scripts/create-admin.js` | Cria ou recupera a conta de administrador (`npm run create-admin`). | Raramente. |
| `html site/*.html` | Páginas: `index` (início), `sobre`, `contato`, `privacidade`, `conta`, `admin`, `moderacao`. | Mudança de conteúdo ou de estrutura da página. |
| `html site/script.js` | Lógica da página inicial: pets, formulários, WikiPet, depoimentos, doações, newsletter. | Mudança em qualquer formulário público. |
| `html site/admin.js` | Painel de moderação: uma seção por recurso, com renderizador próprio. | Mudança no painel. Veja a seção 7. |
| `html site/moderacao.js` | Página `/moderacao`: login de administrador, fila de pedidos de adoção e as ações aprovar, recusar (com motivo), concluir e reabrir. Usa `GET /api/admin/adoptions` e `PATCH /api/admin/adoptions/:id`. | Mudança no fluxo de moderação de adoção (seção 6.6). |
| `html site/conta.js` | Página Minha conta: cadastro, confirmação, Meus pedidos, troca de senha, exclusão. | Fluxos de conta. |
| `html site/contato.js`, `privacidade.js`, `pagina.js` | Formulário da página Contato (inclusive o assunto preenchido por `?assunto=parceria`); datas e textos da Política; menu do celular nas páginas internas. | Essas páginas. |
| `html site/contraste.js` | Botão "Alto contraste" do cabeçalho: liga e desliga `html[data-contraste="alto"]` e guarda a escolha em `localStorage` (chave `neopetcare-contraste`). Roda no `<head>`, sem `defer`, para não piscar. As cores do modo ficam no fim do `style.css`. | Cores ou comportamento do modo; novo botão que precise do modo. |
| `html site/common.js` | Utilitários compartilhados: `api()`, `h()` (montagem segura do DOM), diálogos acessíveis, formatação, redução de imagem. | Qualquer página que precise de um utilitário comum. |
| `html site/style.css`, `admin.css` | Estilos do site e do painel. | Visual. |
| `html site/vendor/qrcode.js` | Gerador de QR Code (MIT), carregado só na tela de doação. | Não mexer. |
| `tests/` | Testes automáticos. Veja a seção 9. | Sempre que mudar comportamento. |
| `package.json` | Scripts (`start`, `check`, `test`, `create-admin`) e dependências. | Ao adicionar dependência ou arquivo novo de verificação. |
| `.env.example` | Lista comentada de todas as variáveis de ambiente. | Ao criar variável nova. |

## 3. Como uma requisição é tratada

Toda requisição entra em `createServer` (fim de `server.js`). Ela recebe os cabeçalhos de segurança e depois segue um de três caminhos:

- `/api/...` → `handleApi`
- `/media/<id>` → `serveMedia` (fotos guardadas no banco)
- o resto → `serveStatic` (arquivos de `html site/`)

Qualquer erro vai para `sendError`, que traduz para a resposta certa (seção 4.4).

### 3.1 Pipeline de `handleApi`

1. **Limite geral** por IP: 120 requisições por minuto (todas as rotas `/api`).
2. **Casamento de rota**: procura método + caminho na tabela `routes`. Caminho existente com método errado responde 405; caminho inexistente, 404.
3. **Proteções de escrita** (qualquer método que não seja GET): `Content-Type` precisa ser `application/json` (415); se o cabeçalho `Origin` vier, o host dele precisa ser o mesmo do `Host` (403).
4. **Limite da rota** (`options.limit`): por exemplo `auth`, `submit` ou `report`. Estoura com 429.
5. **Sessão**: se a rota não tiver `raw`, o servidor procura o usuário pelo cookie `sid`. Se a rota tiver `admin`, exige sessão (401 sem login) e papel de administrador (403 se a conta não for de administrador).
6. **Corpo**: lido e convertido em JSON. O limite de tamanho é `maxBody` (padrão 20 KB). GET e DELETE não têm corpo.
7. **Handler**: a função da rota, que devolve `reply(status, corpo, cabeçalhos)`.

### 3.2 Como declarar uma rota

```js
route('POST', '/api/exemplo', { limit: 'submit', maxBody: 40_000 }, async ({ body, params, user }) => {
  const nome = readText(body, 'name', 'nome', { min: 2, max: 100 });
  // ... regra de negócio ...
  return reply(201, { ok: true });
});
```

Opções:

| Opção | Efeito | Observação |
| --- | --- | --- |
| `limit` | Nome de um limitador de `limiters` (ver seção 5). | Sem ela, vale só o limite geral. Os limitadores por e-mail (`loginEmail`, `resetEmail`, `confirmEmail`) são chamados dentro do handler, não por esta opção. |
| `admin` | Exige sessão de administrador. | Use em toda rota de painel. |
| `raw` | Pula a busca de sessão. | Hoje só `/api/health` usa. O nome é enganoso: significa "sem sessão", não "corpo cru". |
| `maxBody` | Tamanho máximo do JSON em bytes. | Padrão 20 KB. Fotos têm limite maior (`ADMIN_PET_MAX_BODY` e similares). |

A tabela de rotas casa o primeiro padrão que bate com o método. Por isso **a ordem de registro importa**: `DELETE /api/admin/pets/:id` precisa ficar antes do genérico `DELETE /api/admin/:resource/:id`.

### 3.3 Rotas (39 no total)

| Área | Rotas |
| --- | --- |
| Públicas | `GET /api/health`, `GET /api/config`, `GET /api/pets`, `GET /api/stats`, `POST /api/adoptions`, `GET`/`POST /api/reports`, `POST /api/donations`, `GET`/`POST /api/wiki/articles`, `GET`/`POST /api/testimonials`, `POST /api/partners`, `POST /api/volunteers`, `POST /api/contact`, `POST /api/newsletter`, `POST /api/newsletter/confirmar`, `POST /api/newsletter/sair` |
| Conta de visitante | `POST /api/auth/signup`, `confirm`, `resend`, `forgot`, `reset`, `login`, `logout`; `GET /api/me`; `GET /api/account/requests`; `POST /api/account/delete` |
| Painel (`admin: true`) | `GET /api/admin/summary`; `POST /api/admin/notify-test`; `GET`/`POST /api/admin/cleanup`; `POST /api/admin/pets`; `PUT`/`DELETE /api/admin/pets/:id`; `PATCH /api/admin/reports/:id`; `GET /api/admin/:resource`; `PATCH /api/admin/:resource/:id` (em adoções aceita também `note`, o motivo interno de 500 caracteres; sem ele, o motivo anterior é apagado); `POST /api/admin/newsletter/pedir-confirmacao`; `POST /api/admin/newsletter/remover`; `DELETE /api/admin/:resource/:id` |

### 3.4 Respostas de erro

`sendError` (em `server.js`) decide o status:

| Origem | Status | Mensagem ao visitante |
| --- | --- | --- |
| `HttpError` (lançado pelo nosso código) | o que o código pediu | a mensagem do código, em português |
| Violação de unicidade (`23505`) | 409 | "Este registro já existe." |
| Violação de chave estrangeira (`23503`) | 409 | "Este registro está ligado a outros dados." |
| Dado inválido para o banco (`22xxx`, `23514`, `23502`) | 400 | "Algum campo tem um valor inválido." |
| Conexão com o banco caiu (`ECONNREFUSED`, `ECONNRESET`, classe `08`, `57P01`...) | 503 | "temporariamente indisponível" (o log registra, com limite de frequência) |
| Qualquer outro erro, inclusive senha errada, banco inexistente ou tabela ausente | 500 | "Erro interno do servidor." (log completo no console) |

Erros de configuração ou de schema não viram 503 de propósito: um 503 genérico esconderia a causa real de quem opera o site.

## 4. Camadas dentro do `server.js`

O arquivo está organizado em seções com um cabeçalho de comentário (`// ----`). Ordem de leitura sugerida:

1. **Configuração** (topo): variáveis lidas uma vez, `publicUrl`, `secureCookies`, `trustProxy`, `pix`, `notifier`, `pool`.
2. **Respostas e erros**: `json`, `reply`, `HttpError`, `sendError`, mapeamento de códigos do PostgreSQL.
3. **Validação**: `cleanText`, `readText`, `readEmail`, `readPhone`, `readChoice`, `readReportDate`, `validDonationAmount`, `isSpam` (campo-isca). Toda entrada do visitante passa por aqui antes de ir ao banco.
4. **Fotos**: `decodePhoto` (aceita só JPEG: confere o prefixo `data:image/jpeg` e a assinatura `FF D8 FF` do arquivo), `readPhotoList`, `insertPhoto`, `serveMedia`.
5. **Banco**: `query` (atalho com `pool`), `withTransaction` (um cliente dedicado, `BEGIN`/`COMMIT`/`ROLLBACK`), `ensureSchema`, `connectWithRetry`.
6. **Autenticação**: `createPasswordHash`/`passwordMatches` (scrypt), `dummyPasswordHash` (iguala o tempo quando o e-mail não existe), `startSession`, `currentUser`, `sessionCookie`.
7. **Limites de requisição**: `createLimiter` (em memória) e o objeto `limiters`.
8. **Pix**: `buildPixPayload`, `crc16`, `emv`. Gera o código "copia e cola" estático.
9. **Conta de visitante**: `sendConfirmation`, `sendPasswordReset`, `issueAccountLink` (gera link de uso único, envia e só então invalida os anteriores).
10. **Tabelas de recursos do painel**: `ADMIN_LISTS`, `STATUS_VALUES`, `STATUS_SQL`, `DELETE_SQL`, `RETENTION_RULES`, e `CONTACT_SUBJECTS` (assuntos fixos do formulário de Contato). `WIKI_CATEGORIES` fica perto da validação, no topo das funções de validação.
11. **Rotas**: `route(...)` com todas as rotas (seção 3.3).
12. **Arquivos estáticos e pipeline HTTP**: `serveStatic`, `handleApi`, `createServer`.
13. **Limpeza**: `purgeUnconfirmedAccounts` (contas não confirmadas em 7 dias), `purgeUnconfirmedNewsletter` (newsletter não confirmada 30 dias depois do último pedido) e `startUnconfirmedPurge`, que roda as duas.
14. **Inicialização**: só roda quando o arquivo é executado diretamente (`isDirectExecution`). Ao ser importado pelos testes, não sobe porta nem timer.

## 5. Limites de requisição e e-mail

Todos os limites são **em memória, por processo**. Reiniciar o servidor zera a contagem. Isso só é correto com **uma instância** do servidor (veja a seção 10).

| Limitador | Limite | Usado em |
| --- | --- | --- |
| `general` | 120 por minuto, por IP | todas as rotas `/api` |
| `auth` | 10 por minuto, por IP | cadastro, confirmação, reenvio, login, troca de senha, exclusão de conta e as duas rotas de teste do painel (aviso de teste e limpeza) |
| `loginEmail` | 8 a cada 15 minutos, por e-mail | dentro do login (protege uma conta de tentativas, seja qual for o IP) |
| `resetEmail` | 3 por hora, por e-mail | dentro do pedido de troca de senha |
| `confirmEmail` | 3 por hora, por e-mail | dentro do cadastro e do reenvio de confirmação |
| `submit` | 15 a cada 10 minutos, por IP | formulários públicos (pedido de adoção, doação, WikiPet, depoimento, parceiro, voluntário, contato, newsletter) |
| `report` | 6 por hora, por IP | achados e perdidos |

Em testes, `RATE_LIMIT_SCALE` multiplica todos os limites. Em produção ele é ignorado (`config.js` avisa).

E-mails (`notify.js`):

- **Avisos para a moderação** (pedido, doação, ocorrência): teto de `NOTIFY_MAX_PER_HOUR` (padrão 30) por hora; tentativas com atraso de 0, 5 e 30 segundos. O corpo traz nome, cidade e link para o painel. Telefone e mensagem nunca vão no e-mail (LGPD).
- **E-mails de conta** (confirmação e troca de senha): teto separado **por tipo**, de `NOTIFY_ACCOUNT_MAX_PER_HOUR` (padrão 60) por hora cada. Assim, um excesso de confirmações não impede a troca de senha.

## 6. Banco de dados

### 6.1 Glossário: nome na tela, na API e no banco

O site é em português; o banco e a API usam nomes em inglês. Esta tabela liga os três:

| Tela | Recurso na API (`/api/admin/<recurso>`) | Tabela(s) | Seção do painel (`admin.js`, `SECTIONS.id`) |
| --- | --- | --- | --- |
| Pets | `pets` | `pets`, `photos` | `pets` |
| Adoções | `adoptions` | `adoptions` | `adocoes` |
| Doações PIX | `donations` | `donations` | `doacoes` |
| Achados e perdidos | `reports` | `reports`, `photos` | `achados` |
| WikiPet | `wiki` | `wiki_articles` | `wikipet` |
| Depoimentos | `testimonials` | `testimonials` | `depoimentos` |
| Parceiros | `partners` | `partners` | `parceiros` |
| Voluntários | `volunteers` | `volunteers` | `voluntarios` |
| Mensagens (página Contato) | `contacts` | `contact_messages` | `mensagens` |
| Newsletter | `newsletter` | `newsletter` | `newsletter` |
| Contas de visitante | (sem recurso de painel) | `users`, `sessions`, `account_tokens` | (página `conta.html`) |

Os nomes são diferentes de propósito no painel e no banco. Ao procurar algo, use esta tabela.

### 6.2 Convenções

- Chaves primárias são textos gerados por `createId()`; fotos são identificadas por 32 caracteres hexadecimais, que é o que aparece em `/media/<id>`.
- Estados (`status`) são textos com `CHECK`. O banco recusa valor inválido mesmo que o servidor deixe passar.
- As fotos ficam em `photos` como `BYTEA`. São servidas por `/media/<id>` com cache: fotos de pets ocultos ou de ocorrências ocultas voltam `private, no-store` e só para administradores.
- Validades (sessão, links de conta) são calculadas com `NOW()` do banco, e a conferência também usa `NOW()`. O relógio do servidor Node não entra nessa conta.
- Contas que nunca confirmaram o e-mail são apagadas após 7 dias (`purgeUnconfirmedAccounts`). Os demais dados seguem a regra de retenção da seção 6.4.
- `POST /api/adoptions` exige sessão: sem usuário, responde 401 antes de qualquer validação. O pedido sempre grava `user_id`.
- Cadastro e reenvio respondem igual para qualquer e-mail, sem revelar se a conta existe nem se o envio falhou. O envio roda em segundo plano (`inBackground`, em `server.js`): uma falha de SMTP só vai para o log, e a conta pendente segue pelo reenvio.
- Newsletter: `consent_at` é o aceite e `confirmed_at` marca a confirmação pelo link. O token fica só como hash (`confirm_token_hash`), com validade em `confirm_expires_at` (7 dias). `db/schema.sql` copia `consent_at` para `confirmed_at` nos cadastros antigos com aceite e não confirma os demais. Índice do token: `newsletter_confirm_token_idx`. `confirmation_requested_at` guarda a data de cada pedido de confirmação (pelo site ou pelo painel), e é dela que contam os 30 dias da purga; cadastros sem pedido nenhum ficam sem data e não são apagados.

### 6.3 Schema e migrações

`db/schema.sql` é executado **inteiro a cada boot** por `ensureSchema()`. Por isso todo comando precisa ser idempotente: `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS` seguido de `ADD CONSTRAINT` dentro de um bloco `DO`.

Não existe tabela de versão de migrações. Isso funciona enquanto as mudanças forem aditivas. Antes de uma mudança destrutiva (renomear coluna, mudar tipo), faça backup e combine a mudança com quem opera o banco.

Os valores permitidos de cada `status` aparecem em quatro lugares: `CHECK` no `schema.sql`, `STATUS_VALUES` no `server.js` e a interface (`admin.js`, `moderacao.js`, `conta.js` para o que o adotante vê). Ao mudar um valor, mude todos.

### 6.4 Retenção e exclusão

- `RETENTION_RULES` (no `server.js`) define o que a limpeza do painel pode apagar, com mais de 12 meses e só nos estados abaixo: pedidos de adoção concluídos ou recusados, doações canceladas, voluntários e parceiros descartados, mensagens respondidas ou arquivadas. Pets, WikiPet, depoimentos e newsletter não entram na limpeza. Ocorrências de achados e perdidos entram quando reencontradas há mais de 12 meses (coluna `resolved_at`). A rota é `GET` (prévia) e `POST` (apagar) em `/api/admin/cleanup`.
- `DELETE_SQL` define a exclusão definitiva pelo painel (com confirmação na tela). Hoje: adoções, ocorrências, parceiros, voluntários, WikiPet, depoimentos e mensagens.
- Ocorrências de achados e perdidos continuam no ar enquanto o caso estiver aberto. Reencontradas, ficam no site por 12 meses depois de `resolved_at`; `GET /api/reports` esconde as mais antigas. Essa regra vem do texto da Política (`privacidade.html`). Se a regra mudar, mude o texto e a lógica juntos.

### 6.5 Listas paginadas e filtros (Fase 6)

Toda lista que pode crescer é paginada no servidor. O contrato é o mesmo em todas as rotas:

- `pagina` começa em 1 (padrão 1). `tamanho` tem padrão 12 e teto 50: acima de 50 vira 50. Zero, negativo ou texto no lugar de número responde 400.
- A resposta traz a lista na chave de sempre (`pets`, `reports`, `articles` ou `items`) e, junto, `total`, `pagina`, `tamanho` e `hasMore`.
- Filtro ausente ou vazio é ignorado. Filtro com valor fora do combinado (espécie, situação, categoria, data) responde 400, para que um erro de digitação não vire lista vazia sem explicação.
- Texto (`texto`, `cidade`) procura por trecho, sem diferenciar maiúsculas. `%`, `_` e a barra invertida valem como letra comum, e o texto tem no máximo 100 caracteres.
- A ordem termina em `id`, para que a paginação não repita nem pule item quando dois registros têm a mesma data.

| Rota | Filtros |
|---|---|
| `GET /api/pets` | `especie`, `porte`, `faixa` (filhote, jovem, adulto, idoso), `cidade` |
| `GET /api/reports` | `tipo` (perdido, encontrado), `cidade`, `desde` (AAAA-MM-DD), `texto` |
| `GET /api/wiki/articles` | `categoria`, `texto` |
| `GET /api/admin/:recurso` | `status` (recursos com situação), `situacao` (achados: abertas, reencontrados, ocultas; newsletter: confirmados, aguardando), `texto` |

Como o SQL é montado: `sqlFilters` junta o `WHERE` com parâmetros numerados, e `listPage` roda a contagem e a página com o mesmo `WHERE`. Os trechos de SQL e os nomes de tabela vêm do código; a requisição só fornece valores. A tabela de cada lista do painel fica em `ADMIN_LISTS`, e as opções de filtro do painel ficam em `LIST_CHOICES` (`html site/admin.js`). Para acrescentar um filtro: uma linha `filters.add(...)` na rota e, se o painel usar, uma entrada em `LIST_CHOICES`.

### 6.6 Moderação de adoção (`/moderacao`)

- **Situações:** `novo` → `aprovada` → `concluida`. `recusada` vale a partir de `novo`, `em-contato` ou `aprovada`, e "Reabrir" volta a `novo`. `em-contato` continua existindo para a conversa com o adotante.
- **Regras** (`STATUS_SQL.adoptions` e a rota `PATCH`, em transação):
  - Aprovar não muda o pet: ele segue `disponivel` até a entrega, e novos interessados ainda podem pedir.
  - Concluir marca o pet como `adotado` (ele sai da vitrine e entra nos números). Os outros pedidos do mesmo pet continuam abertos.
  - Toda mudança grava `moderated_at = NOW()`. Recusar grava `moderation_note` (opcional); qualquer outra mudança grava o motivo como vazio, então reabrir limpa o motivo anterior.
- **Colunas novas** em `adoptions`: `moderation_note VARCHAR(500)` e `moderated_at TIMESTAMPTZ`, ambas com `ADD COLUMN IF NOT EXISTS` no `schema.sql`.
- **Motivo só para a moderação.** `moderation_note` aparece em `ADMIN_LISTS.adoptions` (painel e `/moderacao`) e **não** aparece em `GET /api/account/requests`, que devolve só `id`, `pet`, `status`, `message` e `createdAt`. O teste de recusa confere as chaves exatas dessa resposta e que o texto do motivo não aparece nela.
- **Página:** `moderacao.html` e `moderacao.js` são estáticos, com `noindex` no meta e no cabeçalho `X-Robots-Tag` (alias `/moderacao` em `serveStatic`). Usam a mesma sessão e as mesmas rotas do painel, e a checagem de papel de administrador é feita no servidor.
- **Testes:** bloco `moderação de adoção (/moderacao)` em `tests/api.test.mjs`. Cobre aprovar, recusar com motivo, concluir, reabrir, filtro, motivo longo, situação inválida, pedido inexistente, permissões e a página.

## 7. Como adicionar um recurso novo (checklist)

Use este roteiro quando uma nova tabela ou formulário for criado. Marque cada item antes de abrir o pull request.

1. **Banco** (`db/schema.sql`): `CREATE TABLE IF NOT EXISTS` com as colunas, `CHECK` nos estados, `created_at`. Se houver usuário logado, `user_id` com `REFERENCES users(id) ON DELETE SET NULL` (ou `CASCADE`, conforme o caso).
2. **Entrada pública** (`server.js`): `route(...)` com `limit` adequado (geralmente `submit`). Valide tudo com `readText`, `readEmail`, `readPhone` etc., e use `isSpam(body)` no começo para o campo-isca. Insira com `query(...)` e parâmetros `$1, $2` (nunca concatene valor do visitante no SQL).
3. **Painel** (`server.js`): acrescente o recurso em `ADMIN_LISTS` (listagem), `STATUS_VALUES` e `STATUS_SQL` (se tiver situação), `DELETE_SQL` (se puder excluir) e `RETENTION_RULES` (se tiver prazo). As rotas genéricas `/api/admin/:resource` já cobrem listagem, mudança de situação e exclusão.
4. **Painel** (`html site/admin.js`): acrescente uma entrada em `SECTIONS` (id, rótulo, ícone, `resource`, `pendingKey` se houver contagem de pendentes) e um renderizador em `RENDERERS`. Use `deleteButton`, `statusSelect` e `contactLinks` quando couber.
5. **Página pública** (`html site/*.html` e `script.js`): o formulário usa `bindForm`. Mensagens de erro vêm do servidor; não crie texto de erro novo no cliente sem necessidade.
6. **Política** (`privacidade.html`): se o recurso guarda dado pessoal, descreva o dado, a finalidade e o prazo de retenção. Atualize a data no topo da página.
7. **Testes** (`tests/api.test.mjs`): um `describe` novo com o caminho feliz, a validação, o limite de requisições e a exclusão (se houver).
8. **Documentação**: acrescente a linha na tabela da seção 6.1 e no `.env.example` se houver variável nova.
9. **Verificação**: `npm run check` e `npm test` precisam passar.

## 8. Configuração (variáveis de ambiente)

Todas ficam no arquivo `.env` (cópia de `.env.example`). O `.env` nunca vai para o GitHub.

| Variável | Obrigatória | Padrão | Observação |
| --- | --- | --- | --- |
| `DATABASE_URL` | sim | (driver: localhost:5432) | Sem ela, o servidor avisa no log. |
| `DATABASE_POOL_MAX` | não | 10 | Conexões simultâneas com o banco. |
| `DATABASE_SSL` | só na nuvem | desligado | `true` liga SSL com verificação do certificado. |
| `DATABASE_SSL_INSECURE` | não | desligado | Desliga a verificação do certificado. Evite. |
| `NODE_ENV` | sim em produção | `development` | `production` liga cookie `Secure` e HSTS e ignora limites de teste. |
| `PORT` | não | 3000 | |
| `PUBLIC_URL` | sim em produção | `http://localhost:<PORT>` | Usado nos links de conta e no link do painel. Em produção, precisa ser `https`. |
| `TRUST_PROXY` | sim atrás de proxy | desligado | `true` lê o IP real do visitante no `X-Forwarded-For`. |
| `PUBLIC_CITY` | não | `Três Marias, MG` | Mostrado no site. |
| `PIX_KEY`, `PIX_RECEIVER_NAME` | para doações | vazio | Os dois juntos ou nenhum. |
| `PIX_CITY` | não | `Tres Marias` | Cidade do recebedor, sem acento. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | para e-mail | vazio | Com `SMTP_HOST` ligado, a confirmação de conta funciona. |
| `NOTIFY_EMAIL` | para avisos | vazio | Destinatário dos avisos para a moderação. |
| `NOTIFY_MAX_PER_HOUR` | não | 30 | Teto de avisos à moderação por hora. |
| `NOTIFY_ACCOUNT_MAX_PER_HOUR` | não | 60 | Teto por hora de cada tipo de e-mail de conta. |
| `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | só para `create-admin` | vazio | Lidas apenas pelo script de criação do administrador. |

Variáveis de **teste**, lidas pelo código mas que não devem estar no `.env` de produção: `RATE_LIMIT_SCALE` e `UNCONFIRMED_PURGE_MS` (ignoradas em produção) e `NOTIFY_RETRY_DELAYS_MS` (atrasos de reenvio, usados pelos testes).

As checagens de `config.js` rodam ao iniciar. Elas avisam, mas não impedem o boot. Para acrescentar uma regra, escreva a função em `config.js` e um teste em `tests/config.test.mjs`.

## 9. Testes

```powershell
npm.cmd run check   # sintaxe de todos os arquivos JavaScript do projeto
npm.cmd test        # 139 testes (api, listas, notify, pix e config)
```

- **Banco de testes**: cada suíte de API sobe um PostgreSQL em memória (PGlite) e um servidor de verdade, em outra porta. Nada toca no banco de produção.
- **E-mail de testes**: `startSmtpSink()` é um servidor SMTP falso que guarda as mensagens. Os testes leem o conteúdo e os links dele.
- **Helpers** (`tests/helpers.mjs`): `startStack(extraEnv)` sobe o servidor e devolve `base`, `env`, `dbQuery`, `getLog` e `stop`. `createClient(base)` faz chamadas com cookie próprio.
- **Testes de unidade**: `pix.test.mjs` (código PIX) e `config.test.mjs` (avisos de configuração) não sobem servidor.
- **Listas paginadas e filtros** (`listas.test.mjs`): paginação, filtros, escape de `%` e `_`, situação dos achados e o painel. Sobe um servidor próprio.
- **Limites**: os testes de API usam `RATE_LIMIT_SCALE=1000`. Os testes de limite (`Revisão: limites de e-mail…`) sobem um servidor próprio, sem esse fator.
- **O que não é coberto**: o front-end não tem testes automáticos; o QA de navegador foi feito com Playwright, fora do repositório; a transação da mudança de adoção não tem teste de falha no meio (sem injeção de erro); o envio real pelo Gmail não foi testado (só o servidor SMTP falso).

## 10. Operação

### 10.1 Primeira instalação

1. `npm install`
2. Copie `.env.example` para `.env` e preencha (ao menos `DATABASE_URL`).
3. `npm run create-admin` (ou defina `ADMIN_*` e rode o mesmo comando).
4. `npm start`. No log deve aparecer `Banco de dados pronto.` e, se houver algo a corrigir, linhas começando com `[configuração]`.

### 10.2 Verificações do dia a dia

- `GET /api/health`: `200 {ok: true, schema: true}` quando o banco responde; `503` quando não. Use este endereço no monitor do provedor.
- Painel → Resumo: contagem de pendentes e botão "Enviar e-mail de teste".
- Log: `[avisos] não foi possível enviar` indica problema de SMTP. `PostgreSQL indisponível (tentativa N)` indica que o servidor está esperando o banco.

### 10.3 Problemas comuns

| Sintoma | Causa provável | O que fazer |
| --- | --- | --- |
| Links de confirmação ou troca de senha apontam para `localhost` | `PUBLIC_URL` não definido ou errado | Defina `PUBLIC_URL=https://seu-dominio` e reinicie. |
| Todos os visitantes recebem "Muitas requisições" juntos | Proxy na frente sem `TRUST_PROXY=true` | Defina `TRUST_PROXY=true` e reinicie. |
| Cadastro aparece fechado | SMTP não configurado (cadastro exige e-mail) | Preencha `SMTP_*` e teste no painel. |
| Doação mostra "PIX em breve" | `PIX_KEY` ou `PIX_RECEIVER_NAME` vazio | Preencha os dois. |
| API responde 500 em tudo | Senha do banco errada, banco inexistente ou schema não aplicado | Veja o log completo; confira `DATABASE_URL`. |
| API responde 503 | Conexão com o banco caiu | Confirme que o PostgreSQL está no ar. O site se recupera sozinho. |
| Avisos de pedido não chegam | `NOTIFY_EMAIL` vazio, ou teto por hora atingido | Veja o log e o teto `NOTIFY_MAX_PER_HOUR`. |

### 10.4 Segredos e rotação

- Senhas ficam só no `.env` (banco, senha de app do Gmail, senha do administrador). Nunca no código, nunca em commit, nunca em arquivo de log.
- Troca de senha do administrador: `npm run create-admin` com a nova `ADMIN_PASSWORD`. O script atualiza a conta e apaga as sessões antigas dela.
- Troca de senha do banco: altere no PostgreSQL, atualize `DATABASE_URL` e reinicie.
- Troca da senha de app do Gmail: crie outra em https://myaccount.google.com/apppasswords, atualize `SMTP_PASS` e reinicie.
- Se um segredo vazou (commit, log, zip): troque o segredo primeiro e só depois corrija o repositório. Apagar um commit não invalida a senha que ele continha.

### 10.5 Backups e limpeza

- O projeto **não faz backup sozinho**. No Render, o banco pago tem recuperação para um ponto no tempo (3 dias no plano Hobby, 7 dias no Pro). Para guardar por mais tempo, faça `pg_dump` periódico. O passo a passo, com o teste de restauração, está em "Custos e backup" no README.
- Hospedagem: Render (serviço Node e PostgreSQL), descrita em `render.yaml`. O banco gratuito do Render expira em 30 dias e não serve para produção.
- A limpeza automática apaga contas não confirmadas após 7 dias e newsletter não confirmada 30 dias depois do último pedido de confirmação, a cada 6 horas. A limpeza de registros antigos (12 meses) é manual, pelo painel.

### 10.6 Escala

- O servidor assume **uma instância**. Limites e contadores de e-mail vivem na memória do processo. Para mais de uma instância, os limites precisam ir para o banco ou para um armazenamento compartilhado antes.
- O banco guarda as fotos. Isso simplifica o backup (tudo em um lugar) e pesa no tamanho do banco. Acompanhe o crescimento.

## 11. Decisões de arquitetura

| Decisão | Motivo | Quando reverter |
| --- | --- | --- |
| Node sem framework (`node:http`) | Poucas rotas, equipe pequena, menos dependências para entender e atualizar. | Se as rotas passarem de algumas centenas ou a equipe crescer muito. |
| Front-end sem build | O site abre e é editado sem ferramentas. Qualquer pessoa edita um arquivo e vê o resultado. | Quando precisar de componentes compartilhados em muitas páginas (aí vale um build leve). |
| Schema aplicado a cada boot | Instalação e atualização são o mesmo passo (`npm start`). | Quando houver mudanças destrutivas frequentes: migrar para um sistema de migrações versionado. |
| Fotos no banco | Um só lugar para backup, sem serviço de arquivos. | Quando o banco ficar grande demais. |
| Limites em memória | Simples e suficiente para uma instância. | Ao escalar para mais de uma instância. |
| PGlite nos testes | Testes com Postgres de verdade, sem instalar nada. | Nunca, a não ser que o PGlite deixe de cobrir um recurso usado. |
| Sem `innerHTML` com dado do visitante | Evita XSS por construção. O `h()` monta o DOM com `createElement` e `textContent`. | — |

## 12. Dívidas conhecidas

A lista completa, com gravidade e status, fica no documento de auditoria do projeto (Project do Claude, `claude/auditoria-arquitetura.md`). Os principais itens abertos:

- `server.js` concentra tudo. Separar em módulos (configuração, banco, HTTP, validação, rotas por área) é o maior ganho de manutenção, e exige decisão antes de começar.
- Os mapas de recursos (`ADMIN_LISTS`, `STATUS_SQL`, `DELETE_SQL`, `RETENTION_RULES`, `SECTIONS`, `RENDERERS`) são paralelos. Um registro único por recurso evitaria erros de coerência.
- `script.js` e `admin.js` têm cerca de 800 linhas cada e estado de módulo.
- Não há CI, lint, `.nvmrc` nem QA de navegador dentro do repositório.
