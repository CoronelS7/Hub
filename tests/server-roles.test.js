"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

class TestWebSocket {
  constructor(port) {
    this.port = port;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.handshake = false;
    this.messages = [];
    this.waiters = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.socket = net.createConnection({ host: "127.0.0.1", port: this.port });
      this.socket.on("error", reject);
      this.socket.on("data", (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        if (!this.handshake) {
          const end = this.buffer.indexOf("\r\n\r\n");
          if (end < 0) return;
          const header = this.buffer.subarray(0, end).toString("utf8");
          if (!header.startsWith("HTTP/1.1 101")) { reject(new Error("WebSocket upgrade failed")); return; }
          this.buffer = this.buffer.subarray(end + 4);
          this.handshake = true;
          resolve(this);
        }
        this.parseFrames();
      });
      this.socket.on("connect", () => {
        const key = crypto.randomBytes(16).toString("base64");
        this.socket.write([
          "GET /ws HTTP/1.1",
          `Host: 127.0.0.1:${this.port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          "Sec-WebSocket-Version: 13",
          "",
          ""
        ].join("\r\n"));
      });
    });
  }

  parseFrames() {
    while (this.buffer.length >= 2) {
      const lengthCode = this.buffer[1] & 0x7f;
      let length = lengthCode;
      let offset = 2;
      if (lengthCode === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (lengthCode === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (this.buffer.length < offset + length) return;
      const opcode = this.buffer[0] & 0x0f;
      const payload = this.buffer.subarray(offset, offset + length);
      this.buffer = this.buffer.subarray(offset + length);
      if (opcode !== 1) continue;
      let message;
      try { message = JSON.parse(payload.toString("utf8")); } catch { continue; }
      const waiterIndex = this.waiters.findIndex((waiter) => waiter.predicate(message));
      if (waiterIndex >= 0) {
        const [waiter] = this.waiters.splice(waiterIndex, 1);
        clearTimeout(waiter.timeout);
        waiter.resolve(message);
      } else this.messages.push(message);
    }
  }

  send(value) {
    const payload = Buffer.from(JSON.stringify(value));
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
    else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81; header[1] = 0xfe; header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81; header[1] = 0xff; header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const masked = Buffer.from(payload);
    for (let index = 0; index < masked.length; index++) masked[index] ^= mask[index % 4];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  authenticate(username, password = "Hubb secure password 123!", type = "register") {
    const response = this.waitFor((message) => message.type === "profile" || message.type === "auth-error");
    this.send({ type, username, password });
    return response;
  }

  waitFor(predicate, timeoutMs = 5000) {
    const index = this.messages.findIndex(predicate);
    if (index >= 0) return Promise.resolve(this.messages.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        timeout: setTimeout(() => {
          this.waiters = this.waiters.filter((item) => item !== waiter);
          reject(new Error("Timed out waiting for server message"));
        }, timeoutMs)
      };
      this.waiters.push(waiter);
    });
  }

  close() {
    this.socket?.destroy();
  }
}

test("the server hides communities until invited and protects permissions, voice invites, and deletion", async (t) => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "hubb-role-test-"));
  const portProbe = net.createServer();
  await new Promise((resolve, reject) => {
    portProbe.once("error", reject);
    portProbe.listen(0, "127.0.0.1", resolve);
  });
  const port = portProbe.address().port;
  await new Promise((resolve) => portProbe.close(resolve));

  const process = spawn(global.process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { ...global.process.env, HUBB_DATA_DIR: dataDirectory, HOST: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  const started = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${output}`)), 8000);
    process.stdout.on("data", (chunk) => {
      output += chunk.toString();
      if (output.includes(`HUBB_PORT:${port}`)) { clearTimeout(timer); resolve(); }
    });
    process.once("error", reject);
    process.once("exit", (code) => reject(new Error(`Server exited (${code}): ${output}`)));
  });
  const clients = [];
  t.after(() => {
    clients.forEach((client) => client.close());
    process.kill();
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });
  await started;

