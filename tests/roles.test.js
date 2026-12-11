"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createEveryoneRole, effectivePermissions, normalizeServerRoles } = require("../roles");

function serverWithRoles() {
  const everyone = createEveryoneRole();
  return {
    owner: "Owner",
    roles: [
      everyone,
      { id: "helper", name: "Helper", position: 1, color: "#5865f2", permissions: { ...everyone.permissions, sendMessages: false } },
      { id: "moderator", name: "Moderator", position: 2, color: "#5865f2", permissions: { ...everyone.permissions, sendMessages: true } }
    ],
    memberRoles: { alice: ["helper"], bob: ["helper", "moderator"] },
    members: ["Owner", "Alice", "Bob"]
  };
}

test("the owner always has every permission", () => {
  const server = serverWithRoles();
  server.roles[0].permissions = {};
  assert.ok(Object.values(effectivePermissions(server, "owner")).every(Boolean));
});

test("the highest assigned role determines general permission values", () => {
  const server = serverWithRoles();
  assert.equal(effectivePermissions(server, "Alice").sendMessages, false);
  assert.equal(effectivePermissions(server, "Bob").sendMessages, true);
});

test("channel overrides take precedence over general role permissions", () => {
  const server = serverWithRoles();
  const channel = { permissionOverrides: { helper: { sendMessages: true }, moderator: { sendMessages: false } } };
  assert.equal(effectivePermissions(server, "Alice", channel).sendMessages, true);
  assert.equal(effectivePermissions(server, "Bob", channel).sendMessages, false);
});

test("role normalization preserves @everyone and removes invalid assignments", () => {
  const server = { roles: [{ id: "staff", name: "Staff", permissions: { sendMessages: false } }], memberRoles: { alice: ["staff", "missing"] }, members: ["Alice"] };
  assert.equal(normalizeServerRoles(server), true);
  assert.equal(server.roles.find((role) => role.id === "everyone").name, "@everyone");
  assert.deepEqual(server.memberRoles.alice, ["staff"]);
  assert.equal(effectivePermissions(server, "Alice").sendMessages, false);
});
