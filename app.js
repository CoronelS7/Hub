const channelInput = document.getElementById("messageInput");
const channelTitle = document.getElementById("channelTitle");
const messages = document.getElementById("messages");
const messageForm = document.getElementById("messageForm");
const searchInput = document.getElementById("searchInput");
const channelIntro = document.getElementById("channelIntro");
const channelList = document.getElementById("channelList");
const voiceChannelList = document.getElementById("voiceChannelList");
const socketState = { socket: null, retryTimer: null, loggingOut: false };
const state = { channel: "", channels: [], servers: [], serverId: "", history: {}, online: [], avatars: {}, voiceStates: {}, voiceRoomStartedAt: {}, roles: [], members: [], owner: "", permissions: {}, permissionDefinitions: [], friends: [], requests: [], dmTarget: "", dmMessages: [], dmShortcuts: [], unreadDms: [] };
const localPreviewMode = new URLSearchParams(location.search).get("localPreview") === "1";
const localMode = location.protocol === "file:" || !location.host || localPreviewMode;
const serverInviteCode = new URLSearchParams(location.search).get("server")?.trim() || "";
let pendingVoiceInvite = null;
let pendingServerJoin = false;
let serverInviteReturnFocus = null;
let voicePresenceTimer = 0;
let voiceInviteTimer = 0;
let openPeerAudioMenu = "";
let selectedWindowSource = null;
let failedScreenShareSurface = "screen";
const colors = ["blue", "olive", "gold", "coral"];
const fallbackRolePermissions = [
  { id: "viewChannels", label: "Ver canais" },
  { id: "sendMessages", label: "Enviar mensagens" },
  { id: "connectVoice", label: "Conectar à voz" },
  { id: "speak", label: "Falar na voz" },
  { id: "shareScreen", label: "Compartilhar tela" },
  { id: "manageChannels", label: "Criar canais" }
];
const voice = { active: false, connectedAt: 0, inviteExpiresAt: 0, stream: null, rawStream: null, audioContext: null, gainNode: null, analyser: null, noiseGateNode: null, noiseGateOpen: true, noiseGateAttack: 0, noiseGateLastSignalAt: 0, previewStream: null, previewContext: null, previewAnalyser: null, previewGain: null, meterFrame: 0, speakingTimer: 0, speakingUntil: 0, speaking: false, videoTrack: null, screenTrack: null, screenStream: null, screenSenders: new Map(), screenAudioSenders: new Map(), screenStreamIds: new Map(), peers: new Map(), candidates: new Map(), muted: localStorage.getItem("hubb.muted") === "true", deafened: localStorage.getItem("hubb.deafened") === "true" };

let username = localMode ? localStorage.getItem("hubb.username") : "";
if (localMode && (!username || username.toLocaleLowerCase("pt-BR") === "você")) {
  username = (prompt("Qual nome as pessoas verão no Hubb?", "") || "").trim().slice(0, 24);
  if (!username) username = `Convidado-${Math.floor(1000 + Math.random() * 9000)}`;
  localStorage.setItem("hubb.username", username);
}
if (!username) username = "Convidado";
try {
  const savedDmRailState = JSON.parse(localStorage.getItem("hubb.dm-rail-state") || "{}");
  if (Array.isArray(savedDmRailState.shortcuts)) {
    state.dmShortcuts = [...new Map(savedDmRailState.shortcuts
      .filter((name) => typeof name === "string" && name.trim())
      .map((name) => [name.toLocaleLowerCase("pt-BR"), name.trim().slice(0, 24)])).values()];
  }
  if (Array.isArray(savedDmRailState.unread)) {
    state.unreadDms = [...new Set(savedDmRailState.unread.filter((name) => typeof name === "string").map((name) => name.toLocaleLowerCase("pt-BR")))];
  }
} catch { state.dmShortcuts = []; state.unreadDms = []; }

function updateProfile(name) {
  username = name;
  localStorage.setItem("hubb.username", name);
  document.getElementById("communityUsername").textContent = name;
  document.getElementById("friendsUsername").textContent = name;
  document.getElementById("settingsUsername").textContent = name;
  applyAvatar(localStorage.getItem("hubb.avatar"));
}
updateProfile(username);

function renderLocalSpeakingState() {
  const isSpeaking = voice.active && voice.speaking;
  document.querySelectorAll(".user-avatar, .discord-user .dm-avatar").forEach((avatar) => avatar.classList.toggle("is-speaking", isSpeaking));
}
function setLocalSpeaking(speaking, sync = true) {
  const next = voice.active && !voice.muted && speaking;
  if (voice.speaking === next) return;
  voice.speaking = next;
  renderLocalSpeakingState();
  renderVoiceConnectionPanel();
  if (sync && voice.active) sendVoiceState();
}

function avatarInitials() { return username.slice(0, 2).toUpperCase(); }
function setAvatar(element, image, initials = avatarInitials()) {
  if (!element) return;
  const status = element.querySelector(".status-dot");
  element.replaceChildren();
  if (image) {
    const picture = document.createElement("img"); picture.src = image; picture.alt = ""; element.append(picture);
  } else element.textContent = initials;
  if (status) element.append(status);
}
function applyAvatar(image) {
  document.querySelectorAll(".user-avatar, .discord-user .dm-avatar, #settingsAvatar").forEach((element) => setAvatar(element, image));
  const avatarKey = username.toLocaleLowerCase("pt-BR");
  if (image) state.avatars[avatarKey] = image; else delete state.avatars[avatarKey];
}
function profileAvatar(name) {
  return state.avatars[String(name).toLocaleLowerCase("pt-BR")] || "";
}
function syncProfileAvatar(image) {
  applyAvatar(image);
  if (socketState.socket?.readyState === WebSocket.OPEN) send({ type: "profile-update", avatar: image || "" });
  renderChannel(); renderMembers(); renderFriends();
}
function applyTheme(theme) {
  const allowed = ["green", "blue", "violet", "amber"];
  const value = allowed.includes(theme) ? theme : "blue";
  document.documentElement.dataset.theme = value;
  localStorage.setItem("hubb.theme", value);
  document.querySelectorAll("[data-theme-choice]").forEach((button) => button.classList.toggle("selected", button.dataset.themeChoice === value));
}
const themeMigrationKey = "hubb.theme-blue-default";
if (localStorage.getItem(themeMigrationKey) !== "1") {
  const savedTheme = localStorage.getItem("hubb.theme");
  if (!savedTheme || savedTheme === "green") localStorage.setItem("hubb.theme", "blue");
  localStorage.setItem(themeMigrationKey, "1");
}
applyTheme(localStorage.getItem("hubb.theme"));
applyAvatar(localStorage.getItem("hubb.avatar"));

function renderServers() {
  const friendsList = document.getElementById("serverListFriends");
  const appList = document.getElementById("serverListApp");
  const createServerButton = document.getElementById("createServerButtonApp");
  const communityActive = document.querySelector(".app-shell").classList.contains("community-active");
  friendsList.replaceChildren(); appList.replaceChildren();
  state.servers.forEach((server) => {
    const friendButton = document.createElement("button");
    friendButton.type = "button"; friendButton.className = `discord-server${communityActive && server.id === state.serverId ? " active" : ""}`;
    friendButton.title = server.name; friendButton.textContent = server.name.slice(0, 2).toUpperCase();
    friendButton.addEventListener("click", () => selectServer(server.id)); friendsList.append(friendButton);
    const railButton = document.createElement("button");
    railButton.type = "button"; railButton.className = `server-icon server-green${communityActive && server.id === state.serverId ? " active" : ""}`;
    railButton.title = server.name; railButton.setAttribute("aria-label", server.name); railButton.textContent = server.name.slice(0, 2).toUpperCase();
    railButton.addEventListener("click", () => selectServer(server.id)); appList.append(railButton);
  });
  appList.append(createServerButton);
  updateRoleControls();
  renderDmShortcuts();
}