  const owner = await new TestWebSocket(port).connect();
  clients.push(owner);
  const ownerProfile = await owner.authenticate("Owner");
  assert.equal(ownerProfile.username, "Owner");
  assert.equal(typeof ownerProfile.token, "string");
  const persistedOwner = JSON.parse(fs.readFileSync(path.join(dataDirectory, "users.json"), "utf8")).find((user) => user.name === "Owner");
  assert.notEqual(persistedOwner.passwordHash, "Hubb secure password 123!");
  assert.equal(persistedOwner.sessions[0].tokenHash, crypto.createHash("sha256").update(ownerProfile.token).digest("hex"));
  const loggedIn = await new TestWebSocket(port).connect();
  clients.push(loggedIn);
  const loginProfile = await loggedIn.authenticate("Owner", "Hubb secure password 123!", "login");
  assert.equal(loginProfile.username, "Owner");
  const resumed = await new TestWebSocket(port).connect();
  clients.push(resumed);
  const resumedProfile = resumed.waitFor((message) => message.type === "profile");
  resumed.send({ type: "session-resume", token: loginProfile.token });
  assert.equal((await resumedProfile).username, "Owner");
  resumed.send({ type: "logout" });
  await resumed.waitFor((message) => message.type === "logged-out");
  const revoked = await new TestWebSocket(port).connect();
  clients.push(revoked);
  const revokedSession = revoked.waitFor((message) => message.type === "auth-error");
  revoked.send({ type: "session-resume", token: loginProfile.token });
  assert.equal((await revokedSession).clearToken, true);

  const anonymous = await new TestWebSocket(port).connect();
  clients.push(anonymous);
  const anonymousResponse = anonymous.waitFor((message) => message.type === "auth-error");
  anonymous.send({ type: "identify", username: "Owner" });
  assert.match((await anonymousResponse).message, /entre na sua conta/i);
  owner.send({ type: "servers", serverId: "" });
  await owner.waitFor((message) => message.type === "servers");

  const observer = await new TestWebSocket(port).connect();
  clients.push(observer);
  await observer.authenticate("Observer");
  observer.send({ type: "servers", serverId: "" });
  const observerCatalog = await observer.waitFor((message) => message.type === "servers");
  assert.equal(observerCatalog.servers.length, 0);

  owner.send({ type: "server-create", name: "Role Test", channels: [] });
  const createdServer = await owner.waitFor((message) => message.type === "servers" && message.owner === "Owner");
  const serverId = createdServer.selected;
  const inviteCode = createdServer.servers.find((item) => item.id === serverId)?.inviteCode;
  const defaultChannel = createdServer.channels.find((item) => item.name === "geral");
  assert.ok(serverId);
  assert.match(inviteCode, /^[a-f0-9]{48}$/);
  assert.ok(defaultChannel && defaultChannel.type === "text");
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(observer.messages.some((message) => message.type === "servers" && message.servers.some((item) => item.id === serverId)), false);

  owner.send({ type: "create-channel", name: "general", channelType: "text", isPrivate: false });
  const channelCatalog = await owner.waitFor((message) => message.type === "servers" && message.channels.some((channel) => channel.name === "general"));
  const channel = channelCatalog.channels.find((item) => item.name === "general");
  owner.send({ type: "join", channel: channel.id });
  await owner.waitFor((message) => message.type === "history" && message.channel === channel.id);

  owner.send({ type: "role-create", name: "Leitor" });
  const roleCreated = await owner.waitFor((message) => message.type === "role-created");
  const roleCatalog = await owner.waitFor((message) => message.type === "servers" && message.roles.some((role) => role.id === roleCreated.roleId));
  const role = roleCatalog.roles.find((item) => item.id === roleCreated.roleId);
  owner.send({ type: "role-update", roleId: role.id, name: role.name, color: role.color, permissions: { ...role.permissions, sendMessages: false, manageChannels: false } });
  await owner.waitFor((message) => message.type === "servers" && message.roles.find((item) => item.id === role.id)?.permissions.sendMessages === false);

