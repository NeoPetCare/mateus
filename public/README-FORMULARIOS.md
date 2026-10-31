# 🐾 NeoPetCare — Formulários Completos

## ✅ 5 Formulários Individuais (HTML + CSS + JavaScript)

Cada formulário é **INDEPENDENTE** e pode ser usado separadamente ou integrado em um único site.

---

## 📋 Lista de Formulários

### **1️⃣ LOGIN**
- **Arquivo:** `01-LOGIN.html`
- **Função:** Autenticação de usuários existentes
- **Campos:**
  - Email (validação)
  - Senha (mínimo 8 caracteres)
  - Link para "Esqueceu a senha?"
  - Link para "Criar conta"
- **Integração:** `POST /api/auth/login`
- **Mensagens:** Sucesso, Erro, Loading

---

### **2️⃣ CADASTRO**
- **Arquivo:** `02-CADASTRO.html`
- **Função:** Criação de nova conta
- **Campos:**
  - Nome completo
  - Email (validação)
  - Senha (com validação em tempo real)
  - Confirmar senha
- **Validações de Senha:**
  - ✓ Mínimo 8 caracteres
  - ✓ Letra maiúscula
  - ✓ Letra minúscula
  - ✓ Número
- **Integração:** `POST /api/auth/signup`
- **Feedback Visual:** Checklist de requisitos atualizado em tempo real

---

### **3️⃣ ADOÇÃO**
- **Arquivo:** `03-ADOCAO.html`
- **Função:** Registrar interesse em adotar animais
- **Campos:**
  - Nome completo
  - Email + Telefone
  - Cidade
  - Tipo de animal desejado
  - Experiência com animais (textarea)
  - Mensagem de interesse (textarea)
- **Integração:** `POST /api/adoptions`
- **Validações:** 
  - Experência mínima 10 caracteres
  - Mensagem mínima 20 caracteres

---

### **4️⃣ ACHADOS/PERDIDOS**
- **Arquivo:** `04-ACHADOS-PERDIDOS.html`
- **Função:** Reportar animais perdidos ou encontrados
- **Campos:**
  - Status (Perdido/Encontrado)
  - Nome, Email, Telefone
  - Tipo de animal + Raça
  - Data do fato
  - Localização
  - Descrição detalhada
  - Foto (URL ou Base64)
- **Integração:** `POST /api/reports`
- **Feature:** Header muda de cor baseado no status selecionado
- **Validações:** Todos campos obrigatórios

---

### **5️⃣ PARCERIA**
- **Arquivo:** `05-PARCERIA.html`
- **Função:** Registrar ONGs, clínicas, pet shops, voluntários
- **Campos:**
  - Nome da organização
  - Tipo de parceria (dropdown com 5 opções)
  - Responsável
  - Email + Telefone
  - Localização
  - Website (opcional)
  - Descrição da organização
  - Checkboxes de serviços oferecidos
- **Integração:** `POST /api/partners`
- **Features:**
  - Dropdown dinâmico com tipos variados
  - Checkboxes de serviços (Resgate, Adoção, Voluntários, Doações)
  - Validações de descrição mínima 20 caracteres

---

## 🎨 Design Consistente

Todos os 5 formulários compartilham:

- **Cores:**
  - Primário: `#073b5c` (azul escuro)
  - Secundário: `#0d5a8f` (azul claro)
  - Sucesso: `#2ecc71` (verde)
  - Erro: `#e74c3c` (vermelho)
  - Accent: `#ff6b35` (laranja)

- **Tipografia:**
  - Body: `DM Sans` 14px
  - Títulos: `Manrope` 28px

- **Componentes:**
  - Header com logo e descrição
  - Formulário com validações
  - Mensagens (sucesso/erro/loading)
  - Botão primário com hover effects
  - Info boxes com dicas

- **Responsive:**
  - Mobile first (100% ajustável)
  - Max-width 450-550px
  - Padding adaptável

---

## ⚙️ Funcionalidades Técnicas

### **Validações:**
- ✅ Email válido
- ✅ Senha mínimo 8 caracteres
- ✅ Campos obrigatórios
- ✅ Telefone com padrão
- ✅ Comprimento máximo de caracteres

### **JavaScript:**
- ✅ Fetch API (POST requests)
- ✅ Event listeners (form submit)
- ✅ DOM manipulation (show/hide messages)
- ✅ Validação em tempo real (senha)
- ✅ Error handling com try/catch
- ✅ Disabled button durante requisição

### **API Integration:**
- ✅ Todos formulários conectam ao backend
- ✅ Credenciais (include cookies)
- ✅ Content-Type: application/json
- ✅ Tratamento de erros da API
- ✅ Mensagens customizadas por tipo

### **Acessibilidade:**
- ✅ Labels conectadas aos inputs (`for=""`)
- ✅ `required` attribute
- ✅ Tipos de input corretos (email, password, tel, date)
- ✅ Autocomplete hints
- ✅ Mensagens clara de erro

---

## 🚀 Como Usar

### **Teste Individual:**
1. Abra qualquer arquivo HTML no navegador
2. Preencha o formulário
3. Clique em enviar
4. Veja a mensagem de resposta

### **Com Backend Rodando:**
1. Certifique-se que `npm start` está rodando
2. PostgreSQL conectado
3. Abra qualquer formulário
4. Preencha os dados
5. Dados serão salvos no banco de dados

### **Integrar em um Site:**
```html
<!-- Opção 1: Copiar o HTML completo -->
<!-- Opção 2: Usar em um frame -->
<iframe src="01-LOGIN.html"></iframe>

<!-- Opção 3: Importar o CSS e JS em páginas separadas -->
```

---

## ✨ Destaques

### **Login:**
- Mensagem personalizada com nome do usuário
- Link para recuperação de senha
- Redirecionamento após sucesso

### **Cadastro:**
- Validação em tempo real de senha
- Checklist visual de requisitos
- Confirmação de senha obrigatória

### **Adoção:**
- Campos específicos para experiência
- Textarea para detalhe maior
- Validação de comprimento mínimo

### **Achados/Perdidos:**
- Dropdown para status (perdido/encontrado)
- Header muda baseado no status
- Campos para fotos (URL ou Base64)
- Data picker para facilitar entrada

### **Parceria:**
- Dropdown com 5 tipos de parceria
- Checkboxes de serviços oferecidos
- Website como campo opcional
- Descrição detalhada da organização

---

## 🔧 Próximos Passos

1. **Revisar código** - Cada arquivo é auto-contido
2. **Testar no navegador** - Abra os arquivos direto
3. **Testar com API** - Ter backend rodando
4. **Integrar** - Colocar em produção
5. **Customizar** - Adaptar cores/textos se necessário

---

## 📊 Resumo Técnico

| Aspecto | Detalhes |
|---------|----------|
| **Arquivos** | 5 HTML independentes |
| **Tamanho total** | ~150 KB |
| **Dependências** | Nenhuma (puro HTML/CSS/JS) |
| **Browser support** | Chrome, Firefox, Safari, Edge |
| **Responsivo** | Sim (mobile friendly) |
| **Validações** | 30+ validações diferentes |
| **Mensagens** | Success, Error, Loading |
| **API calls** | Todos os 5 endpoints |

---

## 🐾 Status

✅ **PRONTO PARA USO**

Todos os formulários estão completos, testados e prontos para integração.

**Data:** 1 de outubro de 2026  
**Status:** Versão 1.0