let selectedRoleId = "";
function isCurrentServerOwner() {
  return !!state.owner && state.owner.toLocaleLowerCase("pt-BR") === username.toLocaleLowerCase("pt-BR");
}
function hasClientPermission(permission, channelId = state.channel) {
  if (isCurrentServerOwner()) return true;
  const channel = state.channels.find((item) => item.id === channelId);
  return (channel?.permissions || state.permissions)[permission] === true;
}
function updateRoleControls() {
  const menuButton = document.getElementById("serverMenuManageRoles");
  if (menuButton) menuButton.hidden = !isCurrentServerOwner();
  const canCreate = hasClientPermission("manageChannels");
  const create = document.getElementById("createChannelButton");
  const emptyCreate = document.getElementById("emptyCreateChannel");
  if (create) create.hidden = !canCreate;
  if (emptyCreate) emptyCreate.hidden = !canCreate || !!state.channels.find((channel) => channel.id === state.channel);
}
function sortedClientRoles() {
  return [...state.roles].sort((a, b) => {
    if (a.id === "everyone") return 1;
    if (b.id === "everyone") return -1;
    return b.position - a.position;
  });
}
function openRoleManager() {
  if (!isCurrentServerOwner()) return;
  const modal = document.getElementById("roleManagerModal");
  selectedRoleId = sortedClientRoles()[0]?.id || "everyone";
  renderRoleManager();
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
}
function closeRoleManager() {
  const modal = document.getElementById("roleManagerModal");
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
}
function roleManagerFeedback(message = "") {
  document.getElementById("roleManagerFeedback").textContent = message;
}
function localRoleServer() {
  return state.servers.find((server) => server.id === state.serverId);
}
function updateLocalRoleData(callback) {
  const server = localRoleServer();
  if (!server) return false;
  callback(server);
  syncLocalServerRoles(server);
  return saveLocalState();
}
function renderRoleManager() {
  const roles = sortedClientRoles();
  if (!roles.some((role) => role.id === selectedRoleId)) selectedRoleId = roles[0]?.id || "everyone";
  const selected = roles.find((role) => role.id === selectedRoleId);
  const list = document.getElementById("roleManagerList");
  list.replaceChildren();
  const ownerLabel = document.createElement("div");
  ownerLabel.className = "role-owner-entry";
  ownerLabel.textContent = `👑 ${state.owner || username} · Dono`;
  document.getElementById("roleOwnerLabel").replaceChildren(ownerLabel);
  roles.forEach((role) => {
    const row = document.createElement("div");
    row.className = `role-list-row${role.id === selectedRoleId ? " selected" : ""}`;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "role-list-item";
    button.style.setProperty("--role-color", role.color || "#99aab5");
    button.textContent = role.name;
    button.addEventListener("click", () => { selectedRoleId = role.id; roleManagerFeedback(); renderRoleManager(); });
    row.append(button);
    if (role.id !== "everyone") {
      const up = document.createElement("button");
      up.type = "button"; up.className = "role-mini-action"; up.textContent = "↑"; up.title = "Mover cargo para cima";
      up.addEventListener("click", () => moveRole(role.id, "up"));
      const down = document.createElement("button");
      down.type = "button"; down.className = "role-mini-action"; down.textContent = "↓"; down.title = "Mover cargo para baixo";
      down.addEventListener("click", () => moveRole(role.id, "down"));
      row.append(up, down);
    }
    list.append(row);
  });
  document.getElementById("selectedRoleTitle").textContent = selected ? selected.name : "Selecione um cargo";
  document.getElementById("editRoleName").value = selected?.name || "";
  document.getElementById("editRoleName").disabled = selected?.id === "everyone";
  document.getElementById("editRoleColor").value = /^#[0-9a-f]{6}$/i.test(selected?.color || "") ? selected.color : "#5865f2";
  document.getElementById("editRoleColor").disabled = selected?.id === "everyone";
  const rolePermissions = document.getElementById("rolePermissionList");
  rolePermissions.replaceChildren();
  for (const permission of (state.permissionDefinitions.length ? state.permissionDefinitions : fallbackRolePermissions)) {
    const label = document.createElement("label");
    label.className = "role-permission";
    const input = document.createElement("input");
    input.type = "checkbox"; input.dataset.rolePermission = permission.id;
    input.checked = selected?.permissions?.[permission.id] === true;
    const name = document.createElement("span"); name.textContent = permission.label;
    label.append(input, name); rolePermissions.append(label);
  }
  document.getElementById("deleteRoleButton").disabled = !selected || selected.id === "everyone";
  document.getElementById("moveRoleUp").disabled = !selected || selected.id === "everyone" || roles.findIndex((role) => role.id === selected.id) === 0;
  document.getElementById("moveRoleDown").disabled = !selected || selected.id === "everyone" || roles.findIndex((role) => role.id === selected.id) === roles.length - 2;
  renderRoleMembers();
  renderChannelRolePermissions();
}
function renderRoleMembers() {
  const list = document.getElementById("roleMembersList");
  list.replaceChildren();
  if (!state.members.length) {
    const empty = document.createElement("p"); empty.textContent = "Ainda não há membros neste servidor."; list.append(empty); return;
  }
  state.members.forEach((member) => {
    const row = document.createElement("label"); row.className = "role-member-row";
    const name = document.createElement("span"); name.textContent = `${member.name}${member.online ? " · Online" : ""}`;
    const select = document.createElement("select");
    select.multiple = true; select.size = Math.min(4, Math.max(2, state.roles.length));
    select.setAttribute("aria-label", `Cargos de ${member.name}`);
    sortedClientRoles().filter((role) => role.id !== "everyone").forEach((role) => {
      const option = document.createElement("option"); option.value = role.id; option.textContent = role.name;
      option.selected = (member.roleIds || []).includes(role.id); select.append(option);
    });
    const owner = member.name.toLocaleLowerCase("pt-BR") === state.owner.toLocaleLowerCase("pt-BR");
    select.disabled = owner;
    select.title = owner ? "O dono tem a posição mais alta e não recebe outros cargos." : "Use Ctrl ou Cmd para selecionar vários cargos.";
    select.addEventListener("change", () => setMemberRoles(member.name, [...select.selectedOptions].map((option) => option.value)));
    if (owner) name.textContent += " · Dono";
    row.append(name, select); list.append(row);
  });
}
function setMemberRoles(member, roleIds) {
  if (localMode) {
    const saved = updateLocalRoleData((server) => {
      const key = member.toLocaleLowerCase("pt-BR");
      if (roleIds.length) server.memberRoles[key] = roleIds;
      else delete server.memberRoles[key];
    });
    if (!saved) return;
    renderRoleManager();
  } else if (!send({ type: "member-roles-update", member, roleIds })) roleManagerFeedback("Não foi possível salvar. Verifique a conexão e tente novamente.");
}
function renderChannelRolePermissions() {
  const channelSelect = document.getElementById("roleChannelSelect");
  const roleSelect = document.getElementById("roleChannelRoleSelect");
  const selectedChannel = channelSelect.value || state.channels[0]?.id || "";
  channelSelect.replaceChildren();
  state.channels.forEach((channel) => {
    const option = document.createElement("option"); option.value = channel.id; option.textContent = `${channel.type === "voice" ? "🔊" : "#"} ${channel.name}`;
    channelSelect.append(option);
  });
  if (state.channels.some((channel) => channel.id === selectedChannel)) channelSelect.value = selectedChannel;
  const selectedRole = roleSelect.value || selectedRoleId || "everyone";
  roleSelect.replaceChildren();
  sortedClientRoles().forEach((role) => {
    const option = document.createElement("option"); option.value = role.id; option.textContent = role.name; roleSelect.append(option);
  });
  if (state.roles.some((role) => role.id === selectedRole)) roleSelect.value = selectedRole;
  const channel = state.channels.find((item) => item.id === channelSelect.value);
  const role = state.roles.find((item) => item.id === roleSelect.value);
  const list = document.getElementById("roleChannelPermissionList");
  list.replaceChildren();
  const overrides = channel?.permissionOverrides?.[role?.id] || {};
  for (const permission of (state.permissionDefinitions.length ? state.permissionDefinitions : fallbackRolePermissions)) {
    const label = document.createElement("label"); label.className = "role-channel-permission";
    const name = document.createElement("span"); name.textContent = permission.label;
    const select = document.createElement("select"); select.dataset.channelPermission = permission.id;
    [["", "Herdar do cargo"], ["true", "Permitir"], ["false", "Negar"]].forEach(([value, text]) => {
      const option = document.createElement("option"); option.value = value; option.textContent = text; select.append(option);
    });
    select.value = typeof overrides[permission.id] === "boolean" ? String(overrides[permission.id]) : "";
    label.append(name, select); list.append(label);
  }
  const disabled = !channel || !role;
  channelSelect.disabled = disabled; roleSelect.disabled = disabled;
  document.getElementById("saveChannelRolePermissions").disabled = disabled;
}
function saveRole(role) {
  const permissions = Object.fromEntries([...document.querySelectorAll("[data-role-permission]")].map((input) => [input.dataset.rolePermission, input.checked]));
  const values = { roleId: role.id, name: document.getElementById("editRoleName").value.trim(), color: document.getElementById("editRoleColor").value, permissions };
  if (localMode) {
    const saved = updateLocalRoleData((server) => {
      const target = server.roles.find((item) => item.id === role.id);
      if (target) { target.name = role.id === "everyone" ? "@everyone" : values.name; target.color = values.color; target.permissions = permissions; }
    });
    if (!saved) { roleManagerFeedback("Não foi possível salvar no armazenamento local."); return; }
    roleManagerFeedback("Cargo salvo.");
    renderRoleManager();
  } else if (!send({ type: "role-update", ...values })) roleManagerFeedback("Não foi possível salvar. Verifique a conexão e tente novamente.");
}
function createRole(name) {
  if (localMode) {
    const server = localRoleServer();
    if (!server || server.roles.some((role) => role.name.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) { roleManagerFeedback("Já existe um cargo com esse nome."); return; }
    const everyone = server.roles.find((role) => role.id === "everyone");
    const role = { id: `role-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name, position: Math.max(0, ...server.roles.map((item) => item.position)) + 1, color: "#5865f2", permissions: { ...(everyone?.permissions || {}) } };
    const saved = updateLocalRoleData((target) => target.roles.push(role));
    if (!saved) return;
    selectedRoleId = role.id; renderRoleManager();
  } else if (!send({ type: "role-create", name })) roleManagerFeedback("Não foi possível criar o cargo. Verifique a conexão e tente novamente.");
}
function moveRole(roleId, direction) {
  if (localMode) {
    const saved = updateLocalRoleData((server) => {
      const roles = [...server.roles].filter((role) => role.id !== "everyone").sort((a, b) => a.position - b.position);
      const index = roles.findIndex((role) => role.id === roleId);
      const target = direction === "up" ? index + 1 : index - 1;
      if (index >= 0 && target >= 0 && target < roles.length) {
        [roles[index], roles[target]] = [roles[target], roles[index]];
        roles.forEach((role, position) => { role.position = position + 1; });
      }
    });
    if (!saved) return;
    renderRoleManager();
  } else if (!send({ type: "role-move", roleId, direction })) roleManagerFeedback("Não foi possível alterar a hierarquia.");
}
function deleteRole(roleId) {
  if (!window.confirm("Excluir este cargo? A ação não pode ser desfeita.")) return;
  if (localMode) {
    const saved = updateLocalRoleData((server) => {
      server.roles = server.roles.filter((role) => role.id !== roleId);
      for (const member of Object.keys(server.memberRoles)) server.memberRoles[member] = server.memberRoles[member].filter((id) => id !== roleId);
      for (const channel of server.channels) if (channel.permissionOverrides) delete channel.permissionOverrides[roleId];
    });
    if (!saved) return;
    selectedRoleId = "everyone"; renderRoleManager();
  } else if (!send({ type: "role-delete", roleId })) roleManagerFeedback("Não foi possível excluir o cargo.");
}
function saveChannelRolePermissions() {
  const channelId = document.getElementById("roleChannelSelect").value;
  const roleId = document.getElementById("roleChannelRoleSelect").value;
  const permissions = Object.fromEntries([...document.querySelectorAll("[data-channel-permission]")].map((select) => [
    select.dataset.channelPermission,
    select.value === "" ? null : select.value === "true"
  ]));
  if (localMode) {
    const saved = updateLocalRoleData((server) => {
      const channel = server.channels.find((item) => item.id === channelId);
      if (!channel) return;
      channel.permissionOverrides ||= {};
      const overrides = { ...(channel.permissionOverrides[roleId] || {}) };
      for (const [permission, value] of Object.entries(permissions)) {
        if (value === null) delete overrides[permission];
        else overrides[permission] = value;
      }
      if (Object.keys(overrides).length) channel.permissionOverrides[roleId] = overrides;
      else delete channel.permissionOverrides[roleId];
    });
    if (saved) roleManagerFeedback("Permissões do canal salvas.");
  } else if (!send({ type: "channel-permissions-update", channelId, roleId, permissions })) roleManagerFeedback("Não foi possível salvar as permissões do canal.");
}

const serverTemplateChannels = {
  custom: ["geral"],
  games: ["geral", "procurando-grupo", "clips-e-videos"],
  friends: ["geral", "fotos-e-videos", "eventos"],
  study: ["geral", "materiais", "duvidas"],
  school: ["geral", "avisos", "projetos"],
  community: ["geral", "avisos", "eventos"],
  creators: ["geral", "portfolios", "feedback"]
};
const serverTemplateDescriptions = {
  custom: "Comece com um servidor em branco.",
  games: "Canais para combinar partidas, conversar e compartilhar clipes.",
  friends: "Um espaço simples para conversar e compartilhar momentos.",
  study: "Organize materiais, perguntas e sessões de estudo.",
  school: "Reúna seu clube para avisos, projetos e conversas.",
  community: "Receba pessoas e organize avisos e eventos locais.",
  creators: "Compartilhe portfólios e receba feedback da comunidade."
};
let selectedServerTemplate = "custom";
let selectedServerAudience = "";

function showServerTemplateStep() {
  document.getElementById("serverTemplateStep").hidden = false;
  document.getElementById("serverAudienceStep").hidden = true;
  document.getElementById("createServerForm").hidden = true;
  document.getElementById("joinServerForm").hidden = true;
  document.getElementById("createServerTitle").textContent = "Criar seu servidor";
}
function showServerAudienceStep() {
  selectedServerTemplate = "custom";
  selectedServerAudience = "";
  document.getElementById("createServerModal").dataset.audience = "";
  document.getElementById("serverTemplateStep").hidden = true;
  document.getElementById("serverAudienceStep").hidden = false;
  document.getElementById("createServerForm").hidden = true;
  document.getElementById("joinServerForm").hidden = true;
  document.getElementById("createServerTitle").textContent = "Conte-nos mais sobre o seu servidor";
}
function showCreateServerForm() {
  document.getElementById("serverTemplateStep").hidden = true;
  document.getElementById("serverAudienceStep").hidden = true;
  document.getElementById("joinServerForm").hidden = true;
  document.getElementById("createServerForm").hidden = false;
  document.getElementById("createServerError").textContent = "";
  document.getElementById("createServerTitle").textContent = "Dê um nome ao seu servidor";
  document.getElementById("selectedTemplateDescription").textContent = serverTemplateDescriptions[selectedServerTemplate];
  requestAnimationFrame(() => document.getElementById("createServerName").focus());
}
function openCreateServerDialog() {
  const modal = document.getElementById("createServerModal");
  selectedServerTemplate = "custom";
  selectedServerAudience = "";
  document.getElementById("createServerModal").dataset.audience = "";
  document.getElementById("createServerName").value = "";
  document.getElementById("createServerError").textContent = "";
  document.getElementById("serverInviteCode").value = "";
  document.getElementById("joinServerError").textContent = "";
  showServerTemplateStep();
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
}
function closeCreateServerDialog() {
  const modal = document.getElementById("createServerModal");
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
  showServerTemplateStep();
}
function chooseServerTemplate(template) {
  if (!Object.prototype.hasOwnProperty.call(serverTemplateChannels, template)) return;
  selectedServerTemplate = template;
  selectedServerAudience = "";
  if (template === "custom") { showServerAudienceStep(); return; }
  showCreateServerForm();
}
function chooseServerAudience(audience) {
  if (!["friends", "community", "skip"].includes(audience)) return;
  selectedServerAudience = audience === "skip" ? "" : audience;
  document.getElementById("createServerModal").dataset.audience = selectedServerAudience;
  showCreateServerForm();
}
function showJoinServerStep() {
  document.getElementById("serverTemplateStep").hidden = true;
  document.getElementById("serverAudienceStep").hidden = true;
  document.getElementById("createServerForm").hidden = true;
  document.getElementById("joinServerForm").hidden = false;
  document.getElementById("createServerTitle").textContent = "Entrar em um servidor";
  document.getElementById("joinServerError").textContent = "";
  requestAnimationFrame(() => document.getElementById("serverInviteCode").focus());
}
function joinServerByInvite(event) {
  event.preventDefault();
  const rawInvite = document.getElementById("serverInviteCode").value.trim();
  let invite = rawInvite;
  try {
    const url = new URL(rawInvite);
    invite = url.searchParams.get("server") || url.searchParams.get("invite") || url.pathname.split("/").filter(Boolean).pop() || rawInvite;
  } catch {}
  const key = invite.toLocaleLowerCase("pt-BR");
  const server = state.servers.find((item) => item.id.toLocaleLowerCase("pt-BR") === key || item.name.toLocaleLowerCase("pt-BR") === key);
  if (server) {
    closeCreateServerDialog();
    selectServer(server.id);
    return;
  }
  if (localMode) {
    document.getElementById("joinServerError").textContent = "Não encontrei esse servidor. Confira o convite ou o nome e tente novamente.";
    return;
  }
  pendingServerJoin = true;
  if (!send({ type: "server-join", inviteCode: invite })) {
    pendingServerJoin = false;
    document.getElementById("joinServerError").textContent = "Conecte ao servidor e tente novamente.";
    return;
  }
  closeCreateServerDialog();
}
function createServer(event) {
  event.preventDefault();
  const input = document.getElementById("createServerName");
  const name = input.value.trim().slice(0, 48);
  if (!name) { input.focus(); return; }
  const audience = selectedServerAudience || document.getElementById("createServerModal").dataset.audience || "";
  const templateChannels = serverTemplateChannels[selectedServerTemplate] || [];
  if (localMode) {
    const id = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const channels = templateChannels.map((channelName, index) => {
      const channelId = `${id}-channel-${index + 1}`;
      state.history[channelId] = [];
      return { id: channelId, name: channelName, serverId: id, type: "text" };
    });
    const permissions = Object.fromEntries(fallbackRolePermissions.map(({ id: permission }) => [permission, ["viewChannels", "sendMessages", "connectVoice", "speak", "shareScreen"].includes(permission)]));
    state.servers.push({
      id, name, channels, audience, owner: username, members: [username], memberRoles: {},
      roles: [{ id: "everyone", name: "@everyone", position: 0, color: "#99aab5", permissions }]
    });
    state.serverId = id; state.channels = channels; state.channel = channels[0]?.id || "";
    syncLocalServerRoles(state.servers[state.servers.length - 1]);
    updateCommunityTitle(); saveLocalState(); renderServers(); renderChannel(); closeCreateServerDialog(); showCommunity();
    return;
  }
  if (!send({ type: "server-create", name, channels: templateChannels, audience })) {
    document.getElementById("createServerError").textContent = "Conecte ao servidor local e tente novamente.";
    return;
  }
  closeCreateServerDialog();
  showCommunity();
}
window.openCreateServerDialog = openCreateServerDialog;
window.closeCreateServerDialog = closeCreateServerDialog;
window.chooseServerTemplate = chooseServerTemplate;
window.showServerTemplateStep = showServerTemplateStep;
window.showServerAudienceStep = showServerAudienceStep;
window.chooseServerAudience = chooseServerAudience;
window.showJoinServerStep = showJoinServerStep;
window.createServer = createServer;
window.joinServerByInvite = joinServerByInvite;
function selectServer(id) {
  if (id !== state.serverId) {
    if (voice.active) leaveVoiceCall();
    if (localMode) {
      state.serverId = id;
      state.channels = state.servers.find((server) => server.id === id)?.channels || [];
      state.channel = "";
      syncLocalServerRoles(state.servers.find((server) => server.id === id));
      updateCommunityTitle(); saveLocalState(); renderChannel();
    } else {
      localStorage.setItem("hubb.serverId", id);
      send({ type: "server-select", serverId: id });
    }
  }
  showCommunity();
}

function updateCommunityTitle() {
  document.getElementById("communityTitle").textContent = state.servers.find((server) => server.id === state.serverId)?.name || "Hubb";
  updateServerActions();
}
function updateServerActions() {
  const hasServer = Boolean(state.serverId);
  const inviteButton = document.getElementById("inviteServerButton");
  const menuToggle = document.getElementById("serverMenuToggle");
  const menuInvite = document.getElementById("serverMenuInvite");
  if (inviteButton) inviteButton.hidden = !hasServer;
  if (menuToggle) menuToggle.disabled = !hasServer;
  if (menuInvite) menuInvite.disabled = !hasServer;
  const menuRoles = document.getElementById("serverMenuManageRoles");
  if (menuRoles) menuRoles.hidden = !hasServer || !isCurrentServerOwner();
  const menuDelete = document.getElementById("serverMenuDelete");
  if (menuDelete) menuDelete.hidden = !hasServer || !isCurrentServerOwner();
  if (!hasServer) closeServerMenu();
}
function closeServerMenu(restoreFocus = false) {
  const menu = document.getElementById("serverMenu");
  const toggle = document.getElementById("serverMenuToggle");
  if (!menu || !toggle) return;
  menu.hidden = true;
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-label", "Abrir menu do servidor");
  if (restoreFocus && !toggle.disabled) toggle.focus();
}
function deleteServer() {
  closeServerMenu();
  const serverId = state.serverId;
  const server = state.servers.find((item) => item.id === serverId);
  if (!serverId || !server || !isCurrentServerOwner()) return;
  if (!confirm(`Excluir o servidor "${server.name}" e todos os seus canais e mensagens? Essa ação não pode ser desfeita.`)) return;
  if (localMode) {
    const previousState = {
      servers: state.servers,
      history: { ...state.history },
      serverId: state.serverId,
      channel: state.channel,
      channels: state.channels,
      voiceStates: state.voiceStates,
      voiceRoomStartedAt: state.voiceRoomStartedAt
    };
    state.channels.forEach((channel) => { delete state.history[channel.id]; });
    state.servers = state.servers.filter((item) => item.id !== serverId);
    state.serverId = "";
    state.channel = "";
    state.channels = [];
    state.voiceStates = {};
    state.voiceRoomStartedAt = {};
    syncLocalServerRoles(null);
    if (!saveLocalState()) {
      Object.assign(state, previousState);
      syncLocalServerRoles(server);
      updateCommunityTitle();
      renderChannel();
      renderMembers();
      showCommunity();
      return;
    }
    localStorage.removeItem(`hubb.local.channel.${serverId}`);
    updateCommunityTitle();
    renderChannel();
    renderMembers();
    showFriends();
    document.getElementById("friendFeedback").textContent = `O servidor "${server.name}" foi excluído.`;
    return;
  }
  if (!send({ type: "server-delete" })) alert("Não foi possível excluir o servidor. Verifique a conexão e tente novamente.");
}
function openServerInviteDialog() {
  closeServerMenu();
  if (!state.serverId) return;
  const server = state.servers.find((item) => item.id === state.serverId);
  const modal = document.getElementById("serverInviteModal");
  const linkInput = document.getElementById("serverInviteLink");
  const copyButton = document.getElementById("copyServerInvite");
  const feedback = document.getElementById("serverInviteFeedback");
  document.getElementById("serverInviteTitle").textContent = `Convide pessoas para ${server?.name || "o servidor"}`;
  if (localMode) {
    linkInput.value = "";
    copyButton.disabled = true;
    feedback.textContent = "Os convites só funcionam com o servidor Hubb online.";
  } else {
    const inviteUrl = new URL(location.href);
    inviteUrl.hash = "";
    inviteUrl.searchParams.delete("localPreview");
    inviteUrl.searchParams.set("server", server?.inviteCode || "");
    linkInput.value = inviteUrl.href;
    copyButton.disabled = !server?.inviteCode;
    feedback.textContent = server?.inviteCode ? "" : "Não foi possível gerar o convite. Atualize a página e tente novamente.";
  }
  serverInviteReturnFocus = document.getElementById("inviteServerButton");
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
  document.getElementById("closeServerInvite").focus();
}
function closeServerInviteDialog() {
  const modal = document.getElementById("serverInviteModal");
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
  if (serverInviteReturnFocus?.isConnected && !serverInviteReturnFocus.hidden) serverInviteReturnFocus.focus();
  serverInviteReturnFocus = null;
}
async function copyServerInvite() {
  const input = document.getElementById("serverInviteLink");
  const feedback = document.getElementById("serverInviteFeedback");
  if (!input.value || localMode) return;
  try {
    await navigator.clipboard.writeText(input.value);
    feedback.textContent = "Link copiado.";
  } catch {
    input.focus();
    input.select();
    feedback.textContent = "Não foi possível copiar automaticamente. Selecione e copie o link acima.";
  }
}
function saveLocalState() {
  try {
    localStorage.setItem("hubb.local.servers", JSON.stringify(state.servers));
    localStorage.setItem("hubb.local.history", JSON.stringify(state.history));
    if (state.serverId) {
      localStorage.setItem("hubb.local.serverId", state.serverId);
      if (state.channel) localStorage.setItem(`hubb.local.channel.${state.serverId}`, state.channel);
      else localStorage.removeItem(`hubb.local.channel.${state.serverId}`);
    }
    else localStorage.removeItem("hubb.local.serverId");
    return true;
  } catch {
    alert("O armazenamento local ficou cheio. Remova anexos ou mensagens antigas e tente novamente.");
    return false;
  }
}
function syncLocalServerRoles(server) {
  if (!server) {
    state.roles = []; state.members = []; state.owner = ""; state.permissions = {};
    return;
  }
  const defaultPermissions = Object.fromEntries(fallbackRolePermissions.map(({ id }) => [id, ["viewChannels", "sendMessages", "connectVoice", "speak", "shareScreen"].includes(id)]));
  server.owner ||= server.createdBy || username;
  if (!Array.isArray(server.members)) server.members = [server.owner];
  if (!server.memberRoles || typeof server.memberRoles !== "object" || Array.isArray(server.memberRoles)) server.memberRoles = {};
  server.roles ||= [{ id: "everyone", name: "@everyone", position: 0, color: "#99aab5", permissions: defaultPermissions }];
  if (!server.roles.some((role) => role.id === "everyone")) server.roles.unshift({ id: "everyone", name: "@everyone", position: 0, color: "#99aab5", permissions: defaultPermissions });
  if (!server.members.some((name) => name.toLocaleLowerCase("pt-BR") === username.toLocaleLowerCase("pt-BR"))) server.members.push(username);
  const validRoleIds = new Set(server.roles.map((role) => role.id));
  for (const [member, roleIds] of Object.entries(server.memberRoles)) {
    const assigned = Array.isArray(roleIds) ? roleIds : [roleIds];
    server.memberRoles[member] = [...new Set(assigned.filter((id) => validRoleIds.has(id) && id !== "everyone"))];
  }
  state.roles = server.roles;
  state.owner = server.owner;
  state.permissionDefinitions = fallbackRolePermissions;
  state.members = server.members.map((name) => ({
    name,
    online: name.toLocaleLowerCase("pt-BR") === username.toLocaleLowerCase("pt-BR"),
    roleIds: server.memberRoles[name.toLocaleLowerCase("pt-BR")] || []
  }));
  state.permissions = state.owner.toLocaleLowerCase("pt-BR") === username.toLocaleLowerCase("pt-BR")
    ? Object.fromEntries(fallbackRolePermissions.map(({ id }) => [id, true]))
    : { ...(state.roles.find((role) => role.id === "everyone")?.permissions || {}) };
}
function initLocalMode() {
  try { const saved = JSON.parse(localStorage.getItem("hubb.local.servers") || "[]"); state.servers = Array.isArray(saved) ? saved : []; } catch { state.servers = []; }
  try { const saved = JSON.parse(localStorage.getItem("hubb.local.history") || "{}"); state.history = saved && !Array.isArray(saved) && typeof saved === "object" ? saved : {}; } catch { state.history = {}; }
  if (localPreviewMode && !state.servers.length) {
    const serverId = "local-preview-server";
    const channels = [
      { id: "local-preview-general", name: "geral", serverId, type: "text" },
      { id: "local-preview-voice", name: "sala-de-voz", serverId, type: "voice" }
    ];
    state.servers = [{ id: serverId, name: "Teste de compartilhamento", channels }];
    state.history[channels[0].id] = [];
    state.history[channels[1].id] = [];
    state.serverId = serverId;
    state.channels = channels;
    state.channel = channels[1].id;
    saveLocalState();
  }
  state.serverId = localStorage.getItem("hubb.local.serverId") || state.servers[0]?.id || "";
  if (!state.servers.some((server) => server.id === state.serverId)) state.serverId = state.servers[0]?.id || "";
  state.channels = state.servers.find((server) => server.id === state.serverId)?.channels || [];
  syncLocalServerRoles(state.servers.find((server) => server.id === state.serverId));
  const savedChannel = state.serverId && localStorage.getItem(`hubb.local.channel.${state.serverId}`);
  if (state.channels.some((channel) => channel.id === savedChannel)) state.channel = savedChannel;
  updateCommunityTitle(); renderServers(); renderChannel();
  setConnectionStatus("Prévia local", "Prévia local");
}

function setConnectionStatus(community, friends, online = true) {
  document.getElementById("communityStatus").textContent = community;
  document.getElementById("friendsStatus").textContent = friends;
  document.querySelectorAll(".presence-label i").forEach((dot) => dot.classList.toggle("offline", !online));
}

function channelSymbolNode(type) {
  if (type === "voice") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("channel-speaker-icon");
    const speaker = document.createElementNS("http://www.w3.org/2000/svg", "path");
    speaker.setAttribute("d", "M3 9v6h4l5 4V5L7 9H3Z"); speaker.setAttribute("fill", "currentColor");
    const waves = document.createElementNS("http://www.w3.org/2000/svg", "path");
    waves.setAttribute("d", "M16 9a5 5 0 0 1 0 6M18.5 6.5a8.5 8.5 0 0 1 0 11");
    waves.setAttribute("fill", "none"); waves.setAttribute("stroke", "currentColor"); waves.setAttribute("stroke-width", "2"); waves.setAttribute("stroke-linecap", "round");
    svg.append(speaker, waves);
    return svg;
  }
  const symbol = document.createElement("span");
  symbol.textContent = type === "forum" ? "▤" : "#";
  return symbol;
}

function renderChannelList() {
  channelList.replaceChildren();
  voiceChannelList.replaceChildren();
  const textList = document.createDocumentFragment();
  const voiceList = document.createDocumentFragment();
  const textChannels = state.channels.filter((channel) => (channel.type || "text") !== "voice");
  const voiceChannels = state.channels.filter((channel) => channel.type === "voice");
  const appendChannel = (channel, list, voice = false) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `${voice ? "voice-channel" : "channel"}${channel.id === state.channel ? " active" : ""}`;
    button.dataset.channel = channel.id;
    const type = channel.type || "text";
    const hash = document.createElement("span"); hash.className = "hash";
    hash.append(channelSymbolNode(type));
    const label = document.createElement("span"); label.textContent = channel.name;
    button.append(hash, label);
    if (channel.private) {
      const lock = document.createElement("span"); lock.className = "channel-private-mark"; lock.textContent = "🔒"; lock.setAttribute("aria-label", "Canal privado"); button.append(lock);
    }
    list.append(button);
  };
  textChannels.forEach((channel) => appendChannel(channel, textList));
  voiceChannels.forEach((channel) => appendChannel(channel, voiceList, true));
  channelList.append(textList);
  voiceChannelList.append(voiceList);
  const emptyText = document.createElement("p");
  emptyText.className = "empty-channel-list"; emptyText.textContent = "Crie um canal para começar.";
  emptyText.hidden = textChannels.length > 0; channelList.append(emptyText);
  const emptyVoice = document.createElement("p");
  emptyVoice.className = "empty-channel-list"; emptyVoice.textContent = "Nenhuma sala de voz criada.";
  emptyVoice.hidden = voiceChannels.length > 0; voiceChannelList.append(emptyVoice);
}

function channelGroupStorageKey(group) {
  return `hubb.channelGroup.${encodeURIComponent(state.serverId || "inicio")}.${group}`;
}

function setChannelGroupCollapsed(group, collapsed, persist = true) {
  const content = group === "voice" ? voiceChannelList : channelList;
  const button = document.querySelector(`[data-channel-group-toggle="${group}"]`);
  if (!content || !button) return;
  content.hidden = collapsed;
  button.classList.toggle("is-collapsed", collapsed);
  button.setAttribute("aria-expanded", String(!collapsed));
  const label = group === "voice" ? "canais de voz" : "canais de texto";
  button.setAttribute("aria-label", `${collapsed ? "Expandir" : "Recolher"} ${label}`);
  button.title = collapsed ? "Expandir canais" : "Recolher canais";
  if (persist) {
    try { localStorage.setItem(channelGroupStorageKey(group), String(collapsed)); } catch { /* keep the current page state */ }
  }
}

function restoreChannelGroupState() {
  ["text", "voice"].forEach((group) => {
    let collapsed = false;
    try { collapsed = localStorage.getItem(channelGroupStorageKey(group)) === "true"; } catch {}
    setChannelGroupCollapsed(group, collapsed, false);
  });
}

function attachmentNode(attachment) {
  if (!attachment) return null;
  const link = document.createElement("a");
  link.className = "message-attachment";
  link.href = attachment.data; link.download = attachment.name;
  if (/^image\/(?:png|jpeg|gif|webp)$/i.test(attachment.type || "")) {
    const image = document.createElement("img");
    image.className = "message-attachment-image";
    image.src = attachment.data;
    image.alt = attachment.name;
    link.append(image, document.createTextNode(`↧  ${attachment.name}`));
  } else link.textContent = `↧  ${attachment.name}`;
  return link;
}

function renderMessage(container, message, mode, target = "") {
  const article = document.createElement("article");
  article.className = "message";
  const avatar = document.createElement("span");
  avatar.className = `avatar ${colors[(message.color || 0) % colors.length]}`;
  setAvatar(avatar, profileAvatar(message.username), message.username.slice(0, 2).toUpperCase());
  const body = document.createElement("div"); body.className = "message-body";
  const meta = document.createElement("div"); meta.className = "message-meta";
  const name = document.createElement("strong"); name.textContent = message.username;
  const time = document.createElement("span");
  time.textContent = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(new Date(message.timestamp));
  meta.append(name, time);
  body.append(meta);
  if (message.text) { const text = document.createElement("p"); text.textContent = message.text; body.append(text); }
  const attachment = attachmentNode(message.attachment);
  if (attachment) body.append(attachment);
  const reactions = document.createElement("div"); reactions.className = "message-reactions";
  for (const [emoji, names] of Object.entries(message.reactions || {})) {
    const button = document.createElement("button"); button.type = "button"; button.dataset.emoji = emoji;
    button.dataset.reactId = message.id; button.dataset.mode = mode; button.dataset.target = target;
    button.textContent = `${emoji} ${names.length}`; reactions.append(button);
  }
  const addReaction = document.createElement("button"); addReaction.type = "button"; addReaction.className = "add-reaction";
  addReaction.dataset.reactId = message.id; addReaction.dataset.mode = mode; addReaction.dataset.target = target;
  addReaction.dataset.emoji = "👍"; addReaction.textContent = "+ 👍"; reactions.append(addReaction);
  if ((message.reactions && Object.keys(message.reactions).length) || message.id) body.append(reactions);
  article.append(avatar, body); container.append(article);
}

function renderChannel() {
  messages.querySelectorAll(".message").forEach((el) => el.remove());
  const current = state.channels.find((item) => item.id === state.channel);
  const isVoiceChannel = current?.type === "voice";
  updateRoleControls();
  const channelKind = current?.type === "forum" ? "Fórum" : isVoiceChannel ? "Voz" : "Texto";
  const items = state.history[state.channel] || [];
  const titleIcon = document.getElementById("channelTitleIcon"); titleIcon.replaceChildren(channelSymbolNode(current?.type || "text"));
  channelTitle.textContent = current ? current.name : "Selecione um canal";
  document.querySelector(".chat-area").classList.toggle("voice-channel-active", isVoiceChannel);
  document.getElementById("messages").hidden = isVoiceChannel;
  document.getElementById("voiceRoomView").hidden = !isVoiceChannel;
  document.querySelector(".composer-wrap").hidden = isVoiceChannel;
  document.getElementById("voiceCallBtn").hidden = isVoiceChannel;
  document.querySelector(".search-box").hidden = isVoiceChannel;
  const canSend = !!current && !isVoiceChannel && hasClientPermission("sendMessages", current.id);
  channelInput.disabled = !canSend;
  channelInput.placeholder = isVoiceChannel ? "Entre na sala pelo botão de chamada" : !current ? "Crie um canal antes de enviar mensagens" : canSend ? `Conversar em #${current.name}` : "Seu cargo não pode enviar mensagens neste canal";
  document.getElementById("attachButton").disabled = !canSend;
  document.getElementById("gifButton").disabled = !canSend;
  document.getElementById("emojiButton").disabled = !canSend;
  document.querySelector("#messageForm button[type='submit']").disabled = !canSend;
  document.getElementById("emptyCreateChannel").hidden = !!current || !hasClientPermission("manageChannels");
  channelIntro.hidden = !isVoiceChannel && items.length > 0;
  if (current) {
    channelIntro.querySelector(".intro-icon").replaceChildren(channelSymbolNode(current.type || "text"));
    channelIntro.querySelector("h3").textContent = isVoiceChannel ? `Sala de voz ${current.name}` : `Bem-vindo ao canal ${channelKind === "Fórum" ? "▤" : "#"}${current.name}`;
    channelIntro.querySelector("p").textContent = isVoiceChannel ? "Clique no telefone acima para entrar nesta sala de voz." : current.type === "forum" ? "Este espaço está pronto para organizar as conversas por assunto." : "Este canal está pronto. Comece a conversa quando quiser.";
  } else {
    channelIntro.querySelector("h3").textContent = "Escolha por onde começar";
    channelIntro.querySelector("p").textContent = "Crie seu primeiro canal de texto para conversar com sua comunidade.";
  }
  items.forEach((message) => renderMessage(messages, message, "channel"));
  renderChannelList(); restoreChannelGroupState(); filterMessages(); messages.scrollTop = messages.scrollHeight;
  if (isVoiceChannel) renderVoiceRoom(); else renderVoiceConnectionPanel();
}

function renderVoiceRoom() {
  const channel = state.channels.find((item) => item.id === state.channel && item.type === "voice");
  document.querySelector(".app-shell").classList.toggle("voice-stage-active", !!channel && voice.active);
  renderVoiceConnectionPanel(channel);
  renderVoiceConnectedPanel();
  if (!channel) return;
  document.getElementById("voiceRoomStageTitle").textContent = `Voz · ${channel.name}`;
  document.getElementById("voiceRoomStatus").textContent = voice.active
    ? `${voice.peers.size + 1} ${voice.peers.size === 0 ? "pessoa conectada" : "pessoas conectadas"}`
    : localMode ? "A prévia local não conecta participantes" : "Entre para conversar nesta sala";
  document.getElementById("voiceRoomJoinButton").hidden = voice.active;
  document.getElementById("voiceRoomJoinButton").title = localMode
    ? "Inicie o servidor Hubb para usar chamadas de voz."
    : "";
  document.getElementById("voiceRoomMicButton").hidden = !voice.active;
  document.getElementById("voiceRoomCameraButton").hidden = !voice.active;
  document.getElementById("voiceRoomShareButton").hidden = !voice.active;
  document.getElementById("voiceRoomLeaveButton").hidden = !voice.active;
  document.getElementById("voiceRoomFullscreenButton").hidden = !voice.active;
  document.getElementById("voiceRoomCameraButton").classList.toggle("active", !!voice.videoTrack);
  document.getElementById("voiceRoomCameraButton").setAttribute("aria-pressed", String(!!voice.videoTrack));
  const microphoneLabel = voice.muted ? "Ativar microfone" : "Silenciar microfone";
  const cameraLabel = voice.videoTrack ? "Desligar câmera" : "Ligar câmera";
  const microphoneButton = document.getElementById("voiceRoomMicButton");
  const cameraButton = document.getElementById("voiceRoomCameraButton");
  microphoneButton.querySelector(".control-label").textContent = microphoneLabel;
  microphoneButton.setAttribute("aria-label", microphoneLabel);
  microphoneButton.title = microphoneLabel;
  cameraButton.querySelector(".control-label").textContent = cameraLabel;
  cameraButton.setAttribute("aria-label", cameraLabel);
  cameraButton.title = cameraLabel;
  const shareButton = document.getElementById("voiceRoomShareButton");
  shareButton.querySelector("span").textContent = voice.screenTrack ? "Parar transmissão" : "Iniciar transmissão";
  shareButton.setAttribute("aria-label", voice.screenTrack ? "Parar transmissão" : "Iniciar transmissão");
  shareButton.classList.toggle("is-sharing", !!voice.screenTrack);
  shareButton.setAttribute("aria-pressed", String(!!voice.screenTrack));

  const container = document.getElementById("voiceRoomParticipants");
  container.replaceChildren();
  const participants = [
    ...(voice.active ? [{ name: username, self: true, speaking: voice.speaking, muted: voice.muted, deafened: voice.deafened, record: null }] : []),
    ...[...voice.peers.values()].map((record) => {
      const member = (state.voiceStates[state.channel] || []).find((item) => item.id === record.id || item.username === record.name);
      return {
        name: record.name,
        self: false,
        speaking: !!member?.speaking,
        muted: !!member?.muted,
        deafened: !!member?.deafened,
        record
      };
    })
  ];
  if (!participants.length) {
    const empty = document.createElement("div"); empty.className = "voice-room-empty";
    const icon = document.createElement("span"); icon.textContent = "◖";
    const title = document.createElement("strong"); title.textContent = "A sala está vazia";
    const hint = document.createElement("p"); hint.textContent = "Entre na voz para aparecer aqui e conversar com sua comunidade.";
    empty.append(icon, title, hint); container.append(empty);
  }
  participants.forEach((participant) => {
    const tile = document.createElement("article"); tile.className = `voice-person-tile${participant.self ? " self" : ""}`;
    tile.classList.toggle("is-speaking", participant.speaking);
    const videoTrack = participant.self
      ? voice.screenTrack || voice.videoTrack
      : participant.record?.videoTracks?.find((track) => track.readyState === "live" && !track.muted && !participant.record.endedScreenStreamIds.has(participant.record.videoStreamIds.get(track.id)));
    if (videoTrack) {
      const video = document.createElement("video"); video.autoplay = true; video.playsInline = true; video.muted = participant.self;
      video.className = "voice-person-video";
      video.srcObject = new MediaStream([videoTrack]);
      tile.append(video);
      const fullscreenButton = document.createElement("button");
      fullscreenButton.type = "button";
      fullscreenButton.className = "voice-person-fullscreen";
      fullscreenButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9V3h6M15 3h6v6m0 6v6h-6M9 21H3v-6"></path></svg>';
      fullscreenButton.setAttribute("aria-label", "Assistir transmissão em tela cheia");
      fullscreenButton.title = "Assistir transmissão em tela cheia";
      fullscreenButton.addEventListener("click", async () => {
        try {
          if (document.fullscreenElement === tile) await document.exitFullscreen();
          else if (tile.requestFullscreen) await tile.requestFullscreen();
          else alert("A tela cheia não é compatível com este navegador.");
        } catch (error) {
          console.error("Não foi possível abrir a transmissão em tela cheia", error);
          alert("Não foi possível abrir a transmissão em tela cheia.");
        }
      });
      tile.append(fullscreenButton);
    } else {
      const avatar = document.createElement("span"); avatar.className = "voice-person-avatar";
      avatar.classList.toggle("is-speaking", participant.speaking);
      const image = profileAvatar(participant.name);
      if (image) { const img = document.createElement("img"); img.src = image; img.alt = ""; avatar.append(img); }
      else avatar.textContent = participant.name.slice(0, 2).toUpperCase();
      tile.append(avatar);
    }
    const screenAudioControl = participant.record ? createScreenAudioControl(participant.record) : null;
    if (screenAudioControl) tile.append(screenAudioControl);
    const caption = document.createElement("div"); caption.className = "voice-person-caption";
    const name = document.createElement("strong"); name.textContent = participant.self ? `${participant.name} (você)` : participant.name;
    if (participant.muted) caption.append(createVoiceStateButton("microphone", true, false));
    if (participant.deafened) caption.append(createVoiceStateButton("deafen", true, false));
    caption.append(name); tile.append(caption); container.append(tile);
  });
}

document.addEventListener("fullscreenchange", () => {
  document.querySelectorAll(".voice-person-fullscreen").forEach((button) => {
    const isFullscreen = document.fullscreenElement === button.closest(".voice-person-tile");
    button.innerHTML = isFullscreen
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3v6H3m12-6v6h6m0 6h-6v6M9 21v-6H3"></path></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9V3h6M15 3h6v6m0 6v6h-6M9 21H3v-6"></path></svg>';
    button.setAttribute("aria-label", isFullscreen ? "Sair da tela cheia" : "Assistir transmissão em tela cheia");
    button.title = isFullscreen ? "Sair da tela cheia" : "Assistir transmissão em tela cheia";
  });

});

async function toggleVoiceStageFullscreen() {
  const stage = document.querySelector(".app-shell");
  try {
    if (document.fullscreenElement === stage) await document.exitFullscreen();
    else if (stage.requestFullscreen) await stage.requestFullscreen();
    else { alert("A tela cheia não é compatível com este navegador."); return; }
  } catch (error) {
    console.error("Não foi possível alternar para tela cheia", error);
    alert("Não foi possível alternar para tela cheia.");
  }
}

function renderVoiceConnectedPanel() {
  const panel = document.getElementById("voiceConnectedPanel");
  const userArea = document.getElementById("sidebarUserArea");
  if (!panel) return;
  panel.hidden = !voice.active;
  userArea.classList.toggle("has-voice-connection", voice.active);
  if (!voice.active) return;
  const channel = state.channels.find((item) => item.id === state.channel);
  document.getElementById("voiceConnectedRoom").textContent = channel ? `${state.servers.find((server) => server.id === state.serverId)?.name || "Servidor"} / ${channel.name}` : "Chamada de voz";
  const cameraButton = document.getElementById("voiceConnectedCamera");
  cameraButton.classList.toggle("is-active", !!voice.videoTrack);
  cameraButton.setAttribute("aria-pressed", String(!!voice.videoTrack));
  cameraButton.title = voice.videoTrack ? "Desligar câmera" : "Ligar câmera";
  cameraButton.setAttribute("aria-label", cameraButton.title);
  const shareButton = document.getElementById("voiceConnectedShare");
  shareButton.classList.toggle("is-sharing", !!voice.screenTrack);
  shareButton.setAttribute("aria-pressed", String(!!voice.screenTrack));
  shareButton.title = voice.screenTrack ? "Parar compartilhamento" : "Compartilhar tela";
  shareButton.setAttribute("aria-label", shareButton.title);
}

function formatElapsedSeconds(totalSeconds) {
  totalSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatVoiceDuration() {
  const totalSeconds = voice.connectedAt ? Math.floor((Date.now() - voice.connectedAt) / 1000) : 0;
  return formatElapsedSeconds(totalSeconds);
}

function formatVoiceRoomDuration(channelId, members = state.voiceStates[channelId] || []) {
  let startedAt = Number(state.voiceRoomStartedAt[channelId]);
  if (!Number.isFinite(startedAt) || startedAt <= 0) {
    const memberStartTimes = members
      .map((member) => Number(member.joinedAt))
      .filter((timestamp) => Number.isFinite(timestamp) && timestamp > 0);
    startedAt = memberStartTimes.length ? Math.min(...memberStartTimes) : 0;
  }
  return formatElapsedSeconds(startedAt ? (Date.now() - startedAt) / 1000 : 0);
}

function updateVoiceDuration() {
  document.querySelectorAll(".voice-channel-duration").forEach((display) => {
    const channelId = display.closest(".voice-channel")?.dataset.channel;
    display.textContent = channelId
      ? formatVoiceRoomDuration(channelId)
      : formatVoiceDuration();
  });
  renderVoiceConnectedPanel();
  updateVoiceInviteCountdown();
}

function startVoiceDuration() {
  voice.connectedAt = Date.now();
  updateVoiceDuration();
}

function stopVoiceDuration() {
  voice.connectedAt = 0;
  updateVoiceDuration();
}

function startVoiceInviteCountdown() {
  clearInterval(voiceInviteTimer);
  voice.inviteExpiresAt = Date.now() + 10_000;
  updateVoiceInviteCountdown();
  voiceInviteTimer = setInterval(updateVoiceInviteCountdown, 50);
}

function stopVoiceInviteCountdown() {
  clearInterval(voiceInviteTimer);
  voiceInviteTimer = 0;
  voice.inviteExpiresAt = 0;
  document.querySelectorAll(".voice-channel-invite-wrap").forEach((element) => element.remove());
}

function updateVoiceInviteCountdown() {
  const remaining = Math.max(0, voice.inviteExpiresAt - Date.now());
  const percent = Math.max(0, remaining / 10_000) * 100;
  document.querySelectorAll(".voice-invite-ring").forEach((element) => element.style.setProperty("--invite-progress", `${percent}%`));
  if (voice.inviteExpiresAt && remaining <= 0) {
    voice.inviteExpiresAt = 0;
    clearInterval(voiceInviteTimer); voiceInviteTimer = 0;
    document.querySelectorAll(".voice-channel-invite-wrap").forEach((element) => element.remove());
  }
}

function createVoiceStateButton(kind, active, interactive) {
  const isMicrophone = kind === "microphone";
  const button = document.createElement(interactive ? "button" : "span");
  if (interactive) button.type = "button";
  button.className = `voice-presence-state${active ? " is-active" : ""}${interactive ? " is-interactive" : ""}`;
  let label;
  if (interactive) label = isMicrophone ? active ? "Ativar microfone" : "Silenciar microfone" : active ? "Ativar áudio" : "Desativar áudio";
  else label = isMicrophone ? "Microfone silenciado" : "Áudio desativado";
  button.title = label;
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(active));
  if (!interactive) button.setAttribute("role", "img");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "path");
  icon.setAttribute("d", isMicrophone
    ? "M9 4a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0V4ZM5 10a7 7 0 0 0 14 0M12 18v3m-4 0h8"
    : "M3 13v-1a9 9 0 0 1 18 0v1M3 12h4v8H5a2 2 0 0 1-2-2zm18 0h-4v8h2a2 2 0 0 0 2-2z");
  svg.append(icon);
  if (active) {
    const slash = document.createElementNS("http://www.w3.org/2000/svg", "path");
    slash.setAttribute("d", "m4 4 16 16"); slash.setAttribute("class", "voice-presence-slash"); svg.append(slash);
  }
  button.append(svg);
  if (interactive) button.addEventListener("click", isMicrophone ? toggleMicrophone : toggleDeafen);
  return button;
}

function renderVoiceConnectionPanel() {
  voiceChannelList.querySelectorAll(".voice-channel-presence").forEach((element) => element.remove());
  voiceChannelList.querySelectorAll('.voice-channel').forEach((button) => {
    const room = state.channels.find((item) => item.id === button.dataset.channel);
    const members = [...(state.voiceStates[button.dataset.channel] || [])];
    if (voice.active && button.dataset.channel === state.channel && !members.some((member) => member.self)) {
      members.unshift({ id: 'local-session', username, avatar: localStorage.getItem('hubb.avatar') || profileAvatar(username), self: true, muted: voice.muted, deafened: voice.deafened, speaking: voice.speaking, joinedAt: voice.connectedAt });
    }
    button.classList.toggle('is-connected', members.length > 0);
    let badge = button.querySelector('.voice-channel-live');
    if (members.length && !badge) { badge = document.createElement('span'); badge.className = 'voice-channel-live'; button.append(badge); }
    if (members.length) {
      badge.replaceChildren();
      const indicator = document.createElement('i'); indicator.setAttribute('aria-hidden', 'true');
      const count = document.createElement('span');
      count.className = 'voice-channel-duration';
      count.textContent = formatVoiceRoomDuration(button.dataset.channel, members);
      badge.append(indicator, count);
      badge.title = `Sala em uso há ${formatVoiceRoomDuration(button.dataset.channel, members)}`;
    } else badge?.remove();
    if (!members.length || !room) return;

    const presence = document.createElement('div'); presence.className = 'voice-channel-presence'; presence.dataset.channel = room.id;
    members.forEach((member) => {
      const userRow = document.createElement('div'); userRow.className = 'voice-channel-presence-user';
      const avatar = document.createElement('span'); avatar.className = 'avatar voice-presence-avatar';
      avatar.classList.toggle('is-speaking', member.self ? voice.active && voice.speaking : !!member.speaking);
      const avatarStatus = document.createElement('i'); avatarStatus.className = 'status-dot'; avatar.append(avatarStatus);
      setAvatar(avatar, member.avatar || profileAvatar(member.username), member.username.slice(0, 2).toUpperCase());
      const details = document.createElement('span'); details.className = 'voice-channel-presence-meta';
      const name = document.createElement(member.self ? 'strong' : 'button');
      name.textContent = member.username;
      if (!member.self) {
        name.type = 'button';
        name.className = 'voice-presence-name';
        name.setAttribute('aria-expanded', String(openPeerAudioMenu === member.username));
        name.addEventListener('click', () => {
          openPeerAudioMenu = openPeerAudioMenu === member.username ? "" : member.username;
          renderVoiceConnectionPanel();
        });
      }
      const status = document.createElement('small');
      const dot = document.createElement('i'); dot.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span'); label.textContent = 'Na sala';
      status.append(dot, label);
      details.append(name, status); userRow.append(avatar, details);
      const controls = document.createElement('span'); controls.className = 'voice-presence-controls';
      if (member.muted) controls.append(createVoiceStateButton('microphone', true, !!member.self));
      if (member.deafened) controls.append(createVoiceStateButton('deafen', true, !!member.self));
      if (controls.childElementCount) userRow.append(controls);
      presence.append(userRow);
      if (!member.self && openPeerAudioMenu === member.username) presence.append(createPeerAudioMenu(member.username));

      if (member.self && voice.active && room.id === state.channel && voice.inviteExpiresAt > Date.now()) {
        const inviteWrap = document.createElement('div'); inviteWrap.className = 'voice-channel-invite-wrap';
        const invite = document.createElement('button'); invite.type = 'button'; invite.className = 'voice-channel-invite';
        const ring = document.createElement('span'); ring.className = 'voice-invite-ring';
        ring.style.setProperty('--invite-progress', `${Math.max(0, (voice.inviteExpiresAt - Date.now()) / 10_000) * 100}%`);
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("viewBox", "0 0 24 24"); icon.setAttribute("class", "voice-invite-glyph"); icon.setAttribute("aria-hidden", "true");
        const iconPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
        iconPath.setAttribute("d", "M15 19a6 6 0 0 0-12 0m6-10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm9-3v6m-3-3h6");
        icon.append(iconPath); ring.append(icon);
        const inviteLabel = document.createElement('span'); inviteLabel.textContent = 'Convidar para voz';
        const arrow = document.createElement('span'); arrow.textContent = '›'; arrow.setAttribute('aria-hidden', 'true');
        invite.append(ring, inviteLabel, arrow); invite.addEventListener('click', openVoiceInvitePanel);
        inviteWrap.append(invite); presence.append(inviteWrap);
      }
    });
    button.after(presence);
  });
}
function openVoiceInvitePanel() {
  document.getElementById("voiceActivityPicker").hidden = true;
  const panel = document.getElementById("voiceInvitePanel");
  panel.hidden = false;
  renderVoiceInvitePanel();
  document.getElementById("voiceRoomView").scrollIntoView({ block: "nearest" });
}

function renderVoiceInvitePanel() {
  const panel = document.getElementById("voiceInvitePanel");
  panel.replaceChildren();
  const title = document.createElement("strong"); title.textContent = "Convidar um amigo"; panel.append(title);
  if (!voice.active) {
    const note = document.createElement("p"); note.textContent = "Entre na sala de voz para enviar convites."; panel.append(note); return;
  }
  if (!state.friends.length) {
    const note = document.createElement("p"); note.textContent = "Adicione amigos para convidá-los para a sala."; panel.append(note); return;
  }
  state.friends.forEach((friend) => {
    const button = document.createElement("button"); button.type = "button"; button.textContent = `${friend.name}${friend.online ? " · Online" : ""}`;
    button.disabled = !friend.online;
    button.addEventListener("click", () => {
      if (localMode || !send({ type: "voice-invite", name: friend.name })) {
        const note = document.createElement("p"); note.textContent = "Conecte ao servidor Hubb para enviar convites."; panel.append(note); return;
      }
      button.disabled = true; button.textContent = `${friend.name} · Convite enviado`;
    });
    panel.append(button);
  });
}

function handleVoiceInvite(data) {
  const label = data.channelName || state.channels.find((item) => item.id === data.channel)?.name || "sala de voz";
  if (!confirm(`${data.peer.username} convidou você para ${label}. Entrar?`)) return;
  if (voice.active) leaveVoiceCall();
  if (data.serverId && data.serverId !== state.serverId) {
    pendingVoiceInvite = data;
    if (!send({ type: "server-select", serverId: data.serverId })) {
      pendingVoiceInvite = null; alert("Não foi possível abrir essa comunidade.");
    }
    return;
  }
  const channel = state.channels.find((item) => item.id === data.channel);
  if (!channel) { alert("Essa sala de voz não está disponível para sua conta."); return; }
  selectChannel(channel.id);
  joinVoiceCall(true);
}

function filterMessages() {
  const query = searchInput.value.trim().toLocaleLowerCase("pt-BR");
  messages.querySelectorAll(".message").forEach((message) => { message.hidden = !!query && !message.textContent.toLocaleLowerCase("pt-BR").includes(query); });
}

function selectChannel(id, join = true) {
  if (!state.channels.some((channel) => channel.id === id)) return;
  if (voice.active && id !== state.channel) leaveVoiceCall();
  state.channel = id; state.dmTarget = "";
  if (localMode) saveLocalState();
  else if (join && socketState.socket?.readyState === WebSocket.OPEN) socketState.socket.send(JSON.stringify({ type: "join", channel: id }));
  renderChannel(); showCommunity();
}

function enterVoiceChannel(id) {
  if (voice.active && state.channel !== id) leaveVoiceCall();
  selectChannel(id);
  joinVoiceCall();
}

function createChannel() {
  if (!state.serverId) { alert("Crie uma comunidade antes de criar canais."); return; }
  if (!hasClientPermission("manageChannels")) { alert("Seu cargo não pode criar canais."); return; }
  const modal = document.getElementById("channelCreateModal");
  const form = document.getElementById("channelCreateForm");
  form.reset();
  document.getElementById("channelCreateError").textContent = "";
  document.getElementById("submitChannelCreate").disabled = true;
  updateChannelCreateType();
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
  requestAnimationFrame(() => document.getElementById("channelCreateName").focus());
}

function updateChannelCreateType() {
  const type = document.querySelector("input[name='channelType']:checked")?.value || "text";
  document.getElementById("channelCreatePrefix").replaceChildren(channelSymbolNode(type));
  document.querySelectorAll(".channel-type-option").forEach((option) => {
    option.classList.toggle("selected", option.querySelector("input").checked);
  });
}

function closeChannelCreateDialog() {
  const modal = document.getElementById("channelCreateModal");
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
  document.getElementById("channelCreateError").textContent = "";
}

function submitCreateChannel(event) {
  event.preventDefault();
  if (!hasClientPermission("manageChannels")) { document.getElementById("channelCreateError").textContent = "Seu cargo não pode criar canais."; return; }
  const input = document.getElementById("channelCreateName");
  const name = input.value.trim().replace(/\s+/g, "-").replace(/[<>#\u0000-\u001f]/g, "").slice(0, 40).toLocaleLowerCase("pt-BR");
  const type = document.querySelector("input[name='channelType']:checked")?.value || "text";
  const isPrivate = document.getElementById("channelCreatePrivate").checked;
  const error = document.getElementById("channelCreateError");
  if (!name) { error.textContent = "Digite um nome para o canal."; input.focus(); return; }
  if (state.channels.some((channel) => channel.name.toLocaleLowerCase("pt-BR") === name)) {
    error.textContent = "Já existe um canal com esse nome nesta comunidade."; input.focus(); return;
  }
  if (localMode) {
    const id = `local-channel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const channel = { id, name, serverId: state.serverId, type, private: isPrivate, createdBy: username };
    state.channels.push(channel);
    const server = state.servers.find((item) => item.id === state.serverId);
    if (server) server.channels = state.channels;
    state.history[id] = [];
    state.channel = id;
    if (!saveLocalState()) {
      state.channels = state.channels.filter((item) => item.id !== id);
      if (server) server.channels = state.channels;
      delete state.history[id];
      return;
    }
    closeChannelCreateDialog();
    renderChannel(); showCommunity();
    return;
  }
  if (!send({ type: "create-channel", name, channelType: type, isPrivate })) {
    error.textContent = "Aguarde a conexão com o servidor e tente novamente.";
    return;
  }
  closeChannelCreateDialog();
}

function addFriendRow(container, friend, kind) {
  const row = document.createElement("article"); row.className = "friend-row";
  const avatar = document.createElement("span"); avatar.className = `dm-avatar ${colors[friend.name.length % colors.length]}`; setAvatar(avatar, friend.avatar || profileAvatar(friend.name), friend.name.slice(0, 1).toUpperCase());
  const info = document.createElement("div"); info.className = "friend-info";
  const name = document.createElement("strong"); name.textContent = friend.name;
  const status = document.createElement("span"); status.textContent = kind === "request" ? "Solicitação recebida" : (friend.online ? "Online" : "Offline");
  info.append(name, status); row.append(avatar, info);
  const actions = document.createElement("div"); actions.className = "friend-actions";
  if (kind === "request") {
    const accept = document.createElement("button"); accept.className = "accept-request"; accept.textContent = "Aceitar"; accept.addEventListener("click", () => send({ type: "friend-accept", name: friend.name })); actions.append(accept);
  } else {
    const dm = document.createElement("button"); dm.title = "Enviar mensagem"; dm.textContent = "✉"; dm.addEventListener("click", () => openDm(friend.name)); actions.append(dm);
  }
  row.append(actions); container.append(row);
}

function renderFriends() {
  const online = state.friends.filter((friend) => friend.online);
  const all = state.friends;
  const requests = state.requests;
  const onlineBox = document.getElementById("onlineFriends");
  const allBox = document.getElementById("allFriends");
  const requestBox = document.getElementById("friendRequests");
  onlineBox.replaceChildren(); allBox.replaceChildren(); requestBox.replaceChildren();
  online.forEach((friend) => addFriendRow(onlineBox, friend, "friend"));
  all.forEach((friend) => addFriendRow(allBox, friend, "friend"));
  requests.forEach((friend) => addFriendRow(requestBox, friend, "request"));
  document.getElementById("emptyOnline").hidden = online.length > 0;
  document.getElementById("emptyAll").hidden = all.length > 0;
  document.getElementById("emptyRequests").hidden = requests.length > 0;
  filterFriends();
  renderDmList();
  renderDmShortcuts();
}

function filterFriends() {
  const query = document.getElementById("friendSearch").value.trim().toLocaleLowerCase("pt-BR");
  document.querySelectorAll(".friend-list-panel:not(.add-friend-panel)").forEach((panel) => {
    const rows = [...panel.querySelectorAll(".friend-row")];
    let visibleRows = 0;
    rows.forEach((row) => {
      const visible = row.textContent.toLocaleLowerCase("pt-BR").includes(query);
      row.hidden = !visible;
      if (visible) visibleRows++;
    });
    let empty = panel.querySelector(".friend-search-empty");
    if (query && rows.length && !visibleRows) {
      if (!empty) {
        empty = document.createElement("p");
        empty.className = "friend-search-empty";
        empty.textContent = "Nenhum amigo encontrado.";
        panel.append(empty);
      }
    } else empty?.remove();
  });
}

function renderDmList() {
  const list = document.getElementById("dmList"); list.replaceChildren();
  if (!state.friends.length) {
    const empty = document.createElement("p"); empty.className = "empty-dm"; empty.textContent = "Adicione amigos para iniciar uma conversa."; list.append(empty); return;
  }
  state.friends.forEach((friend) => {
    const button = document.createElement("button"); button.type = "button"; button.className = "discord-dm-item";
    const avatar = document.createElement("span"); avatar.className = "dm-avatar green"; setAvatar(avatar, friend.avatar || profileAvatar(friend.name), friend.name.slice(0, 1).toUpperCase());
    const name = document.createElement("span"); name.className = "dm-name"; name.textContent = friend.name;
    const status = document.createElement("span"); status.className = friend.online ? "online-indicator" : "offline-indicator";
    button.append(avatar, name, status); button.addEventListener("click", () => openDm(friend.name)); list.append(button);
  });
}

function renderDmMessages() {
  const list = document.getElementById("directMessages"); list.replaceChildren();
  state.dmMessages.forEach((message) => renderMessage(list, message, "dm", state.dmTarget));
  list.scrollTop = list.scrollHeight;
}

function persistDmRailState() {
  try {
    localStorage.setItem("hubb.dm-rail-state", JSON.stringify({ shortcuts: state.dmShortcuts, unread: state.unreadDms }));
  } catch {
    alert("Não foi possível salvar os atalhos de conversa neste dispositivo.");
  }
}
function isDmConversationVisible(name) {
  return state.dmTarget.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR")
    && !document.getElementById("directConversation").hidden
    && !document.querySelector(".app-shell").classList.contains("community-active");
}
function rememberDmShortcut(name, unread = false) {
  const label = String(name || "").trim().slice(0, 24);
  if (!label) return;
  const key = label.toLocaleLowerCase("pt-BR");
  state.dmShortcuts = [label, ...state.dmShortcuts.filter((item) => item.toLocaleLowerCase("pt-BR") !== key)];
  if (unread && !state.unreadDms.includes(key)) state.unreadDms.push(key);
  persistDmRailState();
  renderDmShortcuts();
}
function clearDmUnread(name) {
  const key = String(name || "").toLocaleLowerCase("pt-BR");
  if (!state.unreadDms.includes(key)) return;
  state.unreadDms = state.unreadDms.filter((item) => item !== key);
  persistDmRailState();
  renderDmShortcuts();
}
function renderDmShortcuts() {
  document.querySelectorAll(".dm-shortcuts").forEach((container) => {
    container.replaceChildren();
    state.dmShortcuts.forEach((name) => {
      const key = name.toLocaleLowerCase("pt-BR");
      const unread = state.unreadDms.includes(key);
      const active = isDmConversationVisible(name);
      const button = document.createElement("button");
      button.type = "button";
      button.className = `${container.id === "dmShortcutsFriends" ? "discord-server" : "server-icon"} dm-shortcut${active ? " active" : ""}`;
      button.title = unread ? `Mensagem não lida de ${name}` : `Conversa com ${name}`;
      button.setAttribute("aria-label", button.title);
      const avatar = document.createElement("span");
      avatar.className = "dm-shortcut-avatar";
      setAvatar(avatar, profileAvatar(name), name.slice(0, 1).toUpperCase());
      button.append(avatar);
      if (unread) {
        const indicator = document.createElement("span");
        indicator.className = "dm-shortcut-unread";
        indicator.setAttribute("aria-hidden", "true");
        button.append(indicator);
      }
      button.addEventListener("click", () => openDm(name));
      container.append(button);
    });
  });
}

function send(data) {
  if (socketState.socket?.readyState !== WebSocket.OPEN) return false;
  socketState.socket.send(JSON.stringify(data));
  return true;
}

function readAttachment(file) {
  return new Promise((resolve, reject) => {
    if (file.size > 4 * 1024 * 1024) { reject(new Error("O arquivo precisa ter até 4 MB.")); return; }
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, type: file.type, data: reader.result });
    reader.onerror = () => reject(new Error("Não foi possível ler esse arquivo."));
    reader.readAsDataURL(file);
  });
}

async function submitChannelMessage(file = null) {
  const text = channelInput.value.trim();
  if (!state.channel || (!text && !file)) return;
  if (localMode && file && file.size > 350 * 1024) { alert("No modo local, anexos podem ter até 350 KB."); return; }
  let attachment = null;
  if (file) { try { attachment = await readAttachment(file); } catch (error) { alert(error.message); return; } }
  if (localMode) {
    const list = state.history[state.channel] ||= [];
    list.push({ id: `local-message-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, username, text, attachment, timestamp: new Date().toISOString(), color: 0, reactions: {} });
    if (list.length > 100) list.splice(0, list.length - 100);
    if (saveLocalState()) { channelInput.value = ""; renderChannel(); }
    else list.pop();
    return;
  }
  if (send({ type: "message", channel: state.channel, text, attachment })) channelInput.value = "";
  else alert("O servidor está desconectado. Tente novamente em alguns segundos.");
}

async function submitDmMessage(file = null) {
  const input = document.getElementById("directInput"); const text = input.value.trim();
  if (!state.dmTarget || (!text && !file)) return;
  let attachment = null;
  if (file) { try { attachment = await readAttachment(file); } catch (error) { alert(error.message); return; } }
  if (send({ type: "dm-message", target: state.dmTarget, text, attachment })) input.value = "";
  else alert("O servidor está desconectado. Tente novamente em alguns segundos.");
}

const composerEmojis = ["😀", "😂", "🥰", "😍", "😊", "😉", "😭", "😎", "🤔", "😴", "😡", "👍", "👎", "👏", "🙏", "❤️", "🔥", "🎉", "✨", "💯"];
function setComposerEmojiPickerOpen(open) {
  const picker = document.getElementById("composerEmojiPicker");
  const button = document.getElementById("emojiButton");
  if (open && !picker.childElementCount) {
    composerEmojis.forEach((emoji) => {
      const option = document.createElement("button");
      option.type = "button";
      option.textContent = emoji;
      option.title = emoji;
      option.setAttribute("aria-label", emoji);
      option.addEventListener("click", () => {
        const start = channelInput.selectionStart;
        const end = channelInput.selectionEnd;
        channelInput.setRangeText(emoji, start, end, "end");
        channelInput.focus();
        setComposerEmojiPickerOpen(false);
      });
      picker.append(option);
    });
  }
  picker.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
}

function setMembersPanelOpen(open) {
  const shell = document.querySelector(".app-shell");
  const button = document.getElementById("showMembersButton");
  shell.classList.toggle("members-hidden", !open);
  shell.classList.toggle("members-open", open);
  button.setAttribute("aria-pressed", String(open));
  button.setAttribute("aria-label", open ? "Ocultar participantes" : "Mostrar participantes");
  button.title = open ? "Ocultar participantes" : "Mostrar participantes";
}

let authMode = "login";
function setAuthModalOpen(open) {
  const modal = document.getElementById("authModal");
  modal.classList.toggle("open", open);
  modal.setAttribute("aria-hidden", String(!open));
  if (open) document.getElementById("authUsername").focus();
}
function setAuthMode(mode) {
  authMode = mode;
  const registering = mode === "register";
  document.getElementById("authTitle").textContent = registering ? "Crie sua conta" : "Entre na sua conta";
  document.getElementById("authDescription").textContent = registering
    ? "Crie uma conta para conversar com outras pessoas no Hubb."
    : "Use sua conta para acessar suas conversas e comunidades.";
  document.getElementById("authPassword").autocomplete = registering ? "new-password" : "current-password";
  document.getElementById("authPassword").minLength = registering ? 12 : 0;
  document.getElementById("authSubmit").textContent = registering ? "Criar conta" : "Entrar";
  document.getElementById("authModeToggle").textContent = registering ? "Já tenho uma conta" : "Criar uma conta";
  document.getElementById("authPasswordNote").hidden = !registering;
  document.getElementById("authFeedback").textContent = "";
}
document.getElementById("authModeToggle").addEventListener("click", () => setAuthMode(authMode === "login" ? "register" : "login"));
document.getElementById("authForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const feedback = document.getElementById("authFeedback");
  const password = document.getElementById("authPassword").value;
  if (authMode === "register" && password.length < 12) {
    feedback.textContent = "A senha deve ter pelo menos 12 caracteres.";
    return;
  }
  const message = {
    type: authMode,
    username: document.getElementById("authUsername").value.trim(),
    password
  };
  if (!send(message)) feedback.textContent = "Conectando ao servidor. Tente novamente em alguns segundos.";
  else document.getElementById("authSubmit").disabled = true;
});
document.getElementById("logoutButton").addEventListener("click", () => {
  if (localMode) return;
  if (!confirm("Deseja sair desta conta neste dispositivo?")) return;
  socketState.loggingOut = true;
  send({ type: "logout" });
  localStorage.removeItem("hubb.authToken");
  socketState.socket?.close();
  setTimeout(() => location.reload(), 150);
});
document.getElementById("logoutButton").hidden = localMode;

function connect() {
  if (localMode) { initLocalMode(); return; }
  if (!location.host || !["http:", "https:"].includes(location.protocol)) return;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${protocol}//${location.host}/ws`); socketState.socket = socket;
  socket.addEventListener("open", () => {
    setConnectionStatus("Online", "Online");
    const token = localStorage.getItem("hubb.authToken");
    if (token) send({ type: "session-resume", token });
    else setAuthModalOpen(true);
  });
  socket.addEventListener("message", (event) => {
    let data; try { data = JSON.parse(event.data); } catch { return; }
    if (data.type === "profile") {
      if (typeof data.token === "string") localStorage.setItem("hubb.authToken", data.token);
      updateProfile(data.username);
      if (data.avatar) localStorage.setItem("hubb.avatar", data.avatar);
      else localStorage.removeItem("hubb.avatar");
      applyAvatar(data.avatar || "");
      setAuthModalOpen(false);
      document.getElementById("authSubmit").disabled = false;
      if (serverInviteCode) send({ type: "server-join", inviteCode: serverInviteCode });
      else send({ type: "servers", serverId: localStorage.getItem("hubb.serverId") || "" });
      send({ type: "friend-list" });
    }
    else if (data.type === "auth-error") {
      document.getElementById("authSubmit").disabled = false;
      document.getElementById("authFeedback").textContent = data.message || "Não foi possível autenticar.";
      if (data.clearToken) localStorage.removeItem("hubb.authToken");
      setAuthModalOpen(true);
    }
    else if (data.type === "servers") {
      state.servers = data.servers || [];
      state.serverId = data.selected || "";
      state.channels = data.channels || [];
      state.roles = data.roles || [];
      state.members = data.members || [];
      state.owner = data.owner || "";
      state.permissions = data.permissions || {};
      state.permissionDefinitions = data.permissionDefinitions || fallbackRolePermissions;
      if (voice.active && (!state.channels.some((channel) => channel.id === state.channel) || !hasClientPermission("connectVoice", state.channel))) leaveVoiceCall();
      if (voice.active && voice.screenTrack && !hasClientPermission("shareScreen", state.channel)) void stopScreenShare();
      state.voiceStates = Object.fromEntries((data.voiceStates || []).map((room) => [room.channel, room.members || []]));
      state.voiceRoomStartedAt = Object.fromEntries((data.voiceStates || []).filter((room) => Number.isFinite(room.startedAt) && room.startedAt > 0).map((room) => [room.channel, room.startedAt]));
      if (state.serverId) localStorage.setItem("hubb.serverId", state.serverId);
      else localStorage.removeItem("hubb.serverId");
      updateCommunityTitle();
      if ((serverInviteCode || pendingServerJoin) && state.serverId) showCommunity();
      pendingServerJoin = false;
      const invitedChannel = pendingVoiceInvite?.serverId === state.serverId
        ? state.channels.find((item) => item.id === pendingVoiceInvite.channel)
        : null;
      if (pendingVoiceInvite?.serverId === state.serverId && !invitedChannel) {
        pendingVoiceInvite = null;
        alert("Essa sala não está disponível para sua conta.");
      }
      if (invitedChannel) state.channel = invitedChannel.id;
      else if (data.selectedChannel) state.channel = data.selectedChannel;
      else if (!state.channels.some((item) => item.id === state.channel)) state.channel = "";
      updateRoleControls();
      if (!document.getElementById("roleManagerModal").hidden && document.getElementById("roleManagerModal").classList.contains("open")) renderRoleManager();
      renderServers(); renderChannel(); renderMembers(); if (state.channel) send({ type: "join", channel: state.channel });
      if (invitedChannel) { pendingVoiceInvite = null; joinVoiceCall(true); }
    } else if (data.type === "history") { state.history[data.channel] = data.messages; if (data.channel === state.channel) renderChannel(); }
    else if (data.type === "server-deleted") {
      state.servers = state.servers.filter((server) => server.id !== data.serverId);
      if (state.serverId === data.serverId) {
        if (voice.active) leaveVoiceCall();
        state.channels.forEach((channel) => { delete state.history[channel.id]; });
        state.serverId = ""; state.channel = ""; state.channels = [];
        state.voiceStates = {}; state.voiceRoomStartedAt = {};
        syncLocalServerRoles(null);
        localStorage.removeItem("hubb.serverId");
        updateCommunityTitle(); renderChannel(); renderMembers(); showFriends();
        document.getElementById("friendFeedback").textContent = `O servidor "${data.name || "Servidor"}" foi excluído pelo dono.`;
      } else renderServers();
    }
    else if (data.type === "message") { state.history[data.channel] ||= []; state.history[data.channel].push(data.message); if (data.channel === state.channel) renderChannel(); }
    else if (data.type === "message-update") { const list = state.history[data.channel] || []; const index = list.findIndex((item) => item.id === data.message.id); if (index >= 0) list[index] = data.message; if (data.channel === state.channel) renderChannel(); }
    else if (data.type === "presence") {
      state.online = data.users;
      state.avatars = Object.fromEntries((data.profiles || []).map((profile) => [profile.name.toLocaleLowerCase("pt-BR"), profile.avatar]));
      const onlineOnServer = data.serverUsers || data.users;
      state.members = state.members.map((member) => ({
        ...member,
        online: onlineOnServer.some((name) => name.toLocaleLowerCase("pt-BR") === member.name.toLocaleLowerCase("pt-BR"))
      }));
      renderMembers(); renderFriends(); renderChannel();
      if (state.dmTarget) setAvatar(document.getElementById("directAvatar"), profileAvatar(state.dmTarget), state.dmTarget.slice(0, 1).toUpperCase());
    }
    else if (data.type === "voice-states") {
      if (data.serverId !== state.serverId) return;
      state.voiceStates = Object.fromEntries((data.rooms || []).map((room) => [room.channel, room.members || []]));
      state.voiceRoomStartedAt = Object.fromEntries((data.rooms || []).filter((room) => Number.isFinite(room.startedAt) && room.startedAt > 0).map((room) => [room.channel, room.startedAt]));
      renderVoiceRoom();
    }
    else if (data.type === "friend-list") { state.friends = data.friends; state.requests = data.requests; renderFriends(); }
    else if (data.type === "dm-history") { state.dmTarget = data.target; state.dmMessages = data.messages; renderDmMessages(); }
    else if (data.type === "dm-message") {
      const isVisible = isDmConversationVisible(data.target);
      rememberDmShortcut(data.target, data.incoming === true && !isVisible);
      if (data.incoming === true && isVisible) clearDmUnread(data.target);
      if (state.dmTarget === data.target) { state.dmMessages.push(data.message); renderDmMessages(); }
    }
    else if (data.type === "dm-update") { if (state.dmTarget === data.target) { const index = state.dmMessages.findIndex((item) => item.id === data.message.id); if (index >= 0) state.dmMessages[index] = data.message; renderDmMessages(); } }
    else if (data.type === "call-peers") data.peers.forEach((peer) => createPeer(peer, true));
    else if (data.type === "call-peer-joined") createPeer(data.peer, false);
    else if (data.type === "call-invite") handleVoiceInvite(data);
    else if (data.type === "rtc-signal") handleSignal(data);
    else if (data.type === "call-peer-left") removePeer(data.id);
    else if (data.type === "notice") { document.getElementById("friendFeedback").textContent = data.message; }
    else if (data.type === "role-created") { selectedRoleId = data.roleId; roleManagerFeedback("Cargo criado."); }
    else if (data.type === "call-permission-revoked") { if (voice.active) leaveVoiceCall(); alert(data.message); }
    else if (data.type === "error") {
      pendingServerJoin = false;
      if (voice.active && /cargo|permissão/i.test(data.message || "")) leaveVoiceCall();
      alert(data.message);
    }
  });
  socket.addEventListener("close", () => {
    if (socketState.loggingOut) return;
    setConnectionStatus("Reconectando…", "Reconectando…", false);
    clearTimeout(socketState.retryTimer); socketState.retryTimer = setTimeout(connect, 1800);
  });
}

const inputAudioProfiles = {
  isolation: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  studio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  personalized: { echoCancellation: true, noiseSuppression: true, autoGainControl: false }
};
function inputAudioConstraints() {
  const profile = inputAudioProfiles[localStorage.getItem("hubb.inputProfile")] || inputAudioProfiles.personalized;
  const audio = {};
  for (const setting of Object.keys(profile)) {
    const saved = localStorage.getItem(`hubb.${setting}`);
    audio[setting] = saved === null ? profile[setting] : saved === "true";
  }
  const deviceId = localStorage.getItem("hubb.audioInput");
  if (deviceId) audio.deviceId = { exact: deviceId };
  return audio;
}
function microphoneCaptureMessage(error) {
  const name = error instanceof Error ? error.name : "";
  const messages = {
    NotAllowedError: "O acesso ao microfone foi bloqueado. Permita o microfone nas configurações do navegador.",
    SecurityError: "O navegador bloqueou o acesso ao microfone neste endereço.",
    NotFoundError: "Nenhum microfone foi encontrado. Conecte ou selecione um dispositivo de entrada.",
    NotReadableError: "O microfone não pôde ser aberto. Feche outros aplicativos que possam estar usando-o e tente novamente.",
    OverconstrainedError: "O microfone selecionado não está disponível. Escolha outro dispositivo de entrada.",
    AbortError: "A captura do microfone foi interrompida. Tente novamente."
  };
  const message = messages[name] || "Não foi possível iniciar a captura do microfone.";
  const detail = error instanceof Error && error.message ? `\nDetalhe: ${error.message}` : "";
  return `${message}${detail}`;
}
function inputGainValue() {
  const saved = localStorage.getItem("hubb.inputVolume");
  const value = saved === null ? 100 : Number(saved);
  return Math.max(0, Math.min(2, (Number.isFinite(value) ? value : 100) / 100));
}
async function configureVoiceStream(rawStream) {
  voice.rawStream = rawStream;
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) {
    voice.stream = rawStream; voice.audioContext = null; voice.gainNode = null; voice.analyser = null;
  } else {
    const context = new AudioContextConstructor();
    const source = context.createMediaStreamSource(rawStream);
    const analyser = context.createAnalyser(); analyser.fftSize = 256;
    const noiseGate = context.createGain(); noiseGate.gain.value = 1;
    const gain = context.createGain(); gain.gain.value = inputGainValue();
    const destination = context.createMediaStreamDestination();
    source.connect(analyser); analyser.connect(noiseGate); noiseGate.connect(gain); gain.connect(destination);
    voice.audioContext = context; voice.gainNode = gain; voice.analyser = analyser; voice.noiseGateNode = noiseGate; voice.stream = destination.stream;
    voice.noiseGateOpen = true;
    try { await context.resume(); } catch {}
    if (context.state !== "running") {
      context.close().catch(() => {});
      voice.audioContext = null; voice.gainNode = null; voice.analyser = null; voice.noiseGateNode = null; voice.stream = rawStream;
    }
  }
  rawStream.getAudioTracks().forEach((track) => { track.enabled = !voice.muted; });
  voice.stream.getAudioTracks().forEach((track) => { track.enabled = !voice.muted; });
}
async function replaceVoiceInput() {
  const nextRaw = await navigator.mediaDevices.getUserMedia({ audio: inputAudioConstraints(), video: false });
  const previousRaw = voice.rawStream; const previousStream = voice.stream; const previousContext = voice.audioContext;
  await configureVoiceStream(nextRaw);
  const newTrack = voice.stream.getAudioTracks()[0];
  await Promise.all([...voice.peers.values()].map(({ pc }) => {
    const sender = pc.getSenders().find((item) => item.track?.kind === "audio");
    return sender ? sender.replaceTrack(newTrack) : Promise.resolve();
  }));
  previousRaw?.getTracks().forEach((track) => track.stop());
  if (previousStream !== previousRaw) previousStream?.getTracks().forEach((track) => track.stop());
  previousContext?.close().catch(() => {});
}
async function startInputPreview() {
  if (voice.active || voice.previewStream) return;
  let stream = null;
  let context = null;
  try {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) { document.getElementById("deviceMenuHint").textContent = "O medidor de entrada não é compatível com este navegador."; return; }
    context = new AudioContextConstructor();
    const resumePromise = context.resume().then(() => null, (error) => error);
    stream = await navigator.mediaDevices.getUserMedia({ audio: inputAudioConstraints(), video: false });
    if (voice.active || document.getElementById("deviceMenu").hidden) {
      stream.getTracks().forEach((track) => track.stop());
      context.close().catch(() => {});
      return;
    }
    const track = stream.getAudioTracks().find((item) => item.readyState === "live");
    if (!track) throw new Error("O navegador não forneceu uma faixa de áudio ativa.");
    stream.getAudioTracks().forEach((item) => { item.enabled = true; });
    const resumeError = await resumePromise;
    if (resumeError) throw new Error(`O medidor de entrada não iniciou: ${resumeError.message || resumeError.name}.`);
    if (context.state !== "running") throw new Error("O navegador manteve o medidor de entrada suspenso.");
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser(); analyser.fftSize = 256;
    const silentGain = context.createGain(); silentGain.gain.value = 0;
    source.connect(analyser); analyser.connect(silentGain); silentGain.connect(context.destination);
    voice.previewStream = stream;
    voice.previewContext = context; voice.previewAnalyser = analyser;
    document.getElementById("deviceMenuHint").textContent = `${track.label || "Microfone"} ativo. Fale para testar o nível.`;
    startInputMeter();
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    if (voice.previewStream === stream) voice.previewStream = null;
    if (voice.previewContext === context) { voice.previewContext = null; voice.previewAnalyser = null; }
    context?.close().catch(() => {});
    document.getElementById("deviceMenuHint").textContent = microphoneCaptureMessage(error);
  }
}
function stopInputPreview() {
  stopInputMeter();
  voice.previewStream?.getTracks().forEach((track) => track.stop());
  voice.previewContext?.close().catch(() => {});
  voice.previewStream = null; voice.previewContext = null; voice.previewAnalyser = null;
}
function startInputMeter() {
  cancelAnimationFrame(voice.meterFrame);
  const bars = [...document.querySelectorAll("#inputLevelBars i")];
  const draw = () => {
    const analyser = voice.active ? voice.analyser : voice.previewAnalyser;
    if (!analyser || document.getElementById("voiceInputSettings").hidden || document.getElementById("deviceMenu").hidden) return;
    const level = measureInputLevel(analyser);
    const lit = Math.round(level * bars.length);
    bars.forEach((bar, index) => bar.classList.toggle("active", index < lit));
    voice.meterFrame = requestAnimationFrame(draw);
  };
  draw();
}
function measureInputLevel(analyser) {
  const values = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(values);
  const square = values.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / values.length;
  return Math.min(1, Math.sqrt(square) * 4.5);
}
function startSpeakingDetection() {
  stopSpeakingDetection();
  voice.speakingUntil = 0;
  voice.noiseGateAttack = 0;
  voice.noiseGateLastSignalAt = Date.now() - 300;
  voice.speakingTimer = window.setInterval(() => {
    if (!voice.active || voice.muted || !voice.analyser) {
      voice.speakingUntil = 0;
      voice.noiseGateAttack = 0;
      voice.noiseGateLastSignalAt = 0;
      setNoiseGateOpen(false);
      setLocalSpeaking(false);
      return;
    }
    const level = measureInputLevel(voice.analyser);
    const now = Date.now();
    if (level >= 0.12) voice.speakingUntil = now + 260;
    if (level >= 0.16) {
      voice.noiseGateAttack += 1;
      if (voice.noiseGateAttack >= 2) voice.noiseGateLastSignalAt = now;
    } else voice.noiseGateAttack = 0;
    setNoiseGateOpen(!noiseGateEnabled() || now - voice.noiseGateLastSignalAt < 240);
    setLocalSpeaking(now < voice.speakingUntil);
  }, 30);
}
function noiseGateEnabled() {
  return localStorage.getItem("hubb.noiseGate") !== "false";
}
function setNoiseGateOpen(open) {
  if (!voice.audioContext || !voice.noiseGateNode || voice.noiseGateOpen === open) return;
  voice.noiseGateOpen = open;
  voice.noiseGateNode.gain.setTargetAtTime(open ? 1 : 0, voice.audioContext.currentTime, open ? 0.008 : 0.025);
}
function stopSpeakingDetection() {
  clearInterval(voice.speakingTimer);
  voice.speakingTimer = 0;
  voice.speakingUntil = 0;
  setLocalSpeaking(false, false);
}
function stopInputMeter() {
  cancelAnimationFrame(voice.meterFrame); voice.meterFrame = 0;
  document.querySelectorAll("#inputLevelBars i").forEach((bar) => bar.classList.remove("active"));
}
function renderInputSettings() {
  const constraints = inputAudioConstraints();
  document.querySelectorAll("[data-input-profile]").forEach((button) => {
    const preset = inputAudioProfiles[button.dataset.inputProfile];
    button.classList.toggle("selected", Object.keys(preset).every((setting) => constraints[setting] === preset[setting]));
  });
  document.getElementById("echoCancellation").checked = constraints.echoCancellation;
  document.getElementById("noiseSuppression").checked = constraints.noiseSuppression;
  document.getElementById("autoGainControl").checked = constraints.autoGainControl;
  document.getElementById("noiseGate").checked = noiseGateEnabled();
  const savedVolume = localStorage.getItem("hubb.inputVolume");
  const volume = savedVolume === null ? 100 : Math.max(0, Math.min(200, Number(savedVolume) || 0));
  const slider = document.getElementById("inputVolume"); slider.value = String(volume);
  document.getElementById("inputVolumeValue").value = `${volume}%`;
}
async function setInputProfile(profile) {
  if (!inputAudioProfiles[profile]) return;
  storeAudioPreference("hubb.inputProfile", profile);
  for (const setting of Object.keys(inputAudioProfiles[profile])) storeAudioPreference(`hubb.${setting}`, "");
  if (profile === "isolation") storeAudioPreference("hubb.noiseGate", "true");
  if (profile === "studio") storeAudioPreference("hubb.noiseGate", "false");
  renderInputSettings();
  await refreshInputCapture();
}
async function setInputSetting(setting, enabled) {
  if (setting === "noiseGate") {
    storeAudioPreference("hubb.noiseGate", String(enabled));
    renderInputSettings();
    voice.noiseGateAttack = 0;
    voice.noiseGateLastSignalAt = enabled ? Date.now() - 300 : Date.now();
    setNoiseGateOpen(!enabled);
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(inputAudioProfiles.personalized, setting)) return;
  storeAudioPreference(`hubb.${setting}`, String(enabled));
  renderInputSettings();
  await refreshInputCapture();
}
async function refreshInputCapture() {
  if (voice.active) {
    try { await replaceVoiceInput(); } catch (error) { alert(microphoneCaptureMessage(error)); }
  } else if (voice.previewStream) {
    stopInputPreview(); await startInputPreview();
  }
}

