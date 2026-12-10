# NeoPetCare (Fase 4: Recursos)

Plataforma que liga quem quer ajudar a quem precisa: adoção de pets, achados e perdidos, doações por PIX, WikiPet e voluntariado. Feita para Três Marias, MG.

- **Site público:** `http://localhost:3000/`
- **Painel da moderação:** `http://localhost:3000/admin` (só administradores)
- **Moderação de adoções:** `http://localhost:3000/moderacao` (só administradores; página separada, sem indexação nos buscadores)
- **Servidor:** Node.js 20+ (sem framework) · **Banco:** PostgreSQL · **Front:** HTML, CSS e JavaScript puros

## O que cada fase entrega

### Fase 1: Fundação

| Antes | Agora |
|---|---|
| O site gravava tudo só no navegador | O site conversa com a API e grava no PostgreSQL |
| Pets, depoimentos e números inventados | Só dados reais; sem dados, aparece um estado vazio claro |
| Ninguém administrava nada | Painel em `/admin`: pets, adoções, doações, achados, WikiPet, depoimentos, parceiros, voluntários, newsletter |
| Doação não fazia nada | PIX manual: o site gera o código copia e cola e o QR; você confere no extrato e confirma |
| Número público podia ser forjado | Só entram nos números: doação **confirmada**, adoção **concluída**, pet **reencontrado** |
| Fotos em pasta do disco | Até 4 fotos por pet **dentro do PostgreSQL** (`/media/<id>`), reduzidas no navegador antes de enviar |
| Login se perdia ao reiniciar | Sessões no banco; reiniciar o servidor não desloga você |

### Fase 2: Refino de UX

| O que mudou | Para quê |
|---|---|
| **Formulário de adoção completo:** tipo de moradia (casa com/sem quintal, apartamento, sítio), outros animais, crianças em casa, se a família concorda e o compromisso de cuidar | Você recebe o pedido já com a triagem feita e descarta rápido quem não combina com o pet |
| **Triagem no painel:** cada pedido mostra essas respostas como etiquetas, com um alerta nas que merecem conversa (por exemplo, a família ainda não concorda) | Decidir em segundos, sem abrir cada pedido |
| **Aviso por e-mail para você** quando chega pedido de adoção, doação por PIX ou ocorrência de achado/perdido | Você não precisa ficar abrindo o painel para saber se tem algo novo |
| **Faixa de números sem zeros:** o que ainda for zero some da faixa do topo | Site novo não passa a impressão de "ninguém usa" |
| Links do rodapé com 44 px de altura | Fácil de tocar no celular |
| Biblioteca do QR Code só carrega quando alguém abre a doação | Home mais leve em conexão ruim |

Pedidos antigos (feitos antes da Fase 2) continuam no painel normalmente, só com a triagem em branco.

### Fase 3: Confiança

| O que mudou | Para quê |
|---|---|
| **Página Sobre** (`sobre.html`): missão, como funciona e compromissos do projeto | O visitante entende quem está por trás e o que o site promete |
| **Página Petshop** (`petshop.html`): como um petshop de Três Marias pode virar parceiro, sem dados inventados | Abre a conversa com petshops. O botão leva ao formulário de Contato com o assunto Parceria já selecionado (`contato.html?assunto=parceria`) |
| **Botão "Alto contraste"** no cabeçalho de todas as páginas públicas | Ajuda quem tem baixa visão: fundo sólido, texto preto, links sublinhados e sem fotos de fundo. A escolha fica salva só neste navegador |
| **Página Contato** (`contato.html`) com formulário. E-mail e WhatsApp do projeto **não** aparecem no site | Evita spam e golpe; a mensagem cai no painel (Mensagens) e você avisa por e-mail |
| **Política de Privacidade e LGPD** (`privacidade.html`), em linguagem simples | Diz quais dados são pedidos, para quê, quem vê, por quanto tempo fica guardado e como pedir alteração ou exclusão |
| **Limpeza de registros antigos** no Resumo do painel | Cumpre o prazo de 12 meses da política, com contagem antes e confirmação antes de apagar |

Detalhes que valem saber:

