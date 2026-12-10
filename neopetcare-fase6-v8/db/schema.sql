-- NeoPetCare: schema do banco (PostgreSQL 14+).
-- Idempotente: pode rodar quantas vezes quiser. O servidor aplica este arquivo ao iniciar.
-- Fase 1: as tabelas originais continuam como estavam; o que é novo entra por ALTER ... IF NOT EXISTS.

-- Usuários -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(254) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 'admin' libera o painel em /admin. Contas novas nascem como 'user'.
ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin'));

-- Newsletter -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS newsletter (
  email VARCHAR(254) PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Pets para adoção (cadastrados pelo painel) -------------------------------------
CREATE TABLE IF NOT EXISTS pets (
  id TEXT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  species VARCHAR(10) NOT NULL CHECK (species IN ('cao', 'gato', 'outro')),
  sex VARCHAR(10) CHECK (sex IN ('macho', 'femea')),
  age_label VARCHAR(40),
  size VARCHAR(10) CHECK (size IN ('pequeno', 'medio', 'grande')),
  description VARCHAR(1500) NOT NULL,
  city VARCHAR(100) NOT NULL DEFAULT 'Três Marias, MG',
  -- disponivel e reservado aparecem no site; adotado entra só nas estatísticas; oculto some.
  status VARCHAR(12) NOT NULL DEFAULT 'disponivel' CHECK (status IN ('disponivel', 'reservado', 'adotado', 'oculto')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fase 6: faixa de idade, usada no filtro da lista de pets. Pets antigos ficam NULL (aparecem sem filtro de faixa).
ALTER TABLE pets ADD COLUMN IF NOT EXISTS age_band VARCHAR(10) CHECK (age_band IN ('filhote', 'jovem', 'adulto', 'idoso'));

-- Fotos (guardadas no próprio PostgreSQL) ------------------------------------------------
-- Cada foto pertence a um pet (até 4, a ordem vem de position) ou a uma ocorrência de achados e perdidos (1).
-- O navegador envia JPEG já reduzido; o servidor confere o formato e serve em /media/<id>.
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  pet_id TEXT REFERENCES pets(id) ON DELETE CASCADE,
  report_id TEXT,
  position SMALLINT NOT NULL DEFAULT 0,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((pet_id IS NOT NULL AND report_id IS NULL) OR (pet_id IS NULL AND report_id IS NOT NULL))
);

-- Interesses de adoção -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS adoptions (
  id TEXT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  city VARCHAR(100) NOT NULL,
  message VARCHAR(1000) NOT NULL,
  pet VARCHAR(80) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS pet_id TEXT REFERENCES pets(id) ON DELETE SET NULL;
ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS status VARCHAR(12) NOT NULL DEFAULT 'novo' CHECK (status IN ('novo', 'em-contato', 'concluida', 'recusada'));
-- Moderação de adoção: 'aprovada' fica entre Novo e Adoção concluída. O motivo é interno: o adotante nunca o vê.
ALTER TABLE adoptions DROP CONSTRAINT IF EXISTS adoptions_status_check;
ALTER TABLE adoptions ADD CONSTRAINT adoptions_status_check CHECK (status IN ('novo', 'em-contato', 'aprovada', 'concluida', 'recusada'));
ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS moderation_note VARCHAR(500);
ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ;

-- Fase 2: perguntas para a triagem. Ficam NULL nos pedidos antigos (feitos antes do formulário completo).
ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS housing VARCHAR(20) CHECK (housing IN ('casa-quintal', 'casa-sem-quintal', 'apartamento', 'sitio'));
ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS other_pets VARCHAR(12) CHECK (other_pets IN ('nao', 'caes', 'gatos', 'caes-gatos', 'outros'));
ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS has_children BOOLEAN;
ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS family_agrees VARCHAR(14) CHECK (family_agrees IN ('sim', 'moro-sozinho', 'ainda-nao'));
ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS accepted_commitment BOOLEAN;

-- Achados e perdidos ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  status VARCHAR(20) NOT NULL CHECK (status IN ('perdido', 'encontrado')),
  name VARCHAR(100) NOT NULL,
  animal VARCHAR(40) NOT NULL,
  location VARCHAR(150) NOT NULL,
  description VARCHAR(1000) NOT NULL,
  photo TEXT,
  date DATE NOT NULL,
  date_label VARCHAR(40) NOT NULL DEFAULT 'agora',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE reports ADD COLUMN IF NOT EXISTS photo TEXT;
-- Telefone de contato exibido publicamente no card (quem publica concorda no formulário).
ALTER TABLE reports ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(30);
-- Ocorrências entram publicadas; o painel pode ocultar (hidden) ou marcar como resolvida.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;

-- A foto de uma ocorrência some junto com ela. (Fica aqui porque a tabela reports precisa existir antes.)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'photos_report_id_fkey') THEN
    ALTER TABLE photos ADD CONSTRAINT photos_report_id_fkey FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE;
  END IF;
END $$;

-- Doações por PIX manual -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS donations (
  id TEXT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(254) NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Só 'confirmada' entra nos números públicos. Quem confirma é o moderador, no painel.
ALTER TABLE donations ADD COLUMN IF NOT EXISTS status VARCHAR(12) NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'confirmada', 'cancelada'));
ALTER TABLE donations ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;

-- WikiPet ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wiki_articles (
  id TEXT PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  category VARCHAR(20) NOT NULL CHECK (category IN ('saude', 'cuidados', 'adocao', 'direitos')),
  author VARCHAR(100) NOT NULL,
  summary VARCHAR(1000) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Artigos só aparecem no site depois de aprovados no painel.
ALTER TABLE wiki_articles ADD COLUMN IF NOT EXISTS status VARCHAR(12) NOT NULL DEFAULT 'em-analise' CHECK (status IN ('em-analise', 'aprovado'));

-- Depoimentos ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS testimonials (
  id TEXT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  role VARCHAR(120) NOT NULL,
  text VARCHAR(2000) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'em-analise' CHECK (status IN ('em-analise', 'aprovado')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Parceiros (ONGs, protetores e clínicas) ------------------------------------------------
CREATE TABLE IF NOT EXISTS partners (
  id TEXT PRIMARY KEY,
  organization VARCHAR(120) NOT NULL,
  partner_type VARCHAR(10) NOT NULL CHECK (partner_type IN ('ong', 'clinica')),
  phone VARCHAR(30) NOT NULL,
  location VARCHAR(150) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'novo' CHECK (status IN ('novo', 'em-contato', 'ativo', 'descartado')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Voluntários ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS volunteers (
  id TEXT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  city VARCHAR(100) NOT NULL,
  message VARCHAR(500),
  status VARCHAR(12) NOT NULL DEFAULT 'novo' CHECK (status IN ('novo', 'em-contato', 'ativo', 'descartado')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Mensagens do formulário de contato (Fase 3). Guardamos só o necessário para responder.
CREATE TABLE IF NOT EXISTS contact_messages (
  id TEXT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(254) NOT NULL,
  subject VARCHAR(20) NOT NULL CHECK (subject IN ('duvida', 'adocao', 'doacao', 'ocorrencia', 'parceria', 'privacidade', 'outro')),
  message VARCHAR(1500) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'nova' CHECK (status IN ('nova', 'respondida', 'arquivada')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Sessões de login ----------------------------------------------------------------------------
-- Guardamos só o hash (SHA-256) do token: quem lê o banco não consegue usar a sessão de ninguém.
-- Como ficam no banco, reiniciar o servidor não desloga o moderador.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Conta de visitante (Fase 4) -------------------------------------------------------------
-- Contas novas nascem com pending_confirmation = TRUE e só entram depois de confirmar o e-mail.
-- Contas antigas (inclusive a do moderador) ficam com FALSE, então continuam valendo.
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_confirmation BOOLEAN NOT NULL DEFAULT FALSE;

-- Links de uso único (confirmar o e-mail). Guardamos só o hash do token, como nas sessões.
CREATE TABLE IF NOT EXISTS account_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose VARCHAR(20) NOT NULL CHECK (purpose IN ('confirmar-email', 'redefinir-senha')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Troca de senha (Fase 4) usa a mesma tabela, com o propósito 'redefinir-senha'. CREATE TABLE IF NOT EXISTS
-- não muda uma tabela que já existe, então a regra antiga é trocada aqui (idempotente).
ALTER TABLE account_tokens DROP CONSTRAINT IF EXISTS account_tokens_purpose_check;
ALTER TABLE account_tokens ADD CONSTRAINT account_tokens_purpose_check CHECK (purpose IN ('confirmar-email', 'redefinir-senha'));

-- Pedidos ligados à conta de quem os enviou. Nulo = enviado sem login (como antes).
-- Se a conta for excluída, o pedido fica sem vínculo, e o conteúdo segue a regra de 12 meses.
ALTER TABLE adoptions ADD COLUMN IF NOT EXISTS user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS user_id TEXT REFERENCES users(id) ON DELETE SET NULL;

-- Aceite da newsletter (Fase 4): quando a pessoa marcou a caixa. Cadastros antigos ficam sem data (NULL).
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ;

-- Dupla confirmação da newsletter (11/11/2026): o e-mail só entra na lista depois do link. Quem já tinha aceite antes
-- dessa regra (e nunca recebeu link, por isso sem hash) passa a confirmado. Cadastros antigos sem aceite ficam sem
-- confirmação até pedirem de novo. A guarda "hash IS NULL" faz esta linha rodar só nas linhas antigas: uma inscrição
-- nova com link pendente nunca é confirmada sozinha no próximo boot.
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS confirm_token_hash VARCHAR(64);
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS confirm_expires_at TIMESTAMPTZ;
UPDATE newsletter SET confirmed_at = consent_at
  WHERE confirmed_at IS NULL AND consent_at IS NOT NULL AND confirm_token_hash IS NULL;
CREATE INDEX IF NOT EXISTS newsletter_confirm_token_idx ON newsletter (confirm_token_hash);

-- Prazo de 30 dias para confirmar a newsletter (10/12/2026): a data do último pedido de confirmação. Os pedidos que já
-- existiam ganham a data aproximada (o link vale 7 dias, então o envio foi ~7 dias antes do vencimento; ou a data do aceite).
-- Quem nunca recebeu pedido e não tem aceite fica sem data, e não é apagado.
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS confirmation_requested_at TIMESTAMPTZ;
UPDATE newsletter SET confirmation_requested_at = COALESCE(confirm_expires_at - INTERVAL '7 days', consent_at)
  WHERE confirmed_at IS NULL AND confirmation_requested_at IS NULL AND (confirm_expires_at IS NOT NULL OR consent_at IS NOT NULL);

-- Índices ---------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS adoptions_user_idx ON adoptions (user_id);
CREATE INDEX IF NOT EXISTS reports_user_idx ON reports (user_id);
CREATE INDEX IF NOT EXISTS contact_messages_user_idx ON contact_messages (user_id);
CREATE INDEX IF NOT EXISTS pets_status_created_idx ON pets (status, created_at DESC);
CREATE INDEX IF NOT EXISTS photos_pet_idx ON photos (pet_id, position);
CREATE INDEX IF NOT EXISTS photos_report_idx ON photos (report_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS adoptions_created_at_idx ON adoptions (created_at DESC);
CREATE INDEX IF NOT EXISTS adoptions_pet_id_idx ON adoptions (pet_id);
CREATE INDEX IF NOT EXISTS reports_created_at_idx ON reports (created_at DESC);
CREATE INDEX IF NOT EXISTS donations_status_idx ON donations (status, created_at DESC);
CREATE INDEX IF NOT EXISTS wiki_articles_created_at_idx ON wiki_articles (created_at DESC);
CREATE INDEX IF NOT EXISTS wiki_articles_status_idx ON wiki_articles (status);
CREATE INDEX IF NOT EXISTS testimonials_created_at_idx ON testimonials (created_at DESC);
CREATE INDEX IF NOT EXISTS partners_created_at_idx ON partners (created_at DESC);
CREATE INDEX IF NOT EXISTS volunteers_created_at_idx ON volunteers (created_at DESC);