async function joinVoiceCall(accept = false) {
  if (!state.channel) { alert("Selecione um canal antes de iniciar uma chamada."); return; }
  if (voice.active) return;
  if (localMode) {
    alert("A prévia local não conecta chamadas de voz. Inicie o servidor Hubb com npm run web e abra http://localhost:3000.");
    return;
  }
  if (!hasClientPermission("connectVoice")) { alert("Seu cargo não pode se conectar à voz neste canal."); return; }
  if (socketState.socket?.readyState !== WebSocket.OPEN) {
    alert("A conexão com o servidor Hubb não está pronta. Aguarde o status Online e tente novamente.");
    return;
  }
  let rawStream = null;
  try {
    stopInputPreview();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Este navegador não oferece captura de microfone.");
    rawStream = await navigator.mediaDevices.getUserMedia({ audio: inputAudioConstraints(), video: false });
    if (!rawStream.getAudioTracks().some((track) => track.readyState === "live")) {
      throw new Error("O navegador não forneceu uma faixa de áudio ativa.");
    }
    await configureVoiceStream(rawStream);
    const channel = state.channels.find((item) => item.id === state.channel);
    voice.active = true;
    startVoiceDuration();
    if (channel?.type === "voice") startVoiceInviteCountdown();
    document.getElementById("callRoom").textContent = channel ? `Voz · ${channel.name}` : "Chamada de voz";
    const callModal = document.getElementById("callModal");
    if (channel?.type === "voice") {
      callModal.classList.remove("open"); callModal.setAttribute("aria-hidden", "true");
      renderVoiceRoom();
    } else {
      callModal.classList.add("open"); callModal.setAttribute("aria-hidden", "false");
    }
    if (!send({ type: accept ? "call-accept" : "call-join", muted: voice.muted, deafened: voice.deafened })) {
      leaveVoiceCall();
      alert("A conexão com o servidor foi perdida antes de entrar na sala. Tente novamente.");
      return;
    }
    startSpeakingDetection();
    renderAudioControls();
  } catch (error) {
    if (voice.active) leaveVoiceCall();
    else {
      rawStream?.getTracks().forEach((track) => track.stop());
      if (voice.stream && voice.stream !== rawStream) voice.stream.getTracks().forEach((track) => track.stop());
      voice.audioContext?.close().catch(() => {});
      voice.rawStream = null; voice.stream = null; voice.audioContext = null; voice.gainNode = null; voice.analyser = null; voice.noiseGateNode = null;
    }
    alert(microphoneCaptureMessage(error));
  }
}