- O formulário de contato exige o aceite da Política de Privacidade, tem campo-isca contra robôs e não grava nada quando o robô preenche a isca.
- Mensagens ficam em **Painel → Mensagens**, com situação (nova, respondida, arquivada). Respondemos pelo e-mail que a pessoa informar.
- **Limpeza:** apaga só o que já foi encerrado e tem mais de 12 meses: pedidos de adoção concluídos ou recusados, doações canceladas, voluntários e parceiros descartados e mensagens respondidas ou arquivadas, e ocorrências de achados e perdidos reencontradas há mais de 12 meses. **Doações confirmadas nunca são apagadas**, porque são o registro do dinheiro recebido. Nada é apagado sem a sua confirmação.
- O site carrega a fonte do Google e a imagem de fundo do Unsplash, então o navegador de quem visita se conecta a esses serviços. A Política de Privacidade diz isso.

### Fase 4: Recursos

| O que mudou | Para quê |
|---|---|
| **Conta de visitante** (`conta.html`): cadastro com nome, e-mail e senha, e confirmação por link enviado ao e-mail | A pessoa acompanha os próprios pedidos sem depender de mensagem |
| **Meus pedidos**: adoções, ocorrências e mensagens de contato feitas com a conta, dos últimos 12 meses | Mostra o andamento sem ninguém precisar perguntar |
| **Excluir a conta** em "Minha conta", com confirmação da senha | Atende ao direito de exclusão da LGPD sem depender da moderação |
| **Esqueci a senha:** link por e-mail que vale 1 hora e funciona uma vez; trocar a senha encerra as sessões abertas | Quem esquece a senha não perde a conta |

Detalhes que valem saber:

- O cadastro **só funciona com o e-mail configurado** (SMTP e `PUBLIC_URL`). Sem isso, a página avisa que o cadastro está indisponível, e o login de quem já tem conta continua funcionando.
- O link de confirmação vale 48 horas e funciona uma vez só. Contas que não confirmam em 7 dias são apagadas pela limpeza automática, que roda um minuto depois de o servidor iniciar e depois a cada 6 horas.
- Troca de senha: a resposta é sempre a mesma, exista ou não a conta. O link vale 1 hora e funciona uma vez. Conta ainda não confirmada não recebe link (nesse caso, use "Pedir um novo e-mail"). Há limite de 3 pedidos por e-mail por hora. Depois da troca, todas as sessões abertas são encerradas.
- Os e-mails de conta (confirmação e troca de senha) vão só para o endereço digitado. Cada endereço recebe no máximo 3 pedidos de confirmação por hora, e cada tipo de e-mail (confirmação ou troca de senha) tem um teto próprio de `NOTIFY_ACCOUNT_MAX_PER_HOUR` por hora (padrão 60), separado do limite dos avisos para a moderação. Um reenvio que não consegue sair não invalida o link que a pessoa já tem.
- Cadastro e reenvio de confirmação respondem igual para qualquer e-mail, exista ou não a conta, e mesmo quando o envio falha. Se o envio falhar, a conta fica pendente e a pessoa usa "Pedir um novo e-mail" depois. A falha vai para o log do servidor.
- Pedir adoção exige conta (desde 10/12/2026): sem login, o formulário dá lugar a um aviso com o link para entrar. O pedido fica guardado na conta, em "Meus pedidos". Ao excluir a conta, os pedidos já feitos perdem o vínculo e seguem o prazo de 12 meses da limpeza.
- Contas de administrador não podem ser excluídas por essa tela.
- Ficaram de fora por decisão: favoritos, aviso de novos pets por e-mail e edição de ocorrência pelo dono.

### Fase 6: Paginação e filtros

| O que mudou | Para quê |
|---|---|
| **Paginação** nas listas públicas: pets, achados e WikiPet trazem 12 por página, com botão "Ver mais" | A página não carrega tudo de uma vez, e a lista pode crescer sem pesar |
| **Filtros feitos no servidor**: pets por espécie, porte, faixa de idade e cidade; achados por tipo e texto; WikiPet por categoria e texto | O filtro vale para todos os registros, não só para os já carregados |
| **Painel paginado**, sem o corte de 300 registros: 20 por página, com busca, situação e "Anterior / Próxima" em todas as listas. Achados filtram por "Em aberto", "Reencontrados" e "Ocultas" | O moderador encontra qualquer registro, por nome, cidade ou situação |
| **Faixa de idade** no cadastro de pet (filhote, jovem, adulto, idoso) | Alimenta o filtro de idade do site |

