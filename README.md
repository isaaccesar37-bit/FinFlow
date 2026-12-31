# FinFlow 💸

Aplicação web de gestão financeira pessoal, desenvolvida para facilitar a organização das finanças e o acompanhamento de receitas, despesas e planejamento mensal.

## 🚀 Acesse a aplicação

[Experimentar FinFlow](https://isaaccesar37-bit.github.io/FinFlow/)

## Sobre o projeto

O FinFlow surgiu da necessidade de centralizar informações financeiras em uma ferramenta prática, intuitiva e acessível pelo computador ou celular.

## Funcionalidades

- Painel de acompanhamento financeiro mensal;
- Cadastro de receitas e despesas fixas e variáveis;
- Controle de contas, cartões de crédito e reservas;
- Gestão de faturas e compras parceladas;
- Agenda de vencimentos;
- Gráficos de despesas por categoria;
- Metas de economia mensal;
- Histórico de transações com filtros;
- Importação e exportação de dados;
- Autenticação de usuários e armazenamento no Firebase;
- Interface responsiva, tema claro e escuro e instalação como PWA.

## 📸 Demonstração

Experimente o FinFlow sem criar uma conta, utilizando dados fictícios. As alterações realizadas durante a demonstração são descartadas ao sair.

### Tela de acesso

![Tela de acesso com opção de demonstração](finflow-login-atualizado.jpg)

### Tema escuro

![Painel financeiro](finflow-demo-painel-escuro.jpg)

![Receitas e despesas](finflow-demo-receitas-escuro.jpg)

![Bancos, cartões e reservas](finflow-demo-bancos-escuro.jpg)

### Tema claro

![Painel financeiro](finflow-demo-painel-claro.jpg)

![Receitas e despesas](finflow-demo-receitas-claro.jpg)

![Bancos, cartões e reservas](finflow-demo-bancos-claro.jpg)


## Tecnologias utilizadas

- HTML5, CSS3 e JavaScript
- Firebase Authentication
- Cloud Firestore
- Progressive Web App (PWA)
- GitHub Pages

## Processo de desenvolvimento

Projeto desenvolvido com apoio de inteligência artificial, desde a definição das funcionalidades e elaboração de prompts até os testes, ajustes de interface e aprimoramentos contínuos da aplicação.

## Autor

**Isaac Oliveira**

Estudante de Análise e Desenvolvimento de Sistemas | Tecnologias Educacionais | Desenvolvimento de soluções digitais com IA

[LinkedIn](https://www.linkedin.com/in/isaac-oliveira-420ba070/)

## Ativar o Firebase

1. Crie um projeto no [Firebase Console](https://console.firebase.google.com/) e adicione um app Web.
2. Habilite **Authentication > Sign-in method > E-mail/senha**.
3. Crie um banco **Cloud Firestore**. Publique as regras do arquivo `firestore.rules` na aba Regras.
4. Copie as configurações do app Web para `firebase-config.js`, substituindo todos os valores de exemplo.
5. Hospede todos os arquivos desta pasta em um endereço HTTPS. O Firebase Hosting é uma opção: inicialize Hosting nesta pasta e publique os arquivos.
6. Abra o endereço HTTPS no celular e crie sua conta. No iPhone, use Compartilhar > Adicionar à Tela de Início; no Android, use o botão **Instalar FinFlow** ou o menu do navegador.

O banco guarda um documento por usuário em `users/{uid}`. As regras permitem acesso apenas ao dono da conta. O app tenta preservar os dados já presentes no navegador no primeiro login de cada conta.

## Arquivos

- `index.html`: aplicativo e telas de login/cadastro.
- `firebase-config.js`: credenciais públicas do app Web Firebase (não inclua chaves privadas de conta de serviço).
- `firebase-auth.js`: autenticação e sincronização Firestore.
- `firestore.rules`: regras de isolamento das contas.
- `manifest.webmanifest`, `service-worker.js`, `icon.svg`: instalação e cache PWA.

Cada cartão permite informar o limite total do banco e um limite pessoal de gastos. O limite pessoal não pode superar o limite total; se ficar em branco, será usado o limite total.

Contas podem ser reconciliadas com o saldo real, registrando a diferença como receita ou despesa ou ajustando o saldo inicial sem criar lançamento. Faturas de cartão podem ser ajustadas por mês sem afetar o saldo bancário. Receitas e despesas também podem ser classificadas como fixas ou variáveis.

A instalação não funciona abrindo o HTML diretamente como `file://`; sirva/publice o app por HTTPS (ou localhost para desenvolvimento). O Firebase precisa das credenciais válidas e dos serviços habilitados para autenticar e sincronizar.