async function createPeer(peer, makeOffer) {
  if (!voice.active) return null;
  if (voice.peers.has(peer.id)) return voice.peers.get(peer.id);
  const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  const record = { id: peer.id, pc, name: peer.username, videoTracks: [], videoStreamIds: new Map(), screenShareStreamIds: new Set(), endedScreenStreamIds: new Set(), audioElements: new Map() };
  voice.peers.set(peer.id, record);
  voice.stream?.getTracks().forEach((track) => pc.addTrack(track, voice.stream));
  if (voice.videoTrack) pc.addTrack(voice.videoTrack, new MediaStream([voice.videoTrack]));
  if (voice.screenTrack) {
    const stream = voice.screenStream || new MediaStream([voice.screenTrack]);
    voice.screenSenders.set(peer.id, pc.addTrack(voice.screenTrack, stream));
    voice.screenStreamIds.set(peer.id, stream.id);
    const audioTrack = stream.getAudioTracks().find((track) => track.readyState === "live");
    if (audioTrack) voice.screenAudioSenders.set(peer.id, pc.addTrack(audioTrack, stream));
    sendScreenShareState(peer.id, stream.id, true);
  }
  pc.onicecandidate = (event) => { if (event.candidate) send({ type: "rtc-signal", target: peer.id, signal: { candidate: event.candidate } }); };
  pc.ontrack = (event) => {
    const media = document.getElementById("remoteMedia");
    if (event.track.kind === "video") {
      const remoteStream = event.streams[0] || new MediaStream([event.track]);
      if (!remoteStream.getTracks().includes(event.track)) remoteStream.addTrack(event.track);
      record.videoTracks.unshift(event.track);
      record.videoStreamIds.set(event.track.id, remoteStream.id);
      for (const audio of record.audioElements.values()) {
        if (audio.dataset.streamId === remoteStream.id) {
          audio.dataset.audioSource = "screen";
          applyPeerAudioPreferences(record.name);
        }
      }
      event.track.addEventListener("ended", () => {
        record.videoTracks = record.videoTracks.filter((track) => track !== event.track);
        record.videoStreamIds.delete(event.track.id);
        media.querySelectorAll(`[data-peer="${peer.id}"][data-kind="video"]`).forEach((video) => {
          if (video.dataset.streamId === remoteStream.id) video.remove();
        });
        renderVoiceRoom();
      }, { once: true });
      event.track.addEventListener("mute", renderVoiceRoom);
      event.track.addEventListener("unmute", renderVoiceRoom);
      if (!record.endedScreenStreamIds.has(remoteStream.id)) {
        const peerVideos = media.querySelectorAll(`[data-peer="${peer.id}"][data-kind="video"]`);
        let element = [...peerVideos].find((item) => item.dataset.streamId === remoteStream.id);
        if (!element) {
          element = document.createElement("video");
          element.autoplay = true; element.playsInline = true; element.dataset.peer = peer.id; element.dataset.kind = "video";
          element.dataset.streamId = remoteStream.id;
          element.srcObject = remoteStream;
          media.append(element);
        }
      }
    } else {
      let element = record.audioElements.get(event.track.id);
      if (!element) {
        const stream = event.streams.find((item) => item.getAudioTracks().some((track) => track.id === event.track.id)) || event.streams[0];
        const audioSource = stream && (stream.getVideoTracks().length || record.screenShareStreamIds.has(stream.id)) ? "screen" : "voice";
        element = document.createElement("audio");
        element.autoplay = true; element.playsInline = true; element.dataset.peer = peer.id; element.dataset.kind = "audio"; element.dataset.audioSource = audioSource; element.dataset.streamId = stream?.id || "";
        element.hidden = true;
        element.srcObject = new MediaStream([event.track]);
        record.audioElements.set(event.track.id, element);
        media.append(element);
        applyPeerAudioPreferences(record.name);
        applyOutputDevice(element);
      }
      event.track.addEventListener("ended", () => {
        record.audioElements.delete(event.track.id);
        element.remove();
        renderVoiceRoom();
      }, { once: true });
      event.track.addEventListener("mute", renderVoiceRoom);
      event.track.addEventListener("unmute", renderVoiceRoom);
      element.play().catch((error) => console.warn("O navegador bloqueou a reprodução do áudio recebido.", error));
    }
    renderVoiceRoom();
  };
  pc.onconnectionstatechange = renderCallParticipants;
  renderCallParticipants();
  if (makeOffer) {
    const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
    send({ type: "rtc-signal", target: peer.id, signal: { description: pc.localDescription } });
  }
  return record;
}

