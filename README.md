# Hubb

Aplicativo desktop de comunidade com uma interface inspirada em apps de chat. A instalação começa vazia: sem pessoas, DMs, mensagens ou canais de demonstração.

## Abrir como aplicativo desktop

1. Instale Node.js 18 ou superior.
2. Na pasta do projeto, execute `npm install` uma vez.
3. Execute `npm start` para abrir o Hubb numa janela maximizada.
4. Escolha um nome de usuário, use `+` na barra lateral para criar uma comunidade e crie canais dentro dela.

O servidor local inicia junto com o Electron. Os dados do app desktop ficam na pasta de dados do usuário do sistema.

## Abrir no navegador

Execute `npm run web` e abra `http://localhost:3000`. Nesse modo, os arquivos de dados ficam na pasta do projeto. Abra o endereço em outro navegador ou dispositivo da mesma rede para conversar com outros perfis.

## Publicar na internet

O projeto inclui um blueprint gratuito para o Render. Envie o projeto para um repositório privado, crie uma conta no Render e use **New > Blueprint** para conectar esse repositório e publicar o serviço `hubb`. O blueprint inicia o servidor web e configura a verificação de saúde. No plano gratuito, o serviço pode dormir quando não estiver sendo usado e os arquivos locais não são persistentes: contas, comunidades e mensagens podem ser apagadas após reinicializações ou novas publicações.

Depois que o Render mostrar o endereço HTTPS do serviço, compartilhe esse endereço com as pessoas. Cada pessoa cria uma conta com nome exclusivo e senha de pelo menos 12 caracteres. Não reutilize senhas importantes: atualmente não há recuperação de senha, verificação de e-mail ou moderação. Os perfis antigos sem senha não são contas válidas na publicação; a instância hospedada começa com dados próprios.

Não remova a autenticação antes de publicar: contas protegidas por senha impedem que visitantes se passem por outros perfis. Para manter dados após reinicializações, será necessário migrar para uma hospedagem com armazenamento persistente, que pode ter cobrança. O Hubb ainda é um protótipo para grupos pequenos, sem proteção contra abuso completa ou serviço TURN para chamadas em redes restritas.

Também é possível abrir `index.html` diretamente. Esse modo salva comunidades, canais, mensagens, cor e foto apenas neste navegador; amigos, mensagens diretas e chamadas precisam do servidor iniciado com `npm run web` ou `npm start`.
O compartilhamento de tela não funciona ao abrir o arquivo diretamente (`file://`); use `npm run web` em `http://localhost:3000` ou abra o aplicativo com `npm start`.
Para testar sem instalar Node.js, execute `iniciar-teste-local.bat`. Ele abre uma prévia local em `http://127.0.0.1:4173` com uma comunidade e uma sala de voz de teste. Essa prévia não inclui sinalização entre participantes, portanto não permite conversar por voz nem validar o áudio recebido. Para áudio de uma guia, abra o Hubb no mesmo navegador que contém a guia de origem; no seletor, escolha a guia que está tocando som e marque “Compartilhar áudio da guia”. Ao compartilhar a tela inteira no app desktop, escolha o áudio no seletor nativo; na seleção de uma janela no app desktop, use a caixa de áudio. Se a captura de áudio falhar, é possível continuar somente com vídeo pelo botão de recuperação. Para testar o áudio de voz de ponta a ponta, inicie o servidor com `npm run web` e conecte duas pessoas à mesma sala de voz. A qualidade pode ser selecionada entre 480p, 720p, 1080p, 1440p e 4K, conforme os limites da tela, do navegador e da conexão. Mantenha a janela do PowerShell aberta durante o teste.

## O que funciona

- Comunidades e canais de texto criados e salvos localmente.
- Cargos hierárquicos por comunidade, com o dono no topo, atribuição a membros e permissões de leitura, mensagens e voz, incluindo sobrescritas por canal controladas pelo dono.
- Foto de perfil e cor de destaque personalizáveis nas configurações.
- Mensagens em tempo real e histórico persistente.
- Contas com senha, presença online, pedidos de amizade e lista de amigos.
- Mensagens diretas persistentes entre perfis.
- Reações e anexos de até 4 MB.
- Busca de amigos, seletor de emoji e envio de GIFs nos canais de texto.
- Chamada de voz e vídeo entre pessoas no mesmo canal, usando WebRTC.
- Controles locais para silenciar e ajustar o volume da voz de cada participante; o volume da transmissão é independente. Quem transmite não ouve uma cópia local do áudio enviado.
- Compartilhamento de janelas e tela durante chamadas, com opção de assistir à transmissão em tela cheia; ao encerrar, o vídeo e o áudio compartilhados são removidos para os demais participantes. No navegador, a seleção usa o seletor nativo do sistema.

## Limites atuais

Contas não têm verificação de e-mail nem recuperação de senha. Comunidades neste protótipo não têm moderação ou instalador distribuível. Chamadas usam STUN público; algumas redes exigem um servidor TURN para atravessar NAT/firewalls.
