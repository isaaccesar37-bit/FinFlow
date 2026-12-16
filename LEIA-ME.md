# FinFlow

Versão web com login e cadastro por e-mail/senha, sincronização privada pelo Cloud Firestore e suporte para instalação como PWA em celulares. Cada conta nova começa sem lançamentos, bancos ou cartões, com saldo e meta de gastos zerados. Contas já existentes mantêm os dados salvos.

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