async function handleSignal(data) {
  if (!voice.active) return;
  const record = await createPeer({ id: data.from, username: data.username }, false);
  if (!record) return;
  const signal = data.signal;
  try {
    if (signal.screenShareState) {
      const { streamId, active } = signal.screenShareState;
      if (typeof streamId === "string" && streamId) {
        if (active) {
          resumeRemoteScreenShare(record, streamId);
        }
        else endRemoteScreenShare(record, streamId);
      }
      return;
    }
    if (signal.description) {
      await record.pc.setRemoteDescription(signal.description);
      for (const candidate of voice.candidates.get(data.from) || []) await record.pc.addIceCandidate(candidate);
      voice.candidates.delete(data.from);
      if (signal.description.type === "offer") {
        const answer = await record.pc.createAnswer(); await record.pc.setLocalDescription(answer);
        send({ type: "rtc-signal", target: data.from, signal: { description: record.pc.localDescription } });
      }
    } else if (signal.candidate) {
      if (record.pc.remoteDescription) await record.pc.addIceCandidate(signal.candidate);
      else voice.candidates.set(data.from, [...(voice.candidates.get(data.from) || []), signal.candidate]);
    }
  } catch (error) { console.error("Falha ao conectar áudio", error); }
}

function sendScreenShareState(peerId, streamId, active) {
  send({ type: "rtc-signal", target: peerId, signal: { screenShareState: { streamId, active } } });
}

