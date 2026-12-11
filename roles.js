"use strict";

const PERMISSIONS = Object.freeze([
  { id: "viewChannels", label: "Ver canais", defaultValue: true },
  { id: "sendMessages", label: "Enviar mensagens", defaultValue: true },
  { id: "connectVoice", label: "Conectar à voz", defaultValue: true },
  { id: "speak", label: "Falar na voz", defaultValue: true },
  { id: "shareScreen", label: "Compartilhar tela", defaultValue: true },
  { id: "manageChannels", label: "Criar canais", defaultValue: false }
]);
const PERMISSION_IDS = Object.freeze(PERMISSIONS.map(({ id }) => id));

function createEveryoneRole() {
  return {
    id: "everyone",
    name: "@everyone",
    position: 0,
    color: "#99aab5",
    permissions: Object.fromEntries(PERMISSIONS.map(({ id, defaultValue }) => [id, defaultValue]))
  };
}

function normalizeServerRoles(server) {
  let changed = false;
  const original = JSON.stringify({ roles: server.roles, members: server.members, memberRoles: server.memberRoles });
  if (!Array.isArray(server.roles)) {
    server.roles = [createEveryoneRole()];
    changed = true;
  }
  let everyone = server.roles.find((role) => role?.id === "everyone");
  if (!everyone) {
    everyone = createEveryoneRole();
    server.roles.push(everyone);
    changed = true;
  }
  everyone.name = "@everyone";
  everyone.position = 0;
  everyone.color = "#99aab5";
  everyone.permissions = {
    ...createEveryoneRole().permissions,
    ...(everyone.permissions && typeof everyone.permissions === "object" ? everyone.permissions : {})
  };
  for (const role of server.roles) {
    if (!role || typeof role !== "object") continue;
    if (role.id !== "everyone") {
      role.name = String(role.name || "Cargo").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 32) || "Cargo";
      role.position = Number.isFinite(role.position) ? Math.max(1, Math.floor(role.position)) : 1;
      role.color = /^#[0-9a-f]{6}$/i.test(role.color) ? role.color : "#5865f2";
      role.permissions = {
        ...everyone.permissions,
        ...(role.permissions && typeof role.permissions === "object" ? role.permissions : {})
      };
    }
    for (const id of PERMISSION_IDS) role.permissions[id] = role.permissions[id] === true;
  }
  server.roles = server.roles.filter((role, index, roles) =>
    role && typeof role.id === "string" && roles.findIndex((candidate) => candidate?.id === role.id) === index
  );
  if (!server.memberRoles || typeof server.memberRoles !== "object" || Array.isArray(server.memberRoles)) {
    server.memberRoles = {};
    changed = true;
  }
  if (!Array.isArray(server.members)) {
    server.members = [];
    changed = true;
  }
  const memberNames = new Map();
  for (const rawName of server.members) {
    const name = String(rawName || "").trim();
    const key = name.toLocaleLowerCase("pt-BR");
    if (name && !memberNames.has(key)) memberNames.set(key, name);
  }
  server.members = [...memberNames.values()];
  const validIds = new Set(server.roles.map((role) => role.id));
  const normalizedMemberRoles = {};
  for (const [member, roleIds] of Object.entries(server.memberRoles)) {
    const assigned = Array.isArray(roleIds) ? roleIds : [roleIds];
    const key = String(member).trim().toLocaleLowerCase("pt-BR");
    if (!key) continue;
    normalizedMemberRoles[key] ||= [];
    normalizedMemberRoles[key].push(...assigned.filter((id) => validIds.has(id) && id !== "everyone"));
  }
  server.memberRoles = Object.fromEntries(Object.entries(normalizedMemberRoles).map(([member, ids]) => [member, [...new Set(ids)]]));
  return changed || original !== JSON.stringify({ roles: server.roles, members: server.members, memberRoles: server.memberRoles });
}

function sortedRoles(server) {
  return [...(server.roles || [])].sort((a, b) => {
    if (a.id === "everyone") return -1;
    if (b.id === "everyone") return 1;
    return a.position - b.position || a.name.localeCompare(b.name, "pt-BR");
  });
}

function effectivePermissions(server, username, channel = null) {
  const everyone = createEveryoneRole();
  const owner = String(server.owner || server.createdBy || "").toLocaleLowerCase("pt-BR");
  if (owner && owner === String(username).toLocaleLowerCase("pt-BR")) {
    return Object.fromEntries(PERMISSION_IDS.map((id) => [id, true]));
  }

  const roles = sortedRoles(server);
  const roleById = new Map(roles.map((role) => [role.id, role]));
  const memberKey = String(username).trim().toLocaleLowerCase("pt-BR");
  const memberRoleIds = server.memberRoles?.[memberKey];
  const assignedRoles = (Array.isArray(memberRoleIds) ? memberRoleIds : memberRoleIds ? [memberRoleIds] : [])
    .map((id) => roleById.get(id))
    .filter(Boolean)
    .sort((a, b) => b.position - a.position);
  const globalRoles = [...assignedRoles, roleById.get("everyone") || everyone];
  const overrides = channel?.permissionOverrides || {};
  const result = {};

  for (const id of PERMISSION_IDS) {
    let value;
    for (const role of globalRoles) {
      if (typeof role.permissions?.[id] === "boolean") {
        value = role.permissions[id];
        break;
      }
    }
    if (typeof value !== "boolean") value = everyone.permissions[id];
    if (channel) {
      for (const role of globalRoles) {
        const override = overrides[role.id]?.[id];
        if (typeof override === "boolean") {
          value = override;
          break;
        }
      }
    }
    result[id] = value;
  }
  return result;
}

module.exports = { PERMISSIONS, PERMISSION_IDS, createEveryoneRole, normalizeServerRoles, sortedRoles, effectivePermissions };