Detalhes que valem saber:

- Pets cadastrados antes desta versão ficam sem faixa de idade. Eles aparecem normalmente, mas somem quando o filtro de faixa está ativo. Edite o pet e escolha a faixa para ele entrar no filtro.
- A coluna nova (`age_band`) é criada sozinha na próxima vez que o servidor iniciar.
- O botão "Copiar confirmados desta página" na Newsletter copia só os e-mails confirmados da página que está na tela.
- Os filtros de achados por cidade e por data existem na API, mas ainda não têm campo na tela.

### Ajustes desta entrega

- **Menu:** "Como funciona" saiu do menu (a seção continua na home). "Sobre" e "Contato" entraram no menu da home. Nas páginas internas, o cabeçalho deixou de ter "Quero ajudar" (ficou só o botão do início da home, que abre o PIX) e ganhou o botão "Alto contraste". "Petshop" entrou no menu e no rodapé. O menu recolhido agora vale até 1024 px, porque com oito itens o cabeçalho não cabia em telas médias. No celular, os itens ficam em linhas de 52 px, com o botão embaixo.
- **Newsletter com dupla confirmação:** o formulário do rodapé pede o aceite e manda um link para o e-mail. Só entra na lista quem clica no link (ele vale 7 dias e funciona uma vez). Quem não confirma em 30 dias, contados do último pedido de confirmação, tem o cadastro apagado. Quem quiser sair usa "Sair da newsletter" na Política de Privacidade, sem login. No painel, cada e-mail mostra "Confirmado em" com a data ou "Aguardando confirmação", e tem o botão "Tirar da lista".
- **Cadastros antigos da newsletter:** os que tinham aceite registrado já contam como confirmados. Os que não tinham aparecem como "cadastro antigo, sem aceite registrado", aguardando confirmação. O botão "Pedir confirmação aos que faltam" envia o link a até 50 pessoas por clique. Eles não são apagados sozinhos: o prazo de 30 dias só começa quando o pedido de confirmação é enviado.
- **Limpeza automática:** contas que não confirmam o e-mail em 7 dias, e pedidos de newsletter não confirmados em 30 dias, são apagados sozinhos, a cada 6 horas.

### Revisão desta entrega

- **Pedidos de exclusão:** no painel, adoções, parceiros, voluntários e ocorrências ganharam o botão **Apagar** (pede confirmação e não tem volta). Antes, só dava para marcar como descartado ou ocultar, e a política promete apagar os dados a pedido.
- **Foto oculta sai de vez:** as fotos públicas são conferidas com o servidor a cada uso. Quando você oculta um pet ou uma ocorrência, a foto deixa de aparecer até para quem já a tinha visto.
- **Confirmação de conta:** o reenvio que falha (por exemplo, pelo teto de e-mails) não derruba o link que a pessoa ainda tem.
- **Criar o administrador** (`npm run create-admin`) confirma a conta mesmo quando já havia um cadastro pendente com o mesmo e-mail.
- **Política de Privacidade:** o texto sobre cookies agora inclui o login de conta de visitante, e a frase sobre achados e perdidos descreve o que o site faz de fato.

## Instalar (Windows, PowerShell)

Pré-requisitos: Node.js 20 ou mais novo e PostgreSQL rodando. No PowerShell, use `npm.cmd` (e não `npm`) se o Windows reclamar de scripts.

```powershell
cd E:\neopetcare\neopetcare
npm.cmd install
Copy-Item .env.example .env        # só se ainda não tiver um .env
notepad .env                       # preencha DATABASE_URL e, quando quiser, PIX e e-mail
npm.cmd run create-admin           # cria a sua conta de administrador (pede nome, e-mail e senha)
npm.cmd start
```

Abra `http://localhost:3000/admin`, entre e siga "Primeiros passos" na tela de Resumo.

O servidor cria e atualiza as tabelas sozinho ao iniciar (`db/schema.sql` é idempotente: pode rodar quantas vezes quiser).

## Ligar os avisos por e-mail

Os avisos são opcionais. Sem configuração, o site funciona igual e o Resumo do painel mostra "Avisos por e-mail: Desligado". O cadastro de conta e a troca de senha (Fase 4) dependem do e-mail, porque os links vão por ele.