  const member = await new TestWebSocket(port).connect();
  clients.push(member);
  await member.authenticate("Member");
  member.send({ type: "servers", serverId });
  const hiddenCatalog = await member.waitFor((message) => message.type === "servers");
  assert.equal(hiddenCatalog.selected, "");
  assert.equal(hiddenCatalog.servers.some((item) => item.id === serverId), false);
  member.send({ type: "server-select", serverId });
  const selectionDenied = await member.waitFor((message) => message.type === "error");
  assert.match(selectionDenied.message, /não participa/i);
  member.send({ type: "server-join", inviteCode: "invalid-invite" });
  const inviteDenied = await member.waitFor((message) => message.type === "error");
  assert.match(inviteDenied.message, /inválido/i);
  member.send({ type: "server-join", inviteCode });
  const memberCatalog = await member.waitFor((message) => message.type === "servers" && message.selected === serverId && message.members.some((item) => item.name === "Member"));
  const ownerMemberCatalog = await owner.waitFor((message) => message.type === "servers" && message.members.some((item) => item.name === "Member"));
  assert.equal(memberCatalog.servers.some((item) => item.id === serverId), true);
  assert.equal(memberCatalog.permissions.sendMessages, true);
  assert.equal(ownerMemberCatalog.members.some((item) => item.name === "Member"), true);

  owner.send({ type: "dm-open", name: "Member" });
  await owner.waitFor((message) => message.type === "dm-history" && message.target === "Member");
  owner.send({ type: "dm-message", target: "Member", text: "unread direct message" });
  const incomingDm = await member.waitFor((message) => message.type === "dm-message" && message.message.text === "unread direct message");
  const outgoingDm = await owner.waitFor((message) => message.type === "dm-message" && message.message.text === "unread direct message");
  assert.equal(incomingDm.target, "Owner");
  assert.equal(incomingDm.incoming, true);
  assert.equal(outgoingDm.incoming, false);
  assert.equal(observer.messages.some((message) => message.type === "dm-message"), false);

  member.send({ type: "join", channel: channel.id });
  await member.waitFor((message) => message.type === "history" && message.channel === channel.id);

  member.send({ type: "role-create", name: "Cargo sem autorização" });
  const roleDenied = await member.waitFor((message) => message.type === "error");
  assert.match(roleDenied.message, /somente o dono/i);

  owner.send({ type: "member-roles-update", member: "Member", roleIds: [role.id] });
  const assignedCatalog = await member.waitFor((message) => message.type === "servers" && message.members.find((item) => item.name === "Member")?.roleIds.includes(role.id));
  assert.equal(assignedCatalog.channels.find((item) => item.id === channel.id).permissions.sendMessages, false);

  member.send({ type: "message", channel: channel.id, text: "must be denied" });
  const denied = await member.waitFor((message) => message.type === "error");
  assert.equal(denied.message, "Mensagem inválida.");
  member.send({ type: "create-channel", name: "forbidden", channelType: "text" });
  const createDenied = await member.waitFor((message) => message.type === "error");
  assert.match(createDenied.message, /não pode criar canais/i);

  owner.send({ type: "channel-permissions-update", channelId: channel.id, roleId: role.id, permissions: { sendMessages: true } });
  const overriddenCatalog = await member.waitFor((message) => message.type === "servers" && message.channels.find((item) => item.id === channel.id)?.permissions.sendMessages === true);
  assert.equal(overriddenCatalog.channels.some((item) => item.id === channel.id), true);
  member.send({ type: "message", channel: channel.id, text: "allowed by channel override" });
  const accepted = await member.waitFor((message) => message.type === "message" && message.message.text === "allowed by channel override");
  assert.equal(accepted.message.username, "Member");

