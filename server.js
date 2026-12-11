const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { PERMISSIONS, PERMISSION_IDS, createEveryoneRole, normalizeServerRoles, sortedRoles, effectivePermissions } = require("./roles");

const root = __dirname;
const dataRoot = process.env.HUBB_DATA_DIR || root;
fs.mkdirSync(dataRoot, { recursive: true });
const port = process.env.PORT ? Number(process.env.PORT) : 3000;
const host = process.env.HOST || "0.0.0.0";
const channelsPath = path.join(dataRoot, "channels.json");
const serversPath = path.join(dataRoot, "servers.json");
const messagesPath = path.join(dataRoot, "messages.json");
const usersPath = path.join(dataRoot, "users.json");
const friendsPath = path.join(dataRoot, "friends.json");
const dmsPath = path.join(dataRoot, "direct-messages.json");
const maxFrameBytes = 6 * 1024 * 1024;
const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8" };
const publicFiles = new Set(["index.html", "styles.css", "friends.css", "app.js"]);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(temporary, file);
}
const savedChannels = readJson(channelsPath, []);
let savedServers = readJson(serversPath, []);
if (!savedServers.length && savedChannels.length) {
  const serverId = "minha-comunidade";
  savedServers = [{ id: serverId, name: "Minha comunidade", channels: savedChannels.map((channel) => ({ ...channel, serverId })) }];
  writeJson(serversPath, savedServers);
}
const servers = new Map(savedServers.map((server) => [server.id, server]));
const channels = new Map([...servers.values()].flatMap((server) => server.channels.map((channel) => [channel.id, channel])));
const history = readJson(messagesPath, {});
const users = readJson(usersPath, []);
const relationships = readJson(friendsPath, { friends: {}, requests: {} });
const directMessages = readJson(dmsPath, {});
const clients = new Set();
const voiceRoomStartedAt = new Map();
const authAttempts = new Map();
const authWindowMs = 15 * 60 * 1000;
const authMaxAttempts = 20;
const sessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
for (const id of channels.keys()) history[id] ||= [];