1. No `.env`, preencha `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` e `NOTIFY_EMAIL` (veja os comentários no `.env.example`). Ajuste `PUBLIC_URL` para o endereço do site (os links de confirmação de conta usam esse endereço).
2. **Gmail:** a senha normal da conta não funciona. Ative a verificação em duas etapas, crie uma **senha de app** em `myaccount.google.com/apppasswords` e use as 16 letras em `SMTP_PASS`. Host `smtp.gmail.com`, porta `465`.
3. Reinicie o servidor (`Ctrl+C` e `npm.cmd start`).
4. Abra Painel → Resumo → **Enviar e-mail de teste**. Se algo estiver errado, o painel explica o motivo em português (senha recusada, servidor inalcançável etc.).

Como o aviso foi pensado:

- **Só para você.** O destinatário vem exclusivamente do `NOTIFY_EMAIL` no `.env`; nenhum formulário do site consegue mudar para onde o e-mail vai.
- **Sem dados pessoais no e-mail.** Vai o nome, a cidade e o link do painel. Telefone e mensagem do visitante ficam só no painel, porque e-mail passa por vários servidores (LGPD: guardar o mínimo necessário).
- **Nunca atrapalha o visitante.** O envio acontece em segundo plano, com novas tentativas; se o e-mail falhar, o pedido já foi salvo e aparece no painel do mesmo jeito.
- **Trava por hora** (`NOTIFY_MAX_PER_HOUR`, padrão 30) para que um ataque de robôs não encha sua caixa de entrada.

## Atualizar uma instalação que já existe

1. **Pare o servidor** (Ctrl+C no terminal, sem fechar a janela do Postgres).
2. **Faça backup:** copie a pasta `html site` e o arquivo `server.js` antigos para `backup-AAAA-MM-DD`. Se quiser backup do banco, use o `pg_dump` do seu Postgres (ajuste o caminho e o usuário):
   `& "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe" -h localhost -p 5435 -U SEU_USUARIO -Fc neopetcare -f backup-neopetcare.dump`
3. Extraia o zip por cima da pasta do projeto. **O seu `.env` e a pasta do banco não estão no zip**, então nada deles é tocado.
4. **`npm.cmd install`** (a Fase 2 adicionou a biblioteca `nodemailer`; sem esse passo o servidor não inicia), depois `npm.cmd run create-admin` (se quiser) e `npm.cmd start`.
5. Se quiser os avisos por e-mail, copie o bloco "Avisos por e-mail" do novo `.env.example` para o seu `.env` e preencha. Na Fase 4, copie também `NOTIFY_ACCOUNT_MAX_PER_HOUR`. `ALLOW_SIGNUP` não tem mais efeito e pode sair do `.env`.

O que acontece com dados antigos: doações antigas viram **pendentes** (não entram nos números públicos), artigos antigos viram **em análise** (só aparecem depois de você aprovar), ocorrências antigas continuam visíveis, mas sem telefone (se forem de teste, oculte no painel em "Achados e perdidos"), e pedidos de adoção antigos ficam com a triagem em branco. Na Fase 4, o banco ganha sozinho a tabela de tokens de conta e as colunas de vínculo com a conta, ao iniciar; pedidos antigos ficam sem conta (anônimos).

## Rotina de quem modera

- **Cadastrar um pet:** Painel → Pets → Novo pet. Escreva só o que é verdade. A primeira foto é a capa; mude a ordem com as setas.
- **Doação por PIX:** a pessoa gera o código no site e paga no banco dela. A doação fica **pendente**. Quando o valor aparecer no extrato, abra Painel → Doações → "Confirmar recebimento". Só então entra no número público.
- **Pedido de adoção:** chega na página **Moderação de adoções** (`/moderacao`) com a triagem (moradia, outros animais, crianças, família), telefone e mensagem (botão de WhatsApp). Cada pedido tem as ações da situação dele:
  - **Novo:** **Aprovar** (vira "Aprovada") ou **Recusar**.
  - **Aprovada:** **Concluir adoção** (o pet vira "Adotado" e sai da vitrine), **Recusar** ou **Voltar para novo**.
  - **Recusada:** **Reabrir pedido**.
  - Aprovar não reserva o pet: ele segue disponível até a entrega, e outros interessados continuam podendo pedir. Ao concluir, só o pedido concluído muda; os outros pedidos do mesmo pet seguem abertos.
  - O **motivo da recusa** (opcional, até 500 caracteres) fica só com a moderação. O adotante vê só a situação, em "Meus pedidos" ("Aprovado: aguarde o contato" ou "Não foi desta vez"), e nunca o motivo.
  - O painel geral (`/admin` → Adoções) também mostra todos os pedidos, com o filtro de situação.