function resumeRemoteScreenShare(record, streamId) {
  record.endedScreenStreamIds.delete(streamId);
  record.screenShareStreamIds.add(streamId);
  const track = record.videoTracks.find((videoTrack) => record.videoStreamIds.get(videoTrack.id) === streamId && videoTrack.readyState === "live");
  if (track) {
    const media = document.getElementById("remoteMedia");
    const videos = media.querySelectorAll(`[data-peer="${record.id}"][data-kind="video"]`);
    if (![...videos].some((video) => video.dataset.streamId === streamId)) {
      const video = document.createElement("video");
      video.autoplay = true; video.playsInline = true; video.dataset.peer = record.id; video.dataset.kind = "video";
      video.dataset.streamId = streamId;
      video.srcObject = new MediaStream([track]);
      media.append(video);
    }
  }
  applyPeerAudioPreferences(record.name);
  renderVoiceRoom();
}

function endRemoteScreenShare(record, streamId) {
  record.endedScreenStreamIds.add(streamId);
  record.screenShareStreamIds.delete(streamId);
  for (const audio of record.audioElements.values()) {
    if (audio.dataset.streamId !== streamId) continue;
    audio.muted = true;
  }
  document.querySelectorAll(`#remoteMedia [data-peer="${record.id}"][data-kind="video"]`).forEach((video) => {
    if (video.dataset.streamId === streamId) video.remove();
  });
  renderVoiceRoom();
}

function renderCallParticipants() {
  const container = document.getElementById("callParticipants"); container.replaceChildren();
  voice.peers.forEach((peer) => {
    const badge = document.createElement("span"); badge.className = "call-person";
    badge.textContent = `${peer.name} · ${peer.pc.connectionState === "connected" ? "conectado" : "conectando"}`;
    container.append(badge);
  });
  renderVoiceRoom();
}

function removePeer(id) {
  const peer = voice.peers.get(id); if (peer) peer.pc.close();
  voice.peers.delete(id); voice.candidates.delete(id); voice.screenSenders.delete(id); voice.screenAudioSenders.delete(id); voice.screenStreamIds.delete(id);
  document.querySelectorAll(`#remoteMedia [data-peer="${id}"]`).forEach((element) => element.remove());
  renderCallParticipants();
}

async function toggleCamera() {
  if (!voice.active) { alert("Entre em uma chamada antes de ligar a câmera."); return; }
  if (voice.videoTrack) {
    const oldTrack = voice.videoTrack; voice.videoTrack = null;
    for (const { pc } of voice.peers.values()) {
      const sender = pc.getSenders().find((item) => item.track?.id === oldTrack.id);
      if (sender) await sender.replaceTrack(null);
    }
    oldTrack.stop(); renderLocalVideoPreview();
    document.getElementById("cameraBtn").classList.remove("active"); renderVoiceRoom(); return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    voice.videoTrack = stream.getVideoTracks()[0];
    renderLocalVideoPreview();
    document.getElementById("cameraBtn").classList.add("active");
    for (const [id, { pc }] of voice.peers) {
      pc.addTrack(voice.videoTrack, stream);
      const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
      send({ type: "rtc-signal", target: id, signal: { description: pc.localDescription } });
    }
    renderVoiceRoom();
  } catch { alert("Não foi possível acessar a câmera. Verifique as permissões do dispositivo."); }
}

function peerAudioPreferenceKey(name, setting) {
  const keyName = name.trim().toLocaleLowerCase("pt-BR");
  return `hubb.peerAudio.${encodeURIComponent(keyName)}.${setting}`;
}
function getPeerAudioPreferences(name) {
  const volume = (setting) => {
    const saved = localStorage.getItem(peerAudioPreferenceKey(name, setting));
    const value = saved === null ? 100 : Number(saved);
    return Math.max(0, Math.min(100, Number.isFinite(value) ? value : 100));
  };
  return {
    muted: localStorage.getItem(peerAudioPreferenceKey(name, "muted")) === "true",
    volume: volume("volume"),
    screenVolume: volume("screenVolume")
  };
}
function applyPeerAudioPreferences(name) {
  const preferences = getPeerAudioPreferences(name);
  for (const peer of voice.peers.values()) {
    if (peer.name !== name) continue;
    for (const audio of peer.audioElements.values()) {
      audio.muted = voice.deafened || preferences.muted || peer.endedScreenStreamIds.has(audio.dataset.streamId);
      audio.volume = (audio.dataset.audioSource === "screen" ? preferences.screenVolume : preferences.volume) / 100;
    }
  }
}
function setPeerAudioPreference(name, setting, value) {
  storeAudioPreference(peerAudioPreferenceKey(name, setting), String(value));
  applyPeerAudioPreferences(name);
}
function createPeerAudioMenu(name) {
  const preferences = getPeerAudioPreferences(name);
  const menu = document.createElement("div"); menu.className = "voice-presence-audio-menu";
  const muteLabel = document.createElement("label");
  const mute = document.createElement("input"); mute.type = "checkbox"; mute.checked = preferences.muted;
  mute.addEventListener("change", () => setPeerAudioPreference(name, "muted", mute.checked));
  const muteText = document.createElement("span"); muteText.textContent = "Silenciar usuário";
  muteLabel.append(mute, muteText);
  const volumeLabel = document.createElement("label");
  volumeLabel.className = "voice-peer-volume";
  const volumeText = document.createElement("span"); volumeText.textContent = "Volume da voz";
  const volumeValue = document.createElement("output"); volumeValue.value = `${preferences.volume}%`;
  volumeText.append(volumeValue);
  const volume = document.createElement("input"); volume.type = "range"; volume.min = "0"; volume.max = "100"; volume.value = String(preferences.volume);
  volume.setAttribute("aria-label", `Volume da voz de ${name}`);
  volume.addEventListener("input", () => {
    volumeValue.value = `${volume.value}%`;
    setPeerAudioPreference(name, "volume", volume.value);
  });
  volumeLabel.append(volumeText, volume);
  menu.append(muteLabel, volumeLabel);
  return menu;
}
function createScreenAudioControl(peer) {
  const audio = [...peer.audioElements.values()].find((element) => {
    const track = element.srcObject?.getAudioTracks()[0];
    return element.dataset.audioSource === "screen" && !peer.endedScreenStreamIds.has(element.dataset.streamId) && track?.readyState === "live" && !track.muted;
  });
  if (!audio) return null;
  const preferences = getPeerAudioPreferences(peer.name);
  const control = document.createElement("label"); control.className = "voice-person-audio-control";
  control.title = "Controlar o som da transmissão";
  const label = document.createElement("span"); label.textContent = "Som da transmissão";
  const value = document.createElement("output"); value.value = `${preferences.screenVolume}%`;
  const volume = document.createElement("input"); volume.type = "range"; volume.min = "0"; volume.max = "100"; volume.value = String(preferences.screenVolume);
  volume.setAttribute("aria-label", `Volume da transmissão de ${peer.name}`);
  volume.addEventListener("input", () => {
    value.value = `${volume.value}%`;
    setPeerAudioPreference(peer.name, "screenVolume", volume.value);
  });
  control.append(label, volume, value);
  return control;
}

function renderLocalVideoPreview() {
  const track = voice.screenTrack || voice.videoTrack;
  const video = document.getElementById("localVideo");
  video.muted = true;
  if (track) {
    video.srcObject = new MediaStream([track]);
    video.classList.add("on");
    document.getElementById("cameraPlaceholder").classList.add("hidden");
  } else {
    video.srcObject = null;
    video.classList.remove("on");
    document.getElementById("cameraPlaceholder").classList.remove("hidden");
  }
}

async function stopScreenShare() {
  const track = voice.screenTrack;
  if (!track) return;
  const stream = voice.screenStream;
  voice.screenTrack = null;
  voice.screenStream = null;
  for (const id of voice.peers.keys()) {
    const streamId = voice.screenStreamIds.get(id) || stream?.id;
    if (streamId) sendScreenShareState(id, streamId, false);
  }
  let replaceFailed = false;
  for (const sender of voice.screenSenders.values()) {
    try { await sender.replaceTrack(null); }
    catch (error) { console.error("Falha ao parar o compartilhamento de tela", error); replaceFailed = true; }
  }
  for (const sender of voice.screenAudioSenders.values()) {
    try { await sender.replaceTrack(null); }
    catch (error) { console.error("Falha ao parar o áudio da transmissão", error); replaceFailed = true; }
  }
  stream?.getTracks().forEach((streamTrack) => { if (streamTrack.readyState !== "ended") streamTrack.stop(); });
  renderLocalVideoPreview();
  renderVoiceRoom();
  if (replaceFailed) alert("A tela foi interrompida, mas não foi possível atualizar todos os participantes.");
}