function persistMessages() { writeJson(messagesPath, history); }
function persistChannels() { writeJson(channelsPath, [...channels.values()]); }
function persistServers() { writeJson(serversPath, [...servers.values()]); }
function persistUsers() { writeJson(usersPath, users); }
function persistFriends() { writeJson(friendsPath, relationships); }
function persistDms() { writeJson(dmsPath, directMessages); }
function keyName(name) { return String(name).trim().toLocaleLowerCase("pt-BR"); }
function cleanName(value, max = 24) { return String(value || "").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, max); }
function hashSessionToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }
function allowAuthAttempt(address) {
  const now = Date.now();
  const attempt = authAttempts.get(address);
  if (!attempt || now - attempt.startedAt >= authWindowMs) {
    authAttempts.set(address, { startedAt: now, count: 1 });
    return true;
  }
  if (attempt.count >= authMaxAttempts) return false;
  attempt.count++;
  return true;
}
function setPassword(user, password) {
  const salt = crypto.randomBytes(16);
  user.passwordSalt = salt.toString("hex");
  user.passwordHash = crypto.scryptSync(password, salt, 64).toString("hex");
}
function verifyPassword(user, password) {
  if (!user?.passwordSalt || !user?.passwordHash) return false;
  const expected = Buffer.from(user.passwordHash, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(user.passwordSalt, "hex"), 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
function slug(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "canal";
}
function findUser(value) { return users.find((user) => keyName(user.name) === keyName(value)); }
function onlineNames() { return [...new Set([...clients].filter((client) => client.username).map((client) => client.username))]; }
let serverDataNeedsSave = false;
for (const server of servers.values()) {
  if (!server.owner) {
    server.owner = server.createdBy || users[0]?.name || "";
    serverDataNeedsSave = true;
  }
  if (!Array.isArray(server.channels)) {
    server.channels = [];
    serverDataNeedsSave = true;
  }
  if (typeof server.inviteCode !== "string" || !/^[a-f0-9]{48}$/i.test(server.inviteCode)) {
    server.inviteCode = crypto.randomBytes(24).toString("hex");
    serverDataNeedsSave = true;
  }
  if (normalizeServerRoles(server)) serverDataNeedsSave = true;
  if (server.owner && !server.members.some((name) => keyName(name) === keyName(server.owner))) {
    server.members.push(server.owner);
    serverDataNeedsSave = true;
  }
}
if (serverDataNeedsSave) writeJson(serversPath, [...servers.values()]);
function isServerOwner(server, username) {
  return !!server?.owner && keyName(server.owner) === keyName(username);
}
function isServerMember(server, username) {
  return isServerOwner(server, username) || !!server?.members?.some((name) => keyName(name) === keyName(username));
}
function addServerMember(server, username) {
  if (!server || !username || server.members.some((name) => keyName(name) === keyName(username))) return false;
  server.members.push(username);
  return true;
}
function hasPermission(client, permission, channel = null) {
  const server = servers.get(client.serverId);
  return !!server && effectivePermissions(server, client.username, channel)[permission] === true;
}
function canAccessChannel(client, channel) {
  const server = servers.get(client.serverId);
  if (!server || !channel || channel.serverId !== server.id) return false;
  if (isServerOwner(server, client.username) || channel.createdBy && keyName(channel.createdBy) === keyName(client.username)) return true;
  const channelMember = (channel.members || []).some((name) => keyName(name) === keyName(client.username));
  if (channel.private) {
    if (channelMember) return true;
    const assigned = server.memberRoles[keyName(client.username)] || [];
    const rolesById = new Map(sortedRoles(server).map((role) => [role.id, role]));
    const roleIds = (Array.isArray(assigned) ? assigned : [assigned])
      .map((id) => rolesById.get(id))
      .filter(Boolean)
      .sort((a, b) => b.position - a.position)
      .map((role) => role.id);
    roleIds.push("everyone");
    for (const roleId of roleIds) {
      const value = channel.permissionOverrides?.[roleId]?.viewChannels;
      if (typeof value === "boolean") return value;
    }
    return false;
  }
  const permissions = effectivePermissions(server, client.username, channel);
  return permissions.viewChannels;
}
function clearVoiceRoomSessionIfEmpty(channelId) {
  if (channelId && ![...clients].some((client) => client.calling && client.channel === channelId)) {
    voiceRoomStartedAt.delete(channelId);
  }
}
function voiceStatesForServer(serverId, viewer) {
  const server = servers.get(serverId);
  if (!server) return [];
  return server.channels
    .filter((channel) => channel.type === "voice" && canAccessChannel(viewer, channel))
    .map((channel) => {
      const members = [...clients]
        .filter((client) => client.serverId === serverId && client.channel === channel.id && client.calling)
        .map((client) => ({
          id: client.id,
          username: client.username,
          avatar: client.avatar || findUser(client.username)?.avatar || "",
          self: client.id === viewer.id,
          muted: !!client.muted,
          deafened: !!client.deafened,
          speaking: !!client.speaking,
          joinedAt: client.voiceJoinedAt || Date.now()
        }));
      if (!members.length) {
        voiceRoomStartedAt.delete(channel.id);
        return null;
      }
      const memberStartTimes = members.map((member) => member.joinedAt).filter(Number.isFinite);
      const startedAt = voiceRoomStartedAt.get(channel.id) || Math.min(...memberStartTimes);
      voiceRoomStartedAt.set(channel.id, startedAt);
      return { channel: channel.id, startedAt, members };
    })
    .filter(Boolean);
}
function broadcastVoiceStates(serverId) {
  if (!serverId) return;
  for (const recipient of clients) {
    if (recipient.serverId === serverId && recipient.username) {
      send(recipient.socket, { type: "voice-states", serverId, rooms: voiceStatesForServer(serverId, recipient) });
    }
  }
}
function serverCatalog(client, selectedChannel) {
  let server = servers.get(client.serverId);
  if (!isServerMember(server, client.username)) {
    client.serverId = "";
    client.channel = "";
    server = undefined;
  }
  const channels = (server?.channels || [])
    .filter((channel) => canAccessChannel(client, channel))
    .map((channel) => ({ ...channel, permissions: effectivePermissions(server, client.username, channel) }));
  const members = server ? server.members.map((name) => ({
    name,
    avatar: findUser(name)?.avatar || "",
    online: [...clients].some((peer) => peer.serverId === server.id && keyName(peer.username) === keyName(name)),
    roleIds: server.memberRoles[keyName(name)] || []
  })) : [];
  send(client.socket, {
    type: "servers",
    servers: [...servers.values()]
      .filter((item) => isServerMember(item, client.username))
      .map(({ id, name, inviteCode }) => ({ id, name, inviteCode })),
    selected: client.serverId || "",
    channels,
    roles: server ? sortedRoles(server) : [],
    members,
    owner: server?.owner || "",
    permissions: server ? effectivePermissions(server, client.username) : {},
    permissionDefinitions: PERMISSIONS,
    voiceStates: voiceStatesForServer(client.serverId, client),
    ...(selectedChannel ? { selectedChannel } : {})
  });
}
function refreshServer(serverId) {
  const server = servers.get(serverId);
  if (!server) return;
  persistServers();
  for (const client of clients) {
    if (client.serverId !== serverId || !client.username) continue;
    const channel = channels.get(client.channel);
    if (client.calling && (!canAccessChannel(client, channel) || !hasPermission(client, "connectVoice", channel))) {
      client.calling = false;
      client.speaking = false;
      client.voiceJoinedAt = 0;
      for (const peer of clients) if (peer !== client && peer.calling && peer.channel === client.channel) {
        send(peer.socket, { type: "call-peer-left", id: client.id });
      }
      send(client.socket, { type: "call-permission-revoked", message: "Seu cargo não permite mais permanecer nesta sala de voz." });
      clearVoiceRoomSessionIfEmpty(client.channel);
    } else if (client.calling && !hasPermission(client, "speak", channel)) {
      client.muted = true;
      client.speaking = false;
    }
    serverCatalog(client, client.channel || undefined);
  }
  broadcastVoiceStates(serverId);
}
function sanitizePermissionValues(values) {
  if (!values || typeof values !== "object" || Array.isArray(values)) return null;
  const sanitized = {};
  for (const id of PERMISSION_IDS) if (typeof values[id] === "boolean") sanitized[id] = values[id];
  return sanitized;
}
function cleanAttachment(value) {
  if (!value || typeof value.data !== "string" || value.data.length > 5_600_000) return null;
  const dataMatch = value.data.match(/^data:(image\/(?:png|jpeg|gif|webp)|application\/(?:pdf|zip|octet-stream)|text\/plain);base64,([A-Za-z0-9+/]+={0,2})$/i);
  if (!dataMatch) return null;
  const name = String(value.name || "arquivo").replace(/[<>:\"/\\|?*\u0000-\u001f]/g, "_").slice(0, 120) || "arquivo";
  return { name, type: dataMatch[1].toLowerCase(), data: value.data };
}
function cleanAvatar(value) {
  if (typeof value !== "string" || value.length > 120_000) return "";
  return /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value) ? value : "";
}

function send(socket, value) {
  if (!socket || socket.destroyed || !socket.writable) return;
  const payload = Buffer.from(JSON.stringify(value));
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function friendData(username) {
  const ownKey = keyName(username);
  return {
    type: "friend-list",
    friends: (relationships.friends[ownKey] || []).map((name) => ({ name, avatar: findUser(name)?.avatar || "", online: onlineNames().some((online) => keyName(online) === keyName(name)) })),
    requests: (relationships.requests[ownKey] || []).map((name) => ({ name }))
  };
}
function sendFriendData(username) {
  for (const client of clients) if (keyName(client.username) === keyName(username)) send(client.socket, friendData(client.username));
}
function broadcastPresence() {
  const profiles = users.filter((user) => user.avatar).map(({ name, avatar }) => ({ name, avatar }));
  const usersOnline = onlineNames();
  for (const client of clients) {
    const serverUsers = [...new Set([...clients].filter((peer) => peer.serverId === client.serverId && peer.username).map((peer) => peer.username))];
    send(client.socket, { type: "presence", users: usersOnline, serverUsers, profiles });
  }
  for (const client of clients) if (client.username) send(client.socket, friendData(client.username));
}
function dmKey(a, b) { return [keyName(a), keyName(b)].sort().join("::"); }
function broadcastDm(key, event) {
  for (const client of clients) if (client.dmKey === key) send(client.socket, event);
}

const server = http.createServer((request, response) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, `http://${request.headers.host}`).pathname); }
  catch { response.writeHead(400).end("Bad request"); return; }
  if (pathname === "/healthz") { response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end("ok"); return; }
  const requested = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (!publicFiles.has(requested)) { response.writeHead(404).end("Não encontrado"); return; }
  const file = path.resolve(root, requested);
  if (!file.startsWith(root + path.sep) && file !== path.join(root, "index.html")) {
    response.writeHead(403).end("Forbidden"); return;
  }
  fs.readFile(file, (error, content) => {
    if (error) { response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Não encontrado"); return; }
    response.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream", "X-Content-Type-Options": "nosniff" });
    response.end(content);
  });
});

server.on("upgrade", (request, socket) => {
  if (request.url !== "/ws" || !request.headers["sec-websocket-key"]) { socket.destroy(); return; }
  if (request.headers.origin) {
    try {
      const origin = new URL(request.headers.origin);
      if (!["http:", "https:"].includes(origin.protocol) || origin.host !== request.headers.host) { socket.destroy(); return; }
    } catch { socket.destroy(); return; }
  }
  const accept = crypto.createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "", ""].join("\r\n"));
  const client = { id: crypto.randomUUID(), socket, buffer: Buffer.alloc(0), channel: "", serverId: "", username: "", dmKey: "", calling: false, muted: false, deafened: false, speaking: false, voiceJoinedAt: 0, color: clients.size % 4 };
  clients.add(client);

  socket.on("data", (chunk) => {
    client.buffer = Buffer.concat([client.buffer, chunk]);
    while (client.buffer.length >= 2) {
      const first = client.buffer[0], second = client.buffer[1];
      let length = second & 0x7f, offset = 2;
      if (length === 126) { if (client.buffer.length < 4) return; length = client.buffer.readUInt16BE(2); offset = 4; }
      else if (length === 127) {
        if (client.buffer.length < 10) return;
        const largeLength = client.buffer.readBigUInt64BE(2);
        if (largeLength > BigInt(maxFrameBytes)) { socket.destroy(); return; }
        length = Number(largeLength); offset = 10;
      }
      const masked = (second & 0x80) !== 0;
      if (!masked || length > maxFrameBytes) { socket.destroy(); return; }
      if (client.buffer.length < offset + 4 + length) return;
      const mask = client.buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(client.buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      client.buffer = client.buffer.subarray(offset + 4 + length);
      const opcode = first & 0x0f;
      if (opcode === 8) { socket.end(); return; }
      if (opcode === 9) { socket.write(Buffer.from([0x8a, 0])); continue; }
      if (opcode !== 1) continue;
      let data;
      try { data = JSON.parse(payload.toString("utf8")); } catch { continue; }

      if (["register", "login", "session-resume"].includes(data.type)) {
        const address = socket.remoteAddress || "unknown";
        if (!allowAuthAttempt(address)) {
          send(socket, { type: "auth-error", message: "Muitas tentativas. Aguarde 15 minutos e tente novamente." });
          continue;
        }
        let user;
        let token;
        if (data.type === "register") {
          const name = cleanName(data.username);
          const password = typeof data.password === "string" ? data.password : "";
          if (!/^[\p{L}\p{N}_. -]{3,24}$/u.test(name)) {
            send(socket, { type: "auth-error", message: "Use um nome de 3 a 24 letras, números, espaços, ponto, hífen ou sublinhado." });
            continue;
          }
          if (password.length < 12 || password.length > 128) {
            send(socket, { type: "auth-error", message: "A senha deve ter entre 12 e 128 caracteres." });
            continue;
          }
          if (findUser(name)) {
            send(socket, { type: "auth-error", message: "Esse nome já está em uso. Escolha outro." });
            continue;
          }
          user = { name, createdAt: new Date().toISOString(), sessions: [] };
          setPassword(user, password);
          users.push(user);
        } else if (data.type === "login") {
          const name = cleanName(data.username);
          const password = typeof data.password === "string" ? data.password : "";
          user = findUser(name);
          if (!user || !verifyPassword(user, password)) {
            send(socket, { type: "auth-error", message: "Nome de usuário ou senha incorretos." });
            continue;
          }
        } else {
          const suppliedToken = typeof data.token === "string" && data.token.length <= 128 ? data.token : "";
          const tokenHash = suppliedToken ? hashSessionToken(suppliedToken) : "";
          user = users.find((item) => item.sessions?.some((session) => session.tokenHash === tokenHash && session.expiresAt > Date.now()));
          if (!user) {
            send(socket, { type: "auth-error", message: "Sua sessão expirou. Entre novamente.", clearToken: true });
            continue;
          }
          token = suppliedToken;
        }
        if (!token) token = crypto.randomBytes(32).toString("base64url");
        const now = Date.now();
        user.sessions = (user.sessions || []).filter((session) => session.expiresAt > now && session.tokenHash !== hashSessionToken(token)).slice(-7);
        client.sessionHash = hashSessionToken(token);
        user.sessions.push({ tokenHash: client.sessionHash, expiresAt: now + sessionLifetimeMs });
        client.username = user.name;
        client.avatar = user.avatar || "";
        persistUsers();
        send(socket, { type: "profile", username: user.name, avatar: client.avatar, token });
        send(socket, friendData(user.name));
        broadcastPresence();
      } else if (!client.username) {
        send(socket, { type: "auth-error", message: "Entre na sua conta para continuar." });
      } else if (data.type === "logout") {
        const user = findUser(client.username);
        if (user) {
          user.sessions = (user.sessions || []).filter((session) => session.tokenHash !== client.sessionHash);
          persistUsers();
        }
        client.username = "";
        client.sessionHash = "";
        client.avatar = "";
        send(socket, { type: "logged-out" });
        broadcastPresence();
        socket.end();
      } else if (data.type === "identify") {
        send(socket, { type: "error", message: "A identidade da sessão não pode ser alterada." });
      } else if (data.type === "profile-update" && client.username) {
        const avatar = data.avatar === "" ? "" : cleanAvatar(data.avatar);
        if (data.avatar && !avatar) { send(socket, { type: "error", message: "Essa imagem de perfil não é válida." }); continue; }
        client.avatar = avatar;
        const user = findUser(client.username);
        if (user) { if (avatar) user.avatar = avatar; else delete user.avatar; persistUsers(); }
        broadcastPresence();
        broadcastVoiceStates(client.serverId);
      } else if (data.type === "servers") {
        const selectedServer = servers.get(data.serverId);
        if (isServerMember(selectedServer, client.username)) client.serverId = data.serverId;
        else { client.serverId = ""; client.channel = ""; }
        serverCatalog(client);
      } else if (data.type === "server-create") {
        const previousServerId = client.serverId;
        const name = cleanName(data.name, 48);
        if (!name) { send(socket, { type: "error", message: "Digite um nome para a comunidade." }); continue; }
        const id = `server-${slug(name)}-${crypto.randomBytes(3).toString("hex")}`;
        const requestedChannelNames = Array.isArray(data.channels)
          ? [...new Set(data.channels.map((channelName) => cleanName(channelName, 40)).filter(Boolean))].slice(0, 12)
          : [];
        const channelNames = requestedChannelNames.length ? requestedChannelNames : ["geral"];
        const initialChannels = channelNames.map((channelName) => {
          const channelId = `${id}-${slug(channelName)}`;
          const channel = { id: channelId, name: channelName, serverId: id, type: "text", private: false, createdAt: new Date().toISOString(), createdBy: client.username };
          channels.set(channelId, channel);
          history[channelId] = [];
          return channel;
        });
        const audience = ["friends", "community"].includes(data.audience) ? data.audience : "";
        servers.set(id, {
          id, name, channels: initialChannels, audience, inviteCode: crypto.randomBytes(24).toString("hex"), createdAt: new Date().toISOString(),
          createdBy: client.username, owner: client.username, roles: [createEveryoneRole()],
          members: [client.username], memberRoles: {}
        });
        persistChannels(); persistMessages(); persistServers();
        if (client.calling) {
          client.calling = false;
          client.voiceJoinedAt = 0;
          clearVoiceRoomSessionIfEmpty(client.channel);
          for (const peer of clients) if (peer !== client && peer.calling && peer.channel === client.channel) send(peer.socket, { type: "call-peer-left", id: client.id });
        }
        client.serverId = id; client.channel = initialChannels[0]?.id || "";
        broadcastVoiceStates(previousServerId);
        serverCatalog(client, client.channel || undefined);
      } else if (data.type === "server-join") {
        const inviteCode = typeof data.inviteCode === "string" ? data.inviteCode.trim() : "";
        const invitedServer = [...servers.values()].find((server) => server.inviteCode === inviteCode);
        if (!invitedServer || !client.username) {
          send(socket, { type: "error", message: "O convite é inválido ou expirou." });
          continue;
        }
        const previousServerId = client.serverId;
        if (client.calling) {
          client.calling = false;
          client.speaking = false;
          client.sharingScreen = false;
          client.voiceJoinedAt = 0;
          clearVoiceRoomSessionIfEmpty(client.channel);
          for (const peer of clients) if (peer !== client && peer.serverId === previousServerId && peer.calling && peer.channel === client.channel) {
            send(peer.socket, { type: "call-peer-left", id: client.id });
          }
        }
        if (addServerMember(invitedServer, client.username)) persistServers();
        client.serverId = invitedServer.id;
        client.channel = invitedServer.channels[0]?.id || "";
        broadcastVoiceStates(previousServerId);
        for (const recipient of clients) if (recipient.serverId === invitedServer.id && recipient.username) {
          serverCatalog(recipient, recipient.channel || undefined);
        }
        broadcastVoiceStates(invitedServer.id);
        broadcastPresence();
      } else if (data.type === "server-select") {
        const selectedServer = servers.get(data.serverId);
        if (!isServerMember(selectedServer, client.username)) {
          send(socket, { type: "error", message: "Você não participa deste servidor. Use um convite válido para entrar." });
          continue;
        }
        const previousServerId = client.serverId;
        if (client.calling) {
          client.calling = false;
          client.voiceJoinedAt = 0;
          clearVoiceRoomSessionIfEmpty(client.channel);
          for (const peer of clients) if (peer !== client && peer.calling && peer.channel === client.channel) send(peer.socket, { type: "call-peer-left", id: client.id });
        }
        client.serverId = data.serverId; client.channel = "";
        broadcastVoiceStates(previousServerId);
        serverCatalog(client);
        broadcastVoiceStates(client.serverId);
      } else if (data.type === "server-delete") {
        const selectedServer = servers.get(client.serverId);
        if (!isServerOwner(selectedServer, client.username)) {
          send(socket, { type: "error", message: "Somente o dono pode excluir este servidor." });
          continue;
        }
        const deletedServerId = selectedServer.id;
        const deletedServerName = selectedServer.name;
        const deletedChannelIds = new Set([
          ...selectedServer.channels.map((channel) => channel.id),
          ...[...channels.values()].filter((channel) => channel.serverId === deletedServerId).map((channel) => channel.id)
        ]);
        for (const channelId of deletedChannelIds) {
          channels.delete(channelId);
          delete history[channelId];
          voiceRoomStartedAt.delete(channelId);
        }
        const affectedClients = [...clients].filter((recipient) => recipient.serverId === deletedServerId);
        for (const recipient of affectedClients) if (recipient.calling) {
          for (const peer of affectedClients) if (peer !== recipient && peer.calling && peer.channel === recipient.channel) {
            send(peer.socket, { type: "call-peer-left", id: recipient.id });
          }
        }
        for (const recipient of affectedClients) {
          recipient.calling = false;
          recipient.speaking = false;
          recipient.sharingScreen = false;
          recipient.voiceJoinedAt = 0;
          recipient.serverId = "";
          recipient.channel = "";
        }
        servers.delete(deletedServerId);
        persistChannels(); persistMessages(); persistServers();
        broadcastPresence();
        for (const recipient of clients) if (isServerMember(selectedServer, recipient.username)) {
          send(recipient.socket, { type: "server-deleted", serverId: deletedServerId, name: deletedServerName });
        }
      } else if (data.type === "create-channel") {
        const selectedServer = servers.get(client.serverId);
        if (!selectedServer) { send(socket, { type: "error", message: "Crie uma comunidade antes de criar canais." }); continue; }
        if (!hasPermission(client, "manageChannels")) { send(socket, { type: "error", message: "Seu cargo não pode criar canais." }); continue; }
        const name = String(data.name || "").replace(/[<>\u0000-\u001f#]/g, "").trim().slice(0, 40);
        if (!name) { send(socket, { type: "error", message: "Digite um nome para o canal." }); continue; }
        const channelType = ["text", "voice", "forum"].includes(data.channelType) ? data.channelType : "text";
        const isPrivate = data.isPrivate === true;
        const baseId = `${client.serverId}-${slug(name)}`; let id = baseId; let suffix = 2;
        while (channels.has(id)) id = `${baseId.slice(0, 54)}-${suffix++}`;
        const channel = {
          id, name, serverId: client.serverId, type: channelType, private: isPrivate,
          createdAt: new Date().toISOString(), createdBy: client.username,
          ...(isPrivate ? { permissionOverrides: { everyone: { viewChannels: false } } } : {})
        };
        channels.set(id, channel); selectedServer.channels.push(channel);
        history[id] = [];
        persistChannels(); persistServers(); persistMessages();
        for (const recipient of clients) if (recipient.serverId === selectedServer.id) {
          serverCatalog(recipient, recipient === client ? id : recipient.channel || undefined);
        }
      } else if (data.type === "role-create") {
        const selectedServer = servers.get(client.serverId);
        if (!isServerOwner(selectedServer, client.username)) { send(socket, { type: "error", message: "Somente o dono do servidor pode criar cargos." }); continue; }
        const name = cleanName(data.name, 32);
        if (!name) { send(socket, { type: "error", message: "Digite um nome para o cargo." }); continue; }
        if (selectedServer.roles.length >= 50) { send(socket, { type: "error", message: "Este servidor já atingiu o limite de 50 cargos." }); continue; }
        if (selectedServer.roles.some((role) => keyName(role.name) === keyName(name))) { send(socket, { type: "error", message: "Já existe um cargo com esse nome." }); continue; }
        const everyone = selectedServer.roles.find((role) => role.id === "everyone") || createEveryoneRole();
        const requestedColor = String(data.color || "#5865f2");
        const role = {
          id: crypto.randomUUID(),
          name,
          position: Math.max(0, ...selectedServer.roles.map((item) => item.position || 0)) + 1,
          color: /^#[0-9a-f]{6}$/i.test(requestedColor) ? requestedColor : "#5865f2",
          permissions: { ...everyone.permissions }
        };
        selectedServer.roles.push(role);
        send(socket, { type: "role-created", roleId: role.id });
        refreshServer(client.serverId);
      } else if (data.type === "role-update") {
        const selectedServer = servers.get(client.serverId);
        const role = selectedServer?.roles.find((item) => item.id === data.roleId);
        if (!isServerOwner(selectedServer, client.username)) { send(socket, { type: "error", message: "Somente o dono do servidor pode editar cargos." }); continue; }
        if (!role) { send(socket, { type: "error", message: "Esse cargo não existe mais." }); continue; }
        const name = cleanName(data.name, 32);
        if (!name) { send(socket, { type: "error", message: "O nome do cargo não pode ficar vazio." }); continue; }
        if (selectedServer.roles.some((item) => item.id !== role.id && keyName(item.name) === keyName(name))) {
          send(socket, { type: "error", message: "Já existe um cargo com esse nome." }); continue;
        }
        role.name = role.id === "everyone" ? "@everyone" : name;
        const color = String(data.color || "");
        if (role.id !== "everyone" && /^#[0-9a-f]{6}$/i.test(color)) role.color = color;
        const permissions = sanitizePermissionValues(data.permissions);
        if (permissions) role.permissions = { ...role.permissions, ...permissions };
        refreshServer(client.serverId);
      } else if (data.type === "role-move") {
        const selectedServer = servers.get(client.serverId);
        if (!isServerOwner(selectedServer, client.username)) { send(socket, { type: "error", message: "Somente o dono do servidor pode ordenar cargos." }); continue; }
        const roles = sortedRoles(selectedServer).filter((role) => role.id !== "everyone");
        const index = roles.findIndex((role) => role.id === data.roleId);
        const target = data.direction === "up" ? index + 1 : data.direction === "down" ? index - 1 : -1;
        if (index < 0 || target < 0 || target >= roles.length) continue;
        [roles[index], roles[target]] = [roles[target], roles[index]];
        roles.forEach((role, position) => { role.position = position + 1; });
        refreshServer(client.serverId);
      } else if (data.type === "role-delete") {
        const selectedServer = servers.get(client.serverId);
        if (!isServerOwner(selectedServer, client.username)) { send(socket, { type: "error", message: "Somente o dono do servidor pode remover cargos." }); continue; }
        if (!data.roleId || data.roleId === "everyone") { send(socket, { type: "error", message: "O cargo @everyone não pode ser removido." }); continue; }
        const before = selectedServer.roles.length;
        selectedServer.roles = selectedServer.roles.filter((role) => role.id !== data.roleId);
        if (selectedServer.roles.length === before) { send(socket, { type: "error", message: "Esse cargo não existe mais." }); continue; }
        for (const [member, roleIds] of Object.entries(selectedServer.memberRoles)) {
          selectedServer.memberRoles[member] = roleIds.filter((id) => id !== data.roleId);
        }
        for (const channel of selectedServer.channels) if (channel.permissionOverrides) delete channel.permissionOverrides[data.roleId];
        refreshServer(client.serverId);
      } else if (data.type === "member-roles-update") {
        const selectedServer = servers.get(client.serverId);
        if (!isServerOwner(selectedServer, client.username)) { send(socket, { type: "error", message: "Somente o dono do servidor pode atribuir cargos." }); continue; }
        const memberName = cleanName(data.member, 24);
        const member = selectedServer?.members.find((name) => keyName(name) === keyName(memberName));
        if (!member || isServerOwner(selectedServer, member)) { send(socket, { type: "error", message: "Não é possível alterar os cargos desse membro." }); continue; }
        const validRoleIds = new Set(selectedServer.roles.filter((role) => role.id !== "everyone").map((role) => role.id));
        const requested = Array.isArray(data.roleIds) ? data.roleIds.slice(0, 20) : [];
        if (requested.some((id) => !validRoleIds.has(id))) { send(socket, { type: "error", message: "Um ou mais cargos selecionados não são válidos." }); continue; }
        const key = keyName(member);
        if (requested.length) selectedServer.memberRoles[key] = [...new Set(requested)];
        else delete selectedServer.memberRoles[key];
        refreshServer(client.serverId);
      } else if (data.type === "channel-permissions-update") {
        const selectedServer = servers.get(client.serverId);
        if (!isServerOwner(selectedServer, client.username)) { send(socket, { type: "error", message: "Somente o dono do servidor pode alterar permissões de canais." }); continue; }
        const channel = selectedServer?.channels.find((item) => item.id === data.channelId);
        const role = selectedServer?.roles.find((item) => item.id === data.roleId);
        const values = data.permissions;
        if (!channel || !role || !values || typeof values !== "object" || Array.isArray(values)) {
          send(socket, { type: "error", message: "Canal, cargo ou permissões inválidos." }); continue;
        }
        channel.permissionOverrides ||= {};
        const override = { ...(channel.permissionOverrides[role.id] || {}) };
        for (const id of PERMISSION_IDS) {
          if (values[id] === null) delete override[id];
          else if (typeof values[id] === "boolean") override[id] = values[id];
        }
        if (Object.keys(override).length) channel.permissionOverrides[role.id] = override;
        else delete channel.permissionOverrides[role.id];
        refreshServer(client.serverId);
      } else if (data.type === "join" && channels.get(data.channel)?.serverId === client.serverId && canAccessChannel(client, channels.get(data.channel))) {
        if (client.calling && data.channel !== client.channel) {
          client.calling = false; client.voiceJoinedAt = 0;
          clearVoiceRoomSessionIfEmpty(client.channel);
          for (const peer of clients) if (peer !== client && peer.calling && peer.channel === client.channel) send(peer.socket, { type: "call-peer-left", id: client.id });
          broadcastVoiceStates(client.serverId);
        }
        client.channel = data.channel;
        send(socket, { type: "history", channel: client.channel, messages: history[client.channel].slice(-200) });
      } else if (data.type === "message") {
        const text = String(data.text || "").trim().slice(0, 2000);
        const attachment = cleanAttachment(data.attachment);
        const currentChannel = channels.get(data.channel);
        if (!currentChannel || currentChannel.type === "voice" || !canAccessChannel(client, currentChannel) || !hasPermission(client, "sendMessages", currentChannel) || data.channel !== client.channel || (!text && !attachment)) {
          send(socket, { type: "error", message: "Mensagem inválida." }); continue;
        }
        const message = { id: crypto.randomUUID(), username: client.username, text, attachment, timestamp: new Date().toISOString(), color: client.color, reactions: {} };
        history[client.channel].push(message);
        if (history[client.channel].length > 1000) history[client.channel] = history[client.channel].slice(-1000);
        persistMessages();
        for (const recipient of clients) if (recipient.channel === client.channel) send(recipient.socket, { type: "message", channel: client.channel, message });
      } else if (data.type === "reaction") {
        const reactionChannel = channels.get(client.channel);
        if (!canAccessChannel(client, reactionChannel) || !hasPermission(client, "sendMessages", reactionChannel)) continue;
        const target = history[client.channel]?.find((message) => message.id === data.messageId);
        const emoji = String(data.emoji || "").slice(0, 8);
        if (!target || !emoji) continue;
        target.reactions ||= {};
        const names = target.reactions[emoji] ||= [];
        const existing = names.indexOf(client.username);
        if (existing >= 0) names.splice(existing, 1); else names.push(client.username);
        if (!names.length) delete target.reactions[emoji];
        persistMessages();
        for (const recipient of clients) if (recipient.channel === client.channel) send(recipient.socket, { type: "message-update", channel: client.channel, message: target });
      } else if (data.type === "friend-list") {
        send(socket, friendData(client.username));
      } else if (data.type === "friend-request") {
        const target = findUser(cleanName(data.name));
        if (!target || keyName(target.name) === keyName(client.username)) { send(socket, { type: "error", message: "Não encontrei essa pessoa. Ela precisa criar um perfil primeiro." }); continue; }
        const fromKey = keyName(client.username), targetKey = keyName(target.name);
        if ((relationships.friends[fromKey] || []).some((name) => keyName(name) === targetKey)) { send(socket, { type: "error", message: "Vocês já são amigos." }); continue; }
        relationships.requests[targetKey] ||= [];
        if (!relationships.requests[targetKey].some((name) => keyName(name) === fromKey)) relationships.requests[targetKey].push(client.username);
        persistFriends(); sendFriendData(client.username); sendFriendData(target.name);
        send(socket, { type: "notice", message: `Solicitação enviada para ${target.name}.` });
      } else if (data.type === "friend-accept") {
        const sender = findUser(cleanName(data.name));
        if (!sender) continue;
        const ownKey = keyName(client.username), senderKey = keyName(sender.name);
        relationships.requests[ownKey] = (relationships.requests[ownKey] || []).filter((name) => keyName(name) !== senderKey);
        relationships.friends[ownKey] ||= []; relationships.friends[senderKey] ||= [];
        if (!relationships.friends[ownKey].some((name) => keyName(name) === senderKey)) relationships.friends[ownKey].push(sender.name);
        if (!relationships.friends[senderKey].some((name) => keyName(name) === ownKey)) relationships.friends[senderKey].push(client.username);
        persistFriends(); sendFriendData(client.username); sendFriendData(sender.name);
      } else if (data.type === "dm-open") {
        const target = findUser(cleanName(data.name));
        if (!target || keyName(target.name) === keyName(client.username)) { send(socket, { type: "error", message: "Não encontrei essa pessoa." }); continue; }
        client.dmWith = target.name; client.dmKey = dmKey(client.username, target.name);
        send(socket, { type: "dm-history", target: target.name, messages: directMessages[client.dmKey] || [] });
      } else if (data.type === "dm-message") {
        const target = findUser(cleanName(data.target));
        const text = String(data.text || "").trim().slice(0, 2000);
        const attachment = cleanAttachment(data.attachment);
        if (!target || client.dmKey !== dmKey(client.username, target.name) || (!text && !attachment)) { send(socket, { type: "error", message: "Mensagem direta inválida." }); continue; }
        const key = client.dmKey; directMessages[key] ||= [];
        const message = { id: crypto.randomUUID(), username: client.username, text, attachment, timestamp: new Date().toISOString(), reactions: {} };
        directMessages[key].push(message); if (directMessages[key].length > 1000) directMessages[key] = directMessages[key].slice(-1000);
        persistDms();
        for (const recipient of clients) {
          const isSender = keyName(recipient.username) === keyName(client.username);
          const isTarget = keyName(recipient.username) === keyName(target.name);
          if (recipient.dmKey === key) {
            send(recipient.socket, { type: "dm-message", target: isSender ? target.name : client.username, message, incoming: isTarget });
          } else if (isTarget) {
            send(recipient.socket, { type: "dm-message", target: client.username, message, incoming: true });
          }
        }
      } else if (data.type === "dm-reaction") {
        const target = findUser(cleanName(data.target)); const key = target && dmKey(client.username, target.name);
        const message = key && directMessages[key]?.find((item) => item.id === data.messageId);
        const emoji = String(data.emoji || "").slice(0, 8);
        if (!message || !emoji) continue;
        message.reactions ||= {}; const names = message.reactions[emoji] ||= [];
        const existing = names.indexOf(client.username); if (existing >= 0) names.splice(existing, 1); else names.push(client.username);
        if (!names.length) delete message.reactions[emoji];
        persistDms();
        for (const recipient of clients) if (recipient.dmKey === key) {
          send(recipient.socket, { type: "dm-update", target: recipient === client ? target.name : client.username, message });
        }
      } else if (data.type === "voice-invite") {
        const channel = channels.get(client.channel);
        const target = findUser(cleanName(data.name));
        const recipient = target && [...clients].find((peer) => keyName(peer.username) === keyName(target.name));
        const friendNames = relationships.friends[keyName(client.username)] || [];
        if (!client.calling || channel?.type !== "voice" || !canAccessChannel(client, channel) || !hasPermission(client, "connectVoice", channel)) {
          send(socket, { type: "error", message: "Entre na sala de voz para enviar convites." });
        } else if (!friendNames.some((name) => keyName(name) === keyName(data.name))) {
          send(socket, { type: "error", message: "Você só pode convidar amigos adicionados." });
        } else if (channel.private) {
          send(socket, { type: "error", message: "Não é possível convidar para uma sala privada." });
        } else if (!recipient || recipient === client) {
          send(socket, { type: "error", message: "Esse amigo não está online agora." });
        } else {
          send(recipient.socket, {
            type: "call-invite",
            peer: { id: client.id, username: client.username },
            serverId: client.serverId,
            channel: channel.id,
            channelName: channel.name
          });
        }
      } else if (data.type === "call-join" && channels.get(client.channel)?.type === "voice" && canAccessChannel(client, channels.get(client.channel)) && hasPermission(client, "connectVoice", channels.get(client.channel))) {
        const peers = [...clients].filter((peer) => peer !== client && peer.calling && peer.channel === client.channel);
        client.calling = true;
        client.muted = data.muted === true || !hasPermission(client, "speak", channels.get(client.channel));
        client.deafened = data.deafened === true;
        client.speaking = false;
        client.voiceJoinedAt = Date.now();
        send(socket, { type: "call-peers", peers: peers.map((peer) => ({ id: peer.id, username: peer.username })) });
        for (const peer of peers) send(peer.socket, { type: "call-peer-joined", peer: { id: client.id, username: client.username } });
        broadcastVoiceStates(client.serverId);
      } else if (data.type === "call-accept" && channels.get(client.channel)?.type === "voice" && canAccessChannel(client, channels.get(client.channel)) && hasPermission(client, "connectVoice", channels.get(client.channel)) && !client.calling) {
        const peers = [...clients].filter((peer) => peer !== client && peer.calling && peer.channel === client.channel);
        client.calling = true;
        client.muted = data.muted === true || !hasPermission(client, "speak", channels.get(client.channel));
        client.deafened = data.deafened === true;
        client.speaking = false;
        client.voiceJoinedAt = Date.now();
        send(socket, { type: "call-peers", peers: peers.map((peer) => ({ id: peer.id, username: peer.username })) });
        for (const peer of peers) send(peer.socket, { type: "call-peer-joined", peer: { id: client.id, username: client.username } });
        broadcastVoiceStates(client.serverId);
      } else if ((data.type === "call-join" || data.type === "call-accept") && !client.calling) {
        send(socket, { type: "error", message: "Seu cargo não permite entrar nesta sala de voz." });
      } else if (data.type === "voice-state" && client.calling && channels.get(client.channel)?.type === "voice") {
        client.muted = data.muted === true || !hasPermission(client, "speak", channels.get(client.channel));
        client.deafened = data.deafened === true;
        client.speaking = data.speaking === true && !client.muted;
        broadcastVoiceStates(client.serverId);
      } else if (data.type === "rtc-signal" && client.calling && client.channel) {
        if (data.signal?.screenShareState?.active) {
          if (!hasPermission(client, "shareScreen", channels.get(client.channel))) {
            send(socket, { type: "error", message: "Seu cargo não pode compartilhar a tela." }); continue;
          }
          client.sharingScreen = true;
        } else if (data.signal?.screenShareState?.active === false) {
          client.sharingScreen = false;
        }
        const target = [...clients].find((peer) => peer.id === data.target && peer.calling && peer.channel === client.channel && peer.serverId === client.serverId);
        if (target) send(target.socket, { type: "rtc-signal", from: client.id, username: client.username, signal: data.signal });
      } else if (data.type === "call-leave" && client.calling) {
        client.calling = false;
        client.speaking = false;
        client.voiceJoinedAt = 0;
        clearVoiceRoomSessionIfEmpty(client.channel);
        for (const peer of clients) if (peer !== client && peer.calling && peer.channel === client.channel) send(peer.socket, { type: "call-peer-left", id: client.id });
        broadcastVoiceStates(client.serverId);
      }
    }
  });
  const removeClient = () => {
    const serverId = client.serverId;
    const channelId = client.channel;
    if (client.calling) for (const peer of clients) if (peer !== client && peer.calling && peer.channel === client.channel) send(peer.socket, { type: "call-peer-left", id: client.id });
    clients.delete(client); broadcastPresence();
    clearVoiceRoomSessionIfEmpty(channelId);
    broadcastVoiceStates(serverId);
  };
  socket.on("close", removeClient);
  socket.on("error", removeClient);
});

server.listen(port, host, () => {
  const actualPort = server.address().port;
  console.log(`HUBB_PORT:${actualPort}`);
  console.log(`Hubb disponível em http://localhost:${actualPort}`);
});