- **Achados e perdidos:** entram no ar na hora. Se algo for impróprio, use "Ocultar do site". Quando o animal for reencontrado, "Marcar como reencontrado".
- **WikiPet e depoimentos:** só aparecem no site depois de "Aprovar e publicar".
- **Mensagens do formulário de contato:** Painel → Mensagens. Responda pelo e-mail que a pessoa informou e marque como "Respondida". Mensagens antigas podem ser apagadas pela limpeza (veja a Fase 3).
- **Pedido para apagar os dados:** o visitante pede pelo formulário da página Contato (assunto "Meus dados e privacidade"). No painel, use **Apagar** na seção dele (adoção, parceiro, voluntário, ocorrência ou mensagem), ou **Tirar da lista** na newsletter. Doações confirmadas não são apagadas, por serem registro do dinheiro recebido.

## Sobre os números do site

A faixa de números no topo da home esconde o que ainda é zero. A seção **Transparência**, mais abaixo, continua mostrando todos os números, inclusive os zerados: é de propósito, porque ela existe para mostrar a verdade, seja ela qual for. Se preferir esconder os zeros lá também, é uma mudança pequena.

## Publicar na internet (Node persistente)

Hospedagem escolhida: **Render**, com um serviço Node e um PostgreSQL gerenciado, descritos no arquivo `render.yaml` da raiz. Antes de publicar, troque as senhas que estiveram expostas e deixe o repositório privado.

Para criar a publicação pela primeira vez: no Render, **New → Blueprint**, escolha o repositório e preencha os valores que ele pedir (marcados como `sync: false` no `render.yaml`). A tabela abaixo mostra o que cada um é.

Configuração do serviço:

- **Versão do Node:** 20 ou mais nova (`engines` no `package.json`).
- **Comando de build:** `npm ci --omit=dev` (usa o `package-lock.json`, sem as dependências de teste)
- **Comando de início:** `npm start`
- **Verificação de saúde:** `GET /api/health` deve responder `200` com `{"ok":true,"schema":true}`.

Variáveis de ambiente (preencha no painel do provedor, **nunca** envie o `.env` pelo repositório):

| Variável | Valor em produção |
|---|---|
| `NODE_ENV` | `production` (liga cookie `Secure` e HSTS; exige HTTPS) |
| `TRUST_PROXY` | `true` (o provedor fica na frente do servidor) |
| `PUBLIC_URL` | o endereço final, por exemplo `https://neopetcare.exemplo.com.br` (também vai nos links de confirmação de conta) |
| `DATABASE_URL` | a string de conexão do PostgreSQL gerenciado |
| `DATABASE_SSL` | Deixe sem definir quando usar a **URL interna** do Render (padrão do `render.yaml`). Defina `true` só se usar a URL externa ou outro provedor que exija conexão segura. |
| `PIX_KEY`, `PIX_RECEIVER_NAME`, `PIX_CITY` | os dados reais do PIX |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `NOTIFY_EMAIL` | para os avisos, a confirmação de conta e a troca de senha (sem e-mail, esses recursos ficam indisponíveis) |

Depois do primeiro deploy:

1. Abra `https://…/api/health` e confirme `ok: true`.
2. Rode `npm run create-admin` no ambiente do provedor (ou pelo shell do serviço) para criar a sua conta de administrador.
3. Entre no painel, confira o Resumo e envie o e-mail de teste.
4. Faça um pedido de teste (adoção ou contato) e confira se o aviso chegou.
5. Teste um backup e uma restauração antes de confiar nele (ver "Custos e backup" abaixo).

### Domínio e HTTPS

1. No Render, abra o serviço `neopetcare` e procure a área de domínios personalizados (Custom Domains) para adicionar o seu domínio.
2. No provedor onde o domínio está registrado, crie o registro DNS que o Render indicar.
3. O Render emite o certificado HTTPS sozinho. Quando o domínio responder em `https`, troque `PUBLIC_URL` pelo endereço `https://` e reinicie o serviço. O servidor avisa no log enquanto `PUBLIC_URL` não for `https`.