function openScreenShareDialog() {
  const modal = document.getElementById("screenShareModal");
  const browserWindowPicker = !window.hubbDesktop?.getWindowSources;
  const browserSourceButton = document.querySelector('[data-screen-share-surface="window"]');
  document.getElementById("screenShareOptions").hidden = false;
  document.getElementById("windowSharePicker").hidden = true;
  document.getElementById("screenShareSettings").hidden = false;
  document.getElementById("screenShareAudioFallback").hidden = true;
  document.getElementById("screenShareTitle").textContent = "O que deseja compartilhar?";
  document.getElementById("screenShareDescription").textContent = browserWindowPicker
    ? "Para transmitir áudio de uma guia, abra o Hubb no mesmo navegador que está tocando o som. No seletor, escolha essa guia e marque “Compartilhar áudio da guia”."
    : "Escolha uma janela ou a tela inteira.";
  browserSourceButton.querySelector("strong").textContent = browserWindowPicker
    ? "Compartilhar guia ou janela"
    : "Compartilhar janela";
  browserSourceButton.querySelector("span").textContent = browserWindowPicker
    ? "Use o mesmo navegador da guia com som para enviar o áudio."
    : "Escolha um aplicativo aberto";
  document.querySelector('[data-screen-share-surface="screen"] span').textContent = browserWindowPicker
    ? "O áudio da tela inteira pode não estar disponível."
    : "Compartilhe a tela inteira";
  document.getElementById("screenShareAudioOption").hidden = true;
  document.getElementById("screenShareSettings").classList.add("browser-native-audio");
  selectedWindowSource = null;
  modal.hidden = false;
  modal.setAttribute("aria-hidden", "false");
  requestAnimationFrame(() => modal.querySelector("[data-screen-share-surface]").focus());
}

function closeScreenShareDialog() {
  const modal = document.getElementById("screenShareModal");
  modal.hidden = true;
  modal.setAttribute("aria-hidden", "true");
  document.getElementById("screenShareOptions").hidden = false;
  document.getElementById("windowSharePicker").hidden = true;
  document.getElementById("screenShareAudioFallback").hidden = true;
  document.getElementById("windowShareSources").replaceChildren();
  document.getElementById("windowShareError").textContent = "";
  document.getElementById("windowShareConfirm").disabled = true;
  selectedWindowSource = null;
}

async function showWindowSharePicker() {
  const options = document.getElementById("screenShareOptions");
  const picker = document.getElementById("windowSharePicker");
  const sourcesList = document.getElementById("windowShareSources");
  const errorMessage = document.getElementById("windowShareError");
  const confirmButton = document.getElementById("windowShareConfirm");
  document.getElementById("screenShareTitle").textContent = "Escolha uma janela";
  document.getElementById("screenShareDescription").textContent = "Selecione uma janela e depois clique em Compartilhar.";
  options.hidden = true;
  picker.hidden = false;
  sourcesList.replaceChildren();
  errorMessage.textContent = "";
  selectedWindowSource = null;
  confirmButton.disabled = true;

  if (!window.hubbDesktop?.getWindowSources) {
    void startScreenShare("window");
    return;
  }
  document.getElementById("screenShareAudioOption").hidden = false;
  document.getElementById("screenShareSettings").classList.remove("browser-native-audio");
  try {
    const sources = await window.hubbDesktop.getWindowSources();
    if (!sources.length) {
      errorMessage.textContent = "Nenhuma janela aberta foi encontrada.";
      document.getElementById("windowShareBack").focus();
      return;
    }
    sources.forEach((source) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "window-share-source";
      option.setAttribute("aria-pressed", "false");
      const preview = source.thumbnail ? document.createElement("img") : document.createElement("span");
      if (source.thumbnail) {
        preview.src = source.thumbnail;
        preview.alt = "";
      } else {
        preview.className = "window-share-preview-placeholder";
        preview.textContent = "Prévia indisponível";
      }
      const name = document.createElement("strong");
      name.textContent = source.name || "Janela sem título";
      option.append(preview, name);
      option.addEventListener("click", () => {
        sourcesList.querySelectorAll(".window-share-source").forEach((item) => {
          item.classList.remove("selected");
          item.setAttribute("aria-pressed", "false");
        });
        option.classList.add("selected");
        option.setAttribute("aria-pressed", "true");
        selectedWindowSource = source;
        confirmButton.disabled = false;
      });
      sourcesList.append(option);
    });
    requestAnimationFrame(() => sourcesList.querySelector("button")?.focus());
  } catch (error) {
    console.error("Falha ao listar janelas", error);
    errorMessage.textContent = "Não foi possível carregar as janelas abertas.";
    document.getElementById("windowShareBack").focus();
  }
}

function toggleScreenShare() {
  if (!voice.active) { alert("Entre em uma chamada antes de compartilhar a tela."); return; }
  if (!hasClientPermission("shareScreen")) { alert("Seu cargo não pode compartilhar a tela."); return; }
  if (voice.screenTrack) { void stopScreenShare(); return; }
  openScreenShareDialog();
}

async function toggleVoiceRoomScreenShare() {
  if (!hasClientPermission("shareScreen")) { alert("Seu cargo não pode compartilhar a tela."); return; }
  if (voice.screenTrack) {
    await stopScreenShare();
    return;
  }
  if (!voice.active) {
    await joinVoiceCall();
    if (!voice.active) return;
  }
  openScreenShareDialog();
}

function canCaptureScreen() {
  if (location.protocol !== "file:" && window.isSecureContext && navigator.mediaDevices?.getDisplayMedia) return true;
  alert("Para compartilhar a tela, não abra index.html diretamente. Inicie com npm run web e acesse http://localhost:3000, ou use npm start para abrir o aplicativo desktop.");
  return false;
}

function getScreenShareSettings(useNativeAudioPicker) {
  const qualities = {
    "480": { width: 854, height: 480, frameRate: 24 },
    "720": { width: 1280, height: 720, frameRate: 30 },
    "1080": { width: 1920, height: 1080, frameRate: 30 },
    "1440": { width: 2560, height: 1440, frameRate: 30 },
    "2160": { width: 3840, height: 2160, frameRate: 30 }
  };
  const selectedQuality = document.getElementById("screenShareQuality").value;
  const nativeAudioSelection = useNativeAudioPicker === undefined
    ? !window.hubbDesktop?.getWindowSources
    : useNativeAudioPicker;
  return {
    includeAudio: nativeAudioSelection || document.getElementById("screenShareAudio").checked,
    warnIfAudioMissing: nativeAudioSelection || document.getElementById("screenShareAudio").checked,
    quality: qualities[selectedQuality] || qualities["720"]
  };
}

async function startScreenShare(surface, includeAudioOverride) {
  if (!["window", "screen"].includes(surface)) return;
  if (!canCaptureScreen()) return;
  const settings = getScreenShareSettings(true);
  if (includeAudioOverride === false) {
    settings.includeAudio = false;
    settings.warnIfAudioMissing = false;
  }
  closeScreenShareDialog();
  let stream;
  try {
    const options = {
      video: {
        width: { ideal: settings.quality.width, max: settings.quality.width },
        height: { ideal: settings.quality.height, max: settings.quality.height },
        frameRate: { ideal: settings.quality.frameRate, max: settings.quality.frameRate }
      },
      audio: settings.includeAudio,
      monitorTypeSurfaces: surface === "window" ? "exclude" : "include"
    };
    stream = await navigator.mediaDevices.getDisplayMedia(options);
  } catch (error) {
    if (error.name === "NotAllowedError" || error.name === "AbortError") return;
    console.error("Falha ao iniciar o compartilhamento de tela", error);
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    if (settings.includeAudio && error.name === "NotReadableError") {
      failedScreenShareSurface = surface;
      openScreenShareDialog();
      document.getElementById("screenShareOptions").hidden = true;
      document.getElementById("screenShareSettings").hidden = true;
      document.getElementById("screenShareAudioFallback").hidden = false;
      document.getElementById("screenShareTitle").textContent = "Não foi possível iniciar o áudio";
      document.getElementById("screenShareDescription").textContent = "A origem selecionada não forneceu áudio. Para transmitir o som de uma guia, abra o Hubb no mesmo navegador, escolha essa guia no seletor e marque “Compartilhar áudio da guia”.";
      document.getElementById("screenShareRetryWithoutAudio").focus();
    } else {
      alert(`Não foi possível compartilhar a tela. Detalhe: ${reason}`);
    }
    return;
  }
  await attachScreenStream(stream, settings.warnIfAudioMissing);
}

async function startWindowShare(sourceId) {
  if (!canCaptureScreen()) return;
  const settings = getScreenShareSettings(false);
  closeScreenShareDialog();
  let stream;
  const video = {
    mandatory: {
      chromeMediaSource: "desktop",
      chromeMediaSourceId: sourceId,
      maxWidth: settings.quality.width,
      maxHeight: settings.quality.height,
      maxFrameRate: settings.quality.frameRate
    }
  };
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: settings.includeAudio ? { mandatory: { chromeMediaSource: "desktop" } } : false,
      video
    });
  } catch (error) {
    console.error("Falha ao capturar janela com as opções selecionadas", error);
    if (!settings.includeAudio) {
      alert("Não foi possível compartilhar essa janela.");
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
    } catch (fallbackError) {
      console.error("Falha ao compartilhar a janela sem áudio", fallbackError);
      alert("Não foi possível compartilhar essa janela.");
      return;
    }
  }
  await attachScreenStream(stream, settings.warnIfAudioMissing);
}

async function attachScreenStream(stream, warnIfAudioMissing = false) {
  if (!voice.active) {
    stream.getTracks().forEach((streamTrack) => streamTrack.stop());
    return;
  }
  const track = stream.getVideoTracks()[0];
  if (!track) {
    stream.getTracks().forEach((streamTrack) => streamTrack.stop());
    alert("Não foi possível iniciar o compartilhamento de tela.");
    return;
  }
  if (warnIfAudioMissing && !stream.getAudioTracks().some((audioTrack) => audioTrack.readyState === "live")) {
    alert("Nenhuma faixa de áudio foi recebida. No seletor do navegador, marque “Compartilhar áudio da guia” e escolha uma guia; nem toda janela ou tela fornece áudio.");
  }
  voice.screenTrack = track;
  voice.screenStream = stream;
  track.addEventListener("ended", () => {
    if (voice.screenTrack === track) void stopScreenShare();
  }, { once: true });
  renderLocalVideoPreview();
  renderVoiceRoom();
  const audioTrack = stream.getAudioTracks().find((audioTrack) => audioTrack.readyState === "live");
  for (const [id, { pc }] of voice.peers) {
    try {
      const videoSender = voice.screenSenders.get(id);
      let needsNegotiation = false;
      if (videoSender) await videoSender.replaceTrack(track);
      else {
        voice.screenSenders.set(id, pc.addTrack(track, stream));
        voice.screenStreamIds.set(id, stream.id);
        needsNegotiation = true;
      }
      const shareStreamId = voice.screenStreamIds.get(id) || stream.id;
      sendScreenShareState(id, shareStreamId, true);
      if (audioTrack) {
        const audioSender = voice.screenAudioSenders.get(id);
        if (audioSender) await audioSender.replaceTrack(audioTrack);
        else {
          voice.screenAudioSenders.set(id, pc.addTrack(audioTrack, stream));
          needsNegotiation = true;
        }
      } else {
        const audioSender = voice.screenAudioSenders.get(id);
        if (audioSender) await audioSender.replaceTrack(null);
      }
      if (needsNegotiation) {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        send({ type: "rtc-signal", target: id, signal: { description: pc.localDescription } });
      }
    } catch (error) {
      console.error("Falha ao enviar compartilhamento de tela", error);
      alert("Não foi possível compartilhar a tela com todos os participantes.");
      break;
    }
  }
  renderVoiceConnectedPanel();
  renderVoiceRoom();
}

function leaveVoiceCall() {
  if (voice.active) send({ type: "call-leave" });
  voice.active = false;
  stopSpeakingDetection();
  renderLocalSpeakingState();
  stopVoiceDuration();
  stopVoiceInviteCountdown();
  voice.peers.forEach(({ pc }) => pc.close()); voice.peers.clear(); voice.candidates.clear();
  const screenStream = voice.screenStream;
  voice.screenTrack = null; voice.screenStream = null; voice.screenSenders.clear(); voice.screenAudioSenders.clear(); voice.screenStreamIds.clear();
  screenStream?.getTracks().forEach((track) => track.stop());
  voice.stream?.getTracks().forEach((track) => track.stop()); voice.videoTrack?.stop();
  voice.rawStream?.getTracks().forEach((track) => track.stop());
  voice.audioContext?.close().catch(() => {});
  voice.stream = null; voice.rawStream = null; voice.audioContext = null; voice.gainNode = null; voice.analyser = null; voice.noiseGateNode = null; voice.videoTrack = null;
  stopInputMeter(); stopInputPreview();
  document.getElementById("remoteMedia").replaceChildren(); document.getElementById("callParticipants").replaceChildren();
  document.getElementById("localVideo").srcObject = null; document.getElementById("localVideo").classList.remove("on");
  document.getElementById("cameraPlaceholder").classList.remove("hidden"); document.getElementById("cameraBtn").classList.remove("active");
  document.getElementById("micBtn").classList.remove("active");
  document.getElementById("callModal").classList.remove("open"); document.getElementById("callModal").setAttribute("aria-hidden", "true");
  renderAudioControls(); renderVoiceRoom();
}

function renderAudioControls() {
  document.querySelectorAll('[data-audio-action="microphone"], #micBtn, #voiceRoomMicButton').forEach((button) => {
    button.classList.toggle("is-active", voice.muted); button.classList.toggle("active", voice.muted);
    button.setAttribute("aria-pressed", String(voice.muted));
    button.dataset.tooltip = voice.muted ? "Ativar microfone" : "Silenciar";
    button.title = ""; button.setAttribute("aria-label", button.dataset.tooltip);
  });
  document.querySelectorAll('.device-menu-toggle[data-device-kind="audioinput"]').forEach((button) => {
    button.classList.toggle("is-input-active", voice.muted);
    button.setAttribute("aria-pressed", String(voice.muted));
  });
  document.querySelectorAll('.device-menu-toggle[data-device-kind="audiooutput"]').forEach((button) => {
    button.classList.toggle("is-output-active", voice.deafened);
    button.setAttribute("aria-pressed", String(voice.deafened));
  });
  document.querySelectorAll('[data-audio-action="deafen"]').forEach((button) => {
    button.classList.toggle("is-active", voice.deafened); button.setAttribute("aria-pressed", String(voice.deafened));
    button.dataset.tooltip = voice.deafened ? "Ativar áudio" : "Desativar áudio";
    button.title = ""; button.setAttribute("aria-label", button.dataset.tooltip);
  });
  renderVoiceRoom();
}
function toggleMicrophone() {
  if (voice.active && !hasClientPermission("speak")) { alert("Seu cargo não pode falar nesta sala."); return; }
  voice.muted = !voice.muted; storeAudioPreference("hubb.muted", String(voice.muted));
  if (voice.muted) { voice.speakingUntil = 0; setLocalSpeaking(false, false); }
  setMicrophoneEnabled(!voice.muted);
  sendVoiceState();
  renderAudioControls();
}
function toggleDeafen() {
  voice.deafened = !voice.deafened;
  voice.muted = voice.deafened;
  storeAudioPreference("hubb.deafened", String(voice.deafened));
  storeAudioPreference("hubb.muted", String(voice.muted));
  if (voice.muted) { voice.speakingUntil = 0; setLocalSpeaking(false, false); }
  setMicrophoneEnabled(!voice.muted);
  voice.peers.forEach((peer) => applyPeerAudioPreferences(peer.name));
  sendVoiceState();
  renderAudioControls();
}
function sendVoiceState() {
  if (voice.active) send({ type: "voice-state", muted: voice.muted, deafened: voice.deafened, speaking: voice.speaking });
}
function setMicrophoneEnabled(enabled) {
  [voice.rawStream, voice.stream, voice.previewStream].forEach((stream) => stream?.getAudioTracks().forEach((track) => { track.enabled = enabled; }));
}
async function applyOutputDevice(audioElement) {
  const id = localStorage.getItem("hubb.audioOutput");
  if (typeof audioElement?.setSinkId !== "function") return false;
  try { await audioElement.setSinkId(id || "default"); return true; } catch { return false; }
}
function storeAudioPreference(key, value) {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* preference remains active until this page closes */ }
}
async function selectAudioDevice(kind, id) {
  const key = kind === "audioinput" ? "hubb.audioInput" : "hubb.audioOutput";
  storeAudioPreference(key, id);
  if (kind === "audioinput" && voice.active) {
    try { await replaceVoiceInput(); }
    catch (error) { alert(microphoneCaptureMessage(error)); }
  }
  if (kind === "audiooutput") {
    const audios = [...document.querySelectorAll("#remoteMedia audio")];
    const results = await Promise.all(audios.map((audio) => applyOutputDevice(audio)));
    if (audios.length && results.some((result) => !result)) alert("Este navegador não permite escolher a saída de áudio.");
  }
  closeDeviceMenu();
}

let openDeviceKind = "";
async function showDeviceMenu(kind, anchor) {
  const menu = document.getElementById("deviceMenu");
  if (!menu.hidden && openDeviceKind === kind) { closeDeviceMenu(); return; }
  stopInputPreview(); stopInputMeter();
  openDeviceKind = kind;
  document.getElementById("deviceMenuTitle").textContent = kind === "audioinput" ? "Dispositivo de entrada" : "Dispositivo de saída";
  document.getElementById("deviceMenuHint").textContent = "";
  const inputSettings = document.getElementById("voiceInputSettings");
  inputSettings.hidden = kind !== "audioinput";
  const rect = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 316))}px`;
  menu.style.top = "auto"; menu.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 7)}px`;
  menu.hidden = false;
  renderInputSettings();
  if (kind === "audioinput") {
    if (voice.active) startInputMeter();
    else await startInputPreview();
  }
  const options = document.getElementById("deviceOptions"); options.replaceChildren();
  const key = kind === "audioinput" ? "hubb.audioInput" : "hubb.audioOutput";
  const selected = localStorage.getItem(key) || "";
  const addOption = (id, label) => {
    const button = document.createElement("button"); button.type = "button";
    button.className = `device-option${id === selected ? " selected" : ""}`;
    const name = document.createElement("span"); name.textContent = label;
    const check = document.createElement("span"); check.textContent = id === selected ? "✓" : "";
    button.append(name, check); button.addEventListener("click", () => selectAudioDevice(kind, id)); options.append(button);
  };
  addOption("", kind === "audioinput" ? "Microfone padrão" : "Saída padrão");
  try {
    const devices = await navigator.mediaDevices?.enumerateDevices?.() || [];
    const matches = devices.filter((device) => device.kind === kind);
    matches.forEach((device, index) => addOption(device.deviceId, device.label || `${kind === "audioinput" ? "Microfone" : "Saída de áudio"} ${index + 1}`));
    if (kind === "audiooutput" && typeof document.createElement("audio").setSinkId !== "function") {
      document.getElementById("deviceMenuHint").textContent = "A seleção de saída não é compatível com este navegador.";
    } else if (!matches.length) document.getElementById("deviceMenuHint").textContent = "Conecte ou permita um dispositivo de áudio para vê-lo aqui.";
  } catch { document.getElementById("deviceMenuHint").textContent = "Não foi possível listar os dispositivos de áudio."; }
}
function closeDeviceMenu() {
  document.getElementById("deviceMenu").hidden = true; openDeviceKind = "";
  stopInputMeter(); if (!voice.active) stopInputPreview();
}