  owner.send({ type: "create-channel", name: "private-room", channelType: "text", isPrivate: true });
  const privateCatalog = await owner.waitFor((message) => message.type === "servers" && message.channels.some((item) => item.name === "private-room"));
  const privateChannel = privateCatalog.channels.find((item) => item.name === "private-room");
  owner.send({ type: "join", channel: privateChannel.id });
  await owner.waitFor((message) => message.type === "history" && message.channel === privateChannel.id);
  const hiddenPrivateChannel = await member.waitFor((message) => message.type === "servers" && !message.channels.some((item) => item.id === privateChannel.id));
  assert.equal(hiddenPrivateChannel.channels.some((item) => item.id === privateChannel.id), false);
  owner.send({
    type: "channel-permissions-update",
    channelId: privateChannel.id,
    roleId: role.id,
    permissions: { viewChannels: true, sendMessages: true }
  });
  const grantedPrivateChannel = await member.waitFor((message) => message.type === "servers" && message.channels.some((item) => item.id === privateChannel.id));
  assert.equal(grantedPrivateChannel.channels.find((item) => item.id === privateChannel.id).permissions.viewChannels, true);
  member.send({ type: "join", channel: privateChannel.id });
  await member.waitFor((message) => message.type === "history" && message.channel === privateChannel.id);
  member.send({ type: "message", channel: privateChannel.id, text: "private channel access granted by role" });
  await member.waitFor((message) => message.type === "message" && message.message.text === "private channel access granted by role");

  owner.send({ type: "create-channel", name: "voice-room", channelType: "voice" });
  const voiceCatalog = await owner.waitFor((message) => message.type === "servers" && message.channels.some((item) => item.name === "voice-room"));
  const voiceChannel = voiceCatalog.channels.find((item) => item.name === "voice-room");
  await member.waitFor((message) => message.type === "servers" && message.channels.some((item) => item.id === voiceChannel.id));
  owner.send({ type: "join", channel: voiceChannel.id });
  await owner.waitFor((message) => message.type === "history" && message.channel === voiceChannel.id);
  member.send({ type: "join", channel: voiceChannel.id });
  await member.waitFor((message) => message.type === "history" && message.channel === voiceChannel.id);

  owner.send({ type: "call-join" });
  await owner.waitFor((message) => message.type === "call-peers");
  await member.waitFor((message) => message.type === "voice-states" && message.rooms.some((room) => room.channel === voiceChannel.id && room.members.some((item) => item.username === "Owner")));
  assert.equal(member.messages.some((message) => message.type === "call-invite"), false);

  member.send({ type: "server-delete" });
  const deleteDenied = await member.waitFor((message) => message.type === "error");
  assert.match(deleteDenied.message, /somente o dono/i);
  owner.send({ type: "server-delete" });
  const ownerDeleted = await owner.waitFor((message) => message.type === "server-deleted" && message.serverId === serverId);
  const memberDeleted = await member.waitFor((message) => message.type === "server-deleted" && message.serverId === serverId);
  assert.equal(ownerDeleted.name, "Role Test");
  assert.equal(memberDeleted.name, "Role Test");
  assert.equal(observer.messages.some((message) => message.type === "server-deleted"), false);

  const persistedServers = JSON.parse(fs.readFileSync(path.join(dataDirectory, "servers.json"), "utf8"));
  const persistedChannels = JSON.parse(fs.readFileSync(path.join(dataDirectory, "channels.json"), "utf8"));
  const persistedMessages = JSON.parse(fs.readFileSync(path.join(dataDirectory, "messages.json"), "utf8"));
  assert.equal(persistedServers.some((item) => item.id === serverId), false);
  assert.equal(persistedChannels.some((item) => item.serverId === serverId), false);
  for (const removedChannel of [defaultChannel, channel, privateChannel, voiceChannel]) {
    assert.equal(Object.hasOwn(persistedMessages, removedChannel.id), false);
  }
});