### Custos e backup

- **Não use o PostgreSQL gratuito do Render para o site no ar.** Ele expira em 30 dias e não tem backup: depois do prazo, o banco e os dados são apagados.
- Plano de partida: serviço `starter` (US$ 7/mês) e banco `basic-256mb` (US$ 6/mês). Valores de 5/11/2026, conferidos na página de preços do Render antes de contratar.
- Backup automático do banco: nos planos pagos o Render guarda o histórico para voltar a um ponto no tempo. A janela é de **3 dias** no workspace Hobby (gratuito) e de **7 dias** no Pro (US$ 25/mês).
- Cópia própria, para guardar por mais tempo: `pg_dump "<URL externa do banco>" --format=custom --file neopetcare-AAAA-MM-DD.dump`. O arquivo `.dump` nunca vai para o repositório (já está no `.gitignore`).
- Teste de restauração, num banco separado e nunca direto na produção: `pg_restore --clean --if-exists --dbname "<URL do banco de teste>" neopetcare-AAAA-MM-DD.dump`.

## Testes

```powershell
npm.cmd run check     # confere a sintaxe de todos os arquivos
npm.cmd test          # 139 testes automáticos (usam um Postgres em memória e um servidor de e-mail falso; não tocam no seu banco nem mandam e-mail de verdade)
```

Para quem vai dar manutenção no código, o mapa da arquitetura, o checklist para incluir um recurso novo e o roteiro de operação estão em [ARCHITECTURE.md](ARCHITECTURE.md).

## Segurança (resumo)

- Senhas com `scrypt`; sessões guardadas como hash (SHA-256) no banco; cookie `HttpOnly` e `SameSite=Strict`.
- Política de conteúdo (CSP) estrita, sem scripts inline; conferência de origem em toda escrita.
- Limite de tentativas por rota (login, formulários, ocorrências) e campo-isca contra robôs.
- O painel confere o papel de administrador **no servidor** a cada chamada; esconder botões não é a proteção.
- Conta: os links de confirmação e de troca de senha são de uso único e ficam guardados só como hash. A confirmação vale 48 horas e a troca, 1 hora. Excluir a conta exige a senha.
- O banco também valida as respostas do formulário de adoção (restrições `CHECK`), não só o servidor.
- **Nunca suba para o GitHub:** `.env` (ele agora guarda a senha de app do e-mail), `*.log`, pastas de dados do PostgreSQL. O repositório pode ser público.

## Estrutura

```
server.js            API e servidor de arquivos (Node, sem framework)
config.js            checagens de configuração ao subir o servidor (avisos no log)
notify.js            avisos por e-mail para a moderação (nodemailer)
db/schema.sql        tabelas (idempotente)
scripts/create-admin.js   cria/recupera a conta de administrador
html site/           site público (index.html, script.js, style.css), painel (admin.html, admin.js, admin.css) e moderação de adoções (moderacao.html, moderacao.js)
html site/common.js  utilitários compartilhados (chamadas à API, janelas acessíveis, redução de imagem)
html site/sobre.html, contato.html, contato.js, privacidade.html, privacidade.js   páginas institucionais (Fase 3)
html site/pagina.js  menu do celular nas páginas internas
html site/petshop.html  página para petshops virarem parceiros (usa o formulário de Contato, assunto Parceria)
html site/contraste.js  botão "Alto contraste": liga html[data-contraste="alto"] e guarda a escolha no navegador (localStorage). Carregado no head das páginas públicas
html site/conta.html, conta.js   Minha conta: cadastro, confirmação, Meus pedidos, troca de senha e exclusão (Fase 4)
html site/vendor/qrcode.js   gerador de QR Code (MIT, Kazuhiko Arase), carregado só na tela de doação
tests/               testes automáticos (api, listas, notify, pix e config)
```

## Próximas fases

Publicação na internet: os passos e as pendências com o dono do site estão na seção "Publicar na internet".

Ideias da Fase 2 que ficaram de fora por decisão sua e podem entrar quando quiser: compartilhar pets com prévia (imagem e link por pet) e barra de ações fixa no celular.