document.getElementById("voiceCallBtn").addEventListener("click", () => joinVoiceCall());
document.getElementById("voiceRoomJoinButton").addEventListener("click", () => joinVoiceCall());
document.getElementById("voiceRoomMicButton").addEventListener("click", toggleMicrophone);
document.getElementById("voiceRoomCameraButton").addEventListener("click", toggleCamera);
document.getElementById("voiceRoomLeaveButton").addEventListener("click", leaveVoiceCall);
document.getElementById("voiceRoomShareButton").addEventListener("click", () => { void toggleVoiceRoomScreenShare(); });
document.getElementById("voiceRoomFullscreenButton").addEventListener("click", () => { void toggleVoiceStageFullscreen(); });
document.getElementById("voiceConnectedCamera").addEventListener("click", toggleCamera);
document.getElementById("voiceConnectedDisconnect").addEventListener("click", leaveVoiceCall);
document.getElementById("voiceConnectedShare").addEventListener("click", toggleScreenShare);
document.getElementById("closeScreenShareModal").addEventListener("click", closeScreenShareDialog);
document.getElementById("screenShareModal").addEventListener("click", (event) => {
  if (event.target.id === "screenShareModal") closeScreenShareDialog();
});
document.querySelectorAll("[data-screen-share-surface]").forEach((button) => {
  button.addEventListener("click", () => {
    if (button.dataset.screenShareSurface === "window") void showWindowSharePicker();
    else void startScreenShare(button.dataset.screenShareSurface);
  });
});
document.getElementById("windowShareBack").addEventListener("click", openScreenShareDialog);
document.getElementById("windowShareConfirm").addEventListener("click", () => {
  if (selectedWindowSource) void startWindowShare(selectedWindowSource.id);
});
document.getElementById("screenShareRetryWithoutAudio").addEventListener("click", () => {
  void startScreenShare(failedScreenShareSurface, false);
});
document.getElementById("voiceRoomInviteButton").addEventListener("click", () => {
  const panel = document.getElementById("voiceInvitePanel");
  document.getElementById("voiceActivityPicker").hidden = true;
  panel.hidden = !panel.hidden;
  if (!panel.hidden) renderVoiceInvitePanel();
});
document.getElementById("voiceRoomChooseActivity").addEventListener("click", () => {
  const picker = document.getElementById("voiceActivityPicker");
  document.getElementById("voiceInvitePanel").hidden = true;
  picker.hidden = !picker.hidden;
});
document.getElementById("voiceActivityPicker").addEventListener("click", (event) => {
  const button = event.target.closest("[data-voice-activity]");
  if (!button) return;
  document.getElementById("voiceActivityTitle").textContent = button.dataset.voiceActivity;
  document.getElementById("voiceActivityDescription").textContent = `A atividade “${button.dataset.voiceActivity}” está pronta para começar com quem entrar na sala.`;
  document.getElementById("voiceActivityPicker").hidden = true;
});
document.getElementById("cameraBtn").addEventListener("click", toggleCamera);
document.getElementById("closeCall").addEventListener("click", leaveVoiceCall);
document.getElementById("hangupBtn").addEventListener("click", leaveVoiceCall);
document.getElementById("micBtn").addEventListener("click", toggleMicrophone);
document.querySelectorAll(".device-menu-toggle").forEach((button) => button.addEventListener("click", () => showDeviceMenu(button.dataset.deviceKind, button)));
document.querySelectorAll("[data-input-profile]").forEach((button) => button.addEventListener("click", () => setInputProfile(button.dataset.inputProfile)));
document.getElementById("inputVolume").addEventListener("input", (event) => {
  const value = Number(event.currentTarget.value);
  storeAudioPreference("hubb.inputVolume", String(value));
  document.getElementById("inputVolumeValue").value = `${value}%`;
  if (voice.gainNode && voice.audioContext) voice.gainNode.gain.setTargetAtTime(value / 100, voice.audioContext.currentTime, 0.015);
});
document.querySelectorAll("[data-audio-setting]").forEach((input) => {
  input.addEventListener("change", (event) => setInputSetting(event.currentTarget.dataset.audioSetting, event.currentTarget.checked));
});
document.getElementById("voiceSettingsButton").addEventListener("click", () => {
  closeDeviceMenu(); openSettings();
  requestAnimationFrame(() => document.querySelector(".voice-preferences").scrollIntoView({ block: "nearest", behavior: "smooth" }));
});
document.getElementById("closeDeviceMenu").addEventListener("click", closeDeviceMenu);
document.addEventListener("click", (event) => {
  if (!document.getElementById("deviceMenu").hidden && !event.target.closest("#deviceMenu, .device-menu-toggle")) closeDeviceMenu();
});
const inputLevelBars = document.getElementById("inputLevelBars");
for (let index = 0; index < 20; index++) inputLevelBars.append(document.createElement("i"));
renderInputSettings();
renderAudioControls();
voicePresenceTimer = setInterval(updateVoiceDuration, 1000);
document.getElementById("callModal").addEventListener("click", (event) => { if (event.target.id === "callModal") leaveVoiceCall(); });

function renderMembers() {
  const list = document.getElementById("memberList"); list.replaceChildren();
  const members = [...state.members].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, "pt-BR"));
  document.getElementById("memberCount").textContent = `MEMBROS — ${members.filter((member) => member.online).length}`;
  if (!members.length) { const empty = document.createElement("p"); empty.className = "empty-members"; empty.textContent = "Ninguém conectado agora."; list.append(empty); return; }
  members.forEach((member) => {
    const name = member.name;
    const row = document.createElement("button"); row.className = "member member-button"; row.type = "button";
    const avatar = document.createElement("span"); avatar.className = "avatar mini olive"; setAvatar(avatar, profileAvatar(name), name.slice(0, 2).toUpperCase());
    const details = document.createElement("span"); details.className = "member-details";
    const strong = document.createElement("strong"); strong.textContent = name;
    const status = document.createElement("span"); status.textContent = member.online ? "Online" : "Offline";
    details.append(strong, status);
    const roleLabels = document.createElement("span"); roleLabels.className = "member-role-labels";
    const owner = name.toLocaleLowerCase("pt-BR") === state.owner.toLocaleLowerCase("pt-BR");
    const memberRoles = owner ? [{ name: "Dono", color: "#f1d78d" }] : (member.roleIds || []).map((id) => state.roles.find((role) => role.id === id)).filter(Boolean);
    memberRoles.forEach((role) => {
      const badge = document.createElement("small"); badge.textContent = role.name;
      if (/^#[0-9a-f]{6}$/i.test(role.color || "")) badge.style.setProperty("--member-role-color", role.color);
      roleLabels.append(badge);
    });
    if (roleLabels.childElementCount) details.append(roleLabels);
    row.append(avatar, details);
    row.addEventListener("click", () => { if (name !== username) openDm(name); });
    list.append(row);
  });
}

channelList.addEventListener("click", (event) => { const button = event.target.closest(".channel[data-channel]"); if (button) selectChannel(button.dataset.channel); });
voiceChannelList.addEventListener("click", (event) => { const button = event.target.closest(".voice-channel[data-channel]"); if (button) enterVoiceChannel(button.dataset.channel); });
document.getElementById("createChannelButton").addEventListener("click", createChannel);
document.querySelectorAll("[data-channel-group-toggle]").forEach((button) => button.addEventListener("click", () => {
  const group = button.dataset.channelGroupToggle;
  setChannelGroupCollapsed(group, button.getAttribute("aria-expanded") === "true");
}));
document.getElementById("emptyCreateChannel").addEventListener("click", createChannel);
document.getElementById("channelCreateForm").addEventListener("submit", submitCreateChannel);
document.getElementById("channelCreateName").addEventListener("input", (event) => {
  document.getElementById("submitChannelCreate").disabled = !event.currentTarget.value.trim();
  document.getElementById("channelCreateError").textContent = "";
});
document.getElementById("channelCreateForm").addEventListener("change", (event) => {
  if (event.target.name === "channelType") updateChannelCreateType();
});
document.getElementById("closeChannelCreate").addEventListener("click", closeChannelCreateDialog);
document.getElementById("cancelChannelCreate").addEventListener("click", closeChannelCreateDialog);
document.getElementById("channelCreateModal").addEventListener("click", (event) => {
  if (event.target.id === "channelCreateModal") closeChannelCreateDialog();
});
document.getElementById("serverMenuToggle").addEventListener("click", () => {
  const menu = document.getElementById("serverMenu");
  const toggle = document.getElementById("serverMenuToggle");
  const open = menu.hidden;
  menu.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", open ? "Fechar menu do servidor" : "Abrir menu do servidor");
  if (open) document.getElementById("serverMenuInvite").focus();
});
document.getElementById("serverMenuInvite").addEventListener("click", openServerInviteDialog);
document.getElementById("serverMenuManageRoles").addEventListener("click", () => {
  closeServerMenu();
  openRoleManager();
});
document.getElementById("serverMenuDelete").addEventListener("click", deleteServer);
document.addEventListener("click", (event) => {
  if (!document.querySelector(".server-header").contains(event.target)) closeServerMenu();
});
document.getElementById("inviteServerButton").addEventListener("click", openServerInviteDialog);
document.getElementById("closeServerInvite").addEventListener("click", closeServerInviteDialog);
document.getElementById("closeServerInviteDone").addEventListener("click", closeServerInviteDialog);
document.getElementById("copyServerInvite").addEventListener("click", () => { void copyServerInvite(); });
document.getElementById("serverInviteModal").addEventListener("click", (event) => {
  if (event.target.id === "serverInviteModal") closeServerInviteDialog();
});
document.getElementById("closeRoleManager").addEventListener("click", closeRoleManager);
document.getElementById("roleManagerModal").addEventListener("click", (event) => {
  if (event.target.id === "roleManagerModal") closeRoleManager();
});
document.getElementById("createRoleForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.getElementById("newRoleName");
  const name = input.value.trim().slice(0, 32);
  if (!name) return;
  createRole(name);
  input.value = "";
});
document.getElementById("roleEditForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const role = state.roles.find((item) => item.id === selectedRoleId);
  if (role) saveRole(role);
});
document.getElementById("moveRoleUp").addEventListener("click", () => moveRole(selectedRoleId, "up"));
document.getElementById("moveRoleDown").addEventListener("click", () => moveRole(selectedRoleId, "down"));
document.getElementById("deleteRoleButton").addEventListener("click", () => deleteRole(selectedRoleId));
document.getElementById("roleChannelSelect").addEventListener("change", renderChannelRolePermissions);
document.getElementById("roleChannelRoleSelect").addEventListener("change", renderChannelRolePermissions);
document.getElementById("saveChannelRolePermissions").addEventListener("click", saveChannelRolePermissions);
document.getElementById("createServerModal").addEventListener("click", (event) => {
  if (event.target.id === "createServerModal") closeCreateServerDialog();
});
document.getElementById("mobileMenu").addEventListener("click", () => {
  const open = document.querySelector(".channel-sidebar").classList.toggle("open"); document.getElementById("mobileMenu").setAttribute("aria-expanded", String(open));
});
searchInput.addEventListener("input", filterMessages);
messageForm.addEventListener("submit", (event) => { event.preventDefault(); submitChannelMessage(); });
document.getElementById("attachButton").addEventListener("click", () => document.getElementById("channelFile").click());
document.getElementById("channelFile").addEventListener("change", (event) => { if (event.target.files[0]) submitChannelMessage(event.target.files[0]); event.target.value = ""; });
document.getElementById("gifButton").addEventListener("click", () => document.getElementById("gifFile").click());
document.getElementById("gifFile").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  if (file.type !== "image/gif") { alert("Escolha um arquivo GIF válido."); return; }
  submitChannelMessage(file);
});
document.getElementById("emojiButton").addEventListener("click", () => {
  setComposerEmojiPickerOpen(document.getElementById("composerEmojiPicker").hidden);
});
document.addEventListener("click", (event) => {
  if (!event.target.closest("#composerEmojiPicker, #emojiButton")) setComposerEmojiPickerOpen(false);
});
document.getElementById("showMembersButton").addEventListener("click", () => {
  setMembersPanelOpen(document.getElementById("showMembersButton").getAttribute("aria-pressed") !== "true");
});
setMembersPanelOpen(window.matchMedia("(min-width: 1051px)").matches);
document.getElementById("messages").addEventListener("click", (event) => {
  const button = event.target.closest("[data-react-id]"); if (!button) return;
  if (localMode && button.dataset.mode === "channel") {
    const message = (state.history[state.channel] || []).find((item) => item.id === button.dataset.reactId);
    if (!message) return;
    message.reactions ||= {};
    const names = message.reactions[button.dataset.emoji] ||= [];
    const index = names.indexOf(username);
    if (index >= 0) names.splice(index, 1); else names.push(username);
    if (!names.length) delete message.reactions[button.dataset.emoji];
    saveLocalState(); renderChannel(); return;
  }
  send({ type: button.dataset.mode === "dm" ? "dm-reaction" : "reaction", messageId: button.dataset.reactId, emoji: button.dataset.emoji, target: button.dataset.target });
});

document.getElementById("directForm").addEventListener("submit", (event) => { event.preventDefault(); submitDmMessage(); });
document.getElementById("directAttach").addEventListener("click", () => document.getElementById("directFile").click());
document.getElementById("directFile").addEventListener("change", (event) => { if (event.target.files[0]) submitDmMessage(event.target.files[0]); event.target.value = ""; });
document.getElementById("directMessages").addEventListener("click", (event) => {
  const button = event.target.closest("[data-react-id]"); if (button) send({ type: "dm-reaction", messageId: button.dataset.reactId, emoji: button.dataset.emoji, target: button.dataset.target });
});
document.getElementById("backToFriends").addEventListener("click", closeDm);
document.getElementById("friendsNavButton").addEventListener("click", () => { closeDm(); showFriends(); });

document.getElementById("addFriendForm").addEventListener("submit", (event) => {
  event.preventDefault(); const input = document.getElementById("addFriendInput");
  if (!input.value.trim()) return;
  if (send({ type: "friend-request", name: input.value.trim() })) input.value = "";
  else document.getElementById("friendFeedback").textContent = "Conectando ao servidor. Tente novamente em alguns segundos.";
});
document.querySelectorAll("[data-open-add]").forEach((button) => button.addEventListener("click", () => document.querySelector('.friend-tab[data-tab="add"]').click()));
document.getElementById("quickAddFriend").addEventListener("click", () => document.querySelector('.friend-tab[data-tab="add"]').click());
document.querySelectorAll(".friend-tab[data-tab]").forEach((tab) => tab.addEventListener("click", () => {
  document.querySelectorAll(".friend-tab[data-tab]").forEach((item) => item.classList.toggle("active", item === tab));
  document.querySelectorAll(".friend-list-panel[data-panel]").forEach((panel) => { panel.hidden = panel.dataset.panel !== tab.dataset.tab; });
}));
document.getElementById("dmSearch").addEventListener("input", (event) => {
  const query = event.target.value.trim().toLocaleLowerCase("pt-BR");
  document.querySelectorAll("#dmList .discord-dm-item").forEach((item) => { item.hidden = !item.textContent.toLocaleLowerCase("pt-BR").includes(query); });
});
document.getElementById("friendSearch").addEventListener("input", filterFriends);
document.getElementById("newDmButton").addEventListener("click", () => {
  closeDm();
  showFriends();
  const tab = document.querySelector(`.friend-tab[data-tab="${state.friends.length ? "all" : "add"}"]`);
  tab.click();
  const search = document.getElementById("friendSearch");
  search.value = "";
  filterFriends();
  search.focus();
});
document.getElementById("homeButton").addEventListener("click", () => { closeDm(); showFriends(); });
document.querySelector(".server-icon.home").addEventListener("click", () => { closeDm(); showFriends(); });

function openSettings() {
  const modal = document.getElementById("settingsModal");
  modal.classList.add("open"); modal.setAttribute("aria-hidden", "false");
}
function closeSettings() {
  const modal = document.getElementById("settingsModal");
  modal.classList.remove("open"); modal.setAttribute("aria-hidden", "true");
}
document.getElementById("settingsButtonFriends").addEventListener("click", openSettings);
document.getElementById("settingsButtonApp").addEventListener("click", openSettings);
document.getElementById("closeSettings").addEventListener("click", closeSettings);
document.getElementById("settingsModal").addEventListener("click", (event) => { if (event.target.id === "settingsModal") closeSettings(); });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  closeServerMenu(!document.getElementById("serverMenu").hidden);
  closeServerInviteDialog();
  closeSettings(); closeDeviceMenu(); closeCreateServerDialog(); closeChannelCreateDialog(); closeRoleManager(); closeScreenShareDialog(); setComposerEmojiPickerOpen(false);
});
document.querySelectorAll("[data-theme-choice]").forEach((button) => button.addEventListener("click", () => applyTheme(button.dataset.themeChoice)));
document.getElementById("avatarInput").addEventListener("change", async (event) => {
  const file = event.target.files?.[0]; event.target.value = "";
  if (!file) return;
  if (!file.type.startsWith("image/") || file.size > 12 * 1024 * 1024) { alert("Escolha uma imagem com até 12 MB."); return; }
  try {
    const source = await new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(file);
    });
    const image = await new Promise((resolve, reject) => {
      const element = new Image(); element.onload = () => resolve(element); element.onerror = reject; element.src = source;
    });
    const canvas = document.createElement("canvas"); canvas.width = 256; canvas.height = 256;
    const size = Math.min(image.width, image.height); const left = (image.width - size) / 2; const top = (image.height - size) / 2;
    canvas.getContext("2d").drawImage(image, left, top, size, size, 0, 0, 256, 256);
    const avatar = canvas.toDataURL("image/webp", 0.82);
    localStorage.setItem("hubb.avatar", avatar); syncProfileAvatar(avatar);
  } catch { alert("Não foi possível carregar essa foto."); }
});
document.getElementById("removeAvatar").addEventListener("click", () => {
  localStorage.removeItem("hubb.avatar"); syncProfileAvatar("");
});

function showCommunity() {
  document.getElementById("friendsView").classList.add("community-hidden");
  document.querySelector(".app-shell").classList.add("community-active");
  document.querySelector(".server-icon.home").classList.remove("active"); renderServers();
}
function showFriends() {
  document.querySelector(".app-shell").classList.remove("community-active");
  document.getElementById("friendsView").classList.remove("community-hidden");
  document.querySelector(".server-icon.home").classList.add("active"); renderServers();
}
function openDm(name) {
  if (document.querySelector(".app-shell").classList.contains("community-active")) showFriends();
  state.dmTarget = name;
  document.getElementById("friendsContent").hidden = true; document.getElementById("directConversation").hidden = false;
  document.querySelector(".friends-tabs").hidden = true; document.getElementById("quickAddFriend").hidden = true;
  document.querySelector(".discord-topbar-title strong").textContent = name; document.getElementById("directName").textContent = name;
  rememberDmShortcut(name);
  clearDmUnread(name);
  setAvatar(document.getElementById("directAvatar"), profileAvatar(name), name.slice(0, 1).toUpperCase()); state.dmMessages = []; renderDmMessages();
  setMobileNav(false);
  send({ type: "dm-open", name });
}
function closeDm() {
  state.dmTarget = ""; document.getElementById("directConversation").hidden = true; document.getElementById("friendsContent").hidden = false;
  document.querySelector(".friends-tabs").hidden = false; document.getElementById("quickAddFriend").hidden = false;
  document.querySelector(".discord-topbar-title strong").textContent = "Amigos";
  renderDmShortcuts();
}
function setMobileNav(open) {
  document.querySelector(".discord-dms").classList.toggle("mobile-open", open);
  document.getElementById("friendsView").classList.toggle("nav-open", open);
  document.getElementById("mobileNavToggle").setAttribute("aria-expanded", String(open));
}
document.getElementById("mobileNavToggle").addEventListener("click", () => setMobileNav(!document.querySelector(".discord-dms").classList.contains("mobile-open")));
document.getElementById("mobileNavBackdrop").addEventListener("click", () => setMobileNav(false));

connect();
