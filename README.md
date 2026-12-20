# 💈 Projeto Barbearia — Aplicativo Completo de Agendamento

Aplicativo web **completo, responsivo e instalável (PWA)** para agendamento de barbearia, com site para o cliente e painel administrativo protegido por senha. Roda localmente com **Node.js puro** — sem dependências externas, sem `npm install` e sem banco de dados externo.

---

## ✨ Funcionalidades

### Site do cliente (`/`)
- **Agendamento em 4 passos**: serviço → profissional → dia/horário → dados pessoais.
- **Horários em tempo real**: calculados conforme duração do serviço, expediente da barbearia, dias de atendimento do profissional, antecedência mínima e agendamentos já ocupados.
- **Confirmação imediata** com código de 6 caracteres.
- **Adicionar ao calendário** (arquivo `.ics` compatível com Google Calendar, iPhone e Android).
- **Avisar no WhatsApp** com mensagem pronta (quando o WhatsApp da barbearia está configurado).
- **Meus agendamentos**: consulta por código ou telefone e cancelamento pelo próprio cliente.
- Página com endereço, telefone, Instagram, WhatsApp e horário de funcionamento.
- **PWA**: pode ser instalado na tela inicial do celular e funciona com cache offline para a interface (as ações de agendamento precisam de conexão com o servidor).

### Painel administrativo (`/admin`)
- Login com senha (hash `scrypt`, sessão com expiração e bloqueio após 5 tentativas erradas).
- **Visão geral**: atendimentos de hoje, faturamento do dia, próximos horários, concluídos e agenda do dia.
- **Agendamentos**: filtros por data, status e busca (nome, telefone, código, serviço); alterar status (Agendado, Concluído, Cancelado, Não compareceu), remarcar com validação de conflitos e excluir.
- **Serviços**: criar, editar, ativar/desativar e excluir (nome, descrição, preço, duração).
- **Profissionais**: criar, editar, ativar/desativar e excluir (especialidade, apresentação, cor do avatar e dias de atendimento).
- **Horários & configurações**: dados da barbearia, intervalo entre horários, expediente de cada dia da semana e **alteração da senha**.

### Técnico
- API REST em Node.js com validação de dados e prevenção de agendamento duplicado no mesmo horário (HTTP 409).
- Persistência em arquivo JSON com escrita atômica (`data/db.json`).
- Dados de exemplo (serviços, profissionais e 2 agendamentos futuros) criados automaticamente na primeira execução.
- 44 testes automatizados de API (`npm test`).
- Design mobile-first, tema escuro premium, acessível e com suporte a `prefers-reduced-motion`.

---

## 🚀 Como rodar

Requisitos: **Node.js 18 ou superior** (testado com Node 22).

```bash
cd /root/projetoBarbearia
npm start
```

Depois abra no navegador:

| Endereço | Descrição |
|---|---|
| `http://localhost:3000` | Site do cliente |
| `http://localhost:3000/admin` | Painel administrativo |

> Em Termux/celular, acesse pelo próprio navegador do aparelho usando `http://localhost:3000`. Para acessar de outro dispositivo na mesma rede Wi-Fi, use `http://IP-DO-APARELHO:3000` (descubra o IP com `ip addr` ou `ifconfig`).

### Senha inicial do painel

```
barbearia123
```

**Altere a senha no primeiro acesso** em **Horários & configurações → Senha de acesso**. A senha é salva com hash seguro no banco local.

### Variáveis de ambiente (opcionais)

```bash
PORT=8080 npm start                 # muda a porta (padrão: 3000)
HOST=127.0.0.1 npm start            # restringe a conexões locais
ADMIN_PASSWORD=minhasenha npm start # senha usada na CRIAÇÃO inicial do banco
DATA_FILE=/caminho/db.json npm start # caminho alternativo do banco
```

`ADMIN_PASSWORD` só é considerada quando o banco é criado pela primeira vez. Depois disso, a senha é a que estiver salva pelo painel.

---

## 📱 Instalar como aplicativo (PWA)

- **No próprio celular (Termux)**: abra `http://localhost:3000` no Chrome, toque no menu `⋮` → **Instalar app** / **Adicionar à tela inicial**.
- **Em outro dispositivo via rede local**: a instalação como PWA exige HTTPS ou `localhost`; por HTTP normal o site funciona no navegador, mas o botão de instalação pode não aparecer.
- O botão **Instalar app** aparece no topo do site quando o navegador permite a instalação.

---

## 📂 Estrutura do projeto

```
projetoBarbearia/
├── server.js                 # Servidor HTTP + API REST + autenticação
├── package.json              # Scripts npm (start, dev, test, reset)
├── README.md
├── .gitignore
├── lib/
│   ├── store.js              # Banco JSON, seed, senhas e utilitários
│   └── booking.js            # Regras de horários, disponibilidade e conflitos
├── public/
│   ├── index.html            # Site do cliente
│   ├── admin.html            # Painel administrativo
│   ├── manifest.webmanifest  # Manifest PWA
│   ├── sw.js                 # Service worker (cache offline)
│   ├── css/styles.css        # Estilos responsivos (cliente + admin)
│   ├── js/common.js          # Utilidades compartilhadas
│   ├── js/index.js           # Lógica do site do cliente
│   ├── js/admin.js           # Lógica do painel administrativo
│   └── assets/               # Logo SVG e ícones PNG (192 e 512)
├── scripts/
│   └── reset.js              # Restaura os dados de exemplo
├── tests/
│   └── smoke.test.js         # Testes automatizados de API
└── data/
    └── db.json               # Criado automaticamente na primeira execução
```

---

## 💾 Dados, backup e reset

- Todos os dados ficam em **`data/db.json`** (agendamentos, serviços, profissionais e configurações).
- **Backup**: copie o arquivo `data/db.json` quando o servidor estiver parado.
- **Restaurar**: coloque o arquivo de backup de volta em `data/db.json`.
- **Resetar para os dados de exemplo** (apaga tudo, pare o servidor antes):

```bash
npm run reset            # pede confirmação (digite SIM)
npm run reset -- --force # sem confirmação
npm start                # ao subir, recria os dados de exemplo
```

---

## 🧪 Testes

```bash
npm test
```

Os testes sobem um servidor temporário em outra porta com um banco descartável e verificam: páginas estáticas, configuração pública, disponibilidade, criação de agendamento, bloqueio de conflito, consulta e cancelamento, autenticação, gestão de serviços/profissionais, remarcação, configurações, troca de senha e logout.

---

## ⚠️ Observações importantes

- **Pagamento não está integrado**: o valor é exibido e registrado, mas o pagamento é combinado presencialmente.
- **Notificações**: o envio de mensagens é feito por links do WhatsApp; não há envio automático de SMS/e-mail.
- **Sessão do painel**: os tokens ficam em memória; reiniciar o servidor exige novo login.
- **Fuso horário**: usa o relógio do aparelho onde o servidor roda.
- **Uso local**: foi projetado para uma única barbearia e uso local/rede interna. Para publicar na internet, coloque atrás de um proxy HTTPS (ex.: Caddy/Nginx) e faça backup periódico do `db.json`.
- Mantenha o terminal do servidor aberto enquanto quiser que o app fique disponível; no Termux, considere usar `termux-wake-lock` para evitar que o Android suspenda o processo.

---

Feito com Node.js puro, HTML, CSS e JavaScript — sem dependências externas. 💈
