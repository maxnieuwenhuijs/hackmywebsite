// S3d: staff roles from three lists, the role matrix and the $100 threshold of the second approver.
// src/lib/staff-roles.ts is pure, so it is loaded here directly.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STAFF_ACTIONS,
  STAFF_ACTION_LABELS,
  actionAllowed,
  formatThreshold,
  isStaffAction,
  needsSecondApprover,
  roleAllows,
  staffRoleFor,
} from "../../src/lib/staff-roles.ts";

const ENV = {
  ADMIN_EMAILS: "boss@example.test, Both@Example.test",
  OPS_EMAILS: "ops@example.test,both@example.test,ops-and-support@example.test",
  SUPPORT_EMAILS: " support@example.test ,ops-and-support@example.test",
};

test("the role comes from the lists, the highest list wins, and the address is compared without case or spaces", () => {
  assert.equal(staffRoleFor("boss@example.test", ENV), "ADMIN");
  assert.equal(staffRoleFor("ops@example.test", ENV), "OPS");
  assert.equal(staffRoleFor("support@example.test", ENV), "SUPPORT");
  assert.equal(staffRoleFor("both@example.test", ENV), "ADMIN", "on ADMIN and OPS: ADMIN");
  assert.equal(staffRoleFor("ops-and-support@example.test", ENV), "OPS", "on OPS and SUPPORT: OPS");
  assert.equal(staffRoleFor("  SUPPORT@Example.TEST ", ENV), "SUPPORT");
  assert.equal(staffRoleFor("customer@example.test", ENV), null, "a customer has no staff role");
  assert.equal(staffRoleFor("", ENV), null);
  assert.equal(staffRoleFor(null, ENV), null);
  assert.equal(staffRoleFor("boss@example.test", {}), null, "no lists, no staff");
  assert.equal(staffRoleFor("boss@example.test.evil", ENV), null, "a whole address, not a prefix");
});

test("a role allows itself and everything below it", () => {
  assert.ok(roleAllows("ADMIN", "ADMIN") && roleAllows("ADMIN", "OPS") && roleAllows("ADMIN", "SUPPORT"));
  assert.ok(!roleAllows("OPS", "ADMIN") && roleAllows("OPS", "OPS") && roleAllows("OPS", "SUPPORT"));
  assert.ok(!roleAllows("SUPPORT", "ADMIN") && !roleAllows("SUPPORT", "OPS") && roleAllows("SUPPORT", "SUPPORT"));
  assert.ok(!roleAllows(null, "SUPPORT") && !roleAllows(undefined, "SUPPORT") && !roleAllows("USER", "SUPPORT"));
});

test("the matrix: SUPPORT works abuse tickets only, OPS runs the service and money up to the threshold, ADMIN has settings and approvals", () => {
  const byRole = (role) => Object.keys(STAFF_ACTIONS).filter((action) => STAFF_ACTIONS[action] === role).sort();
  assert.deepEqual(byRole("SUPPORT"), [
    "abuse.ticket.acknowledge",
    "abuse.ticket.close",
    "abuse.ticket.create",
    "abuse.ticket.link_run",
    "abuse.ticket.reopen",
    "abuse.ticket.unlink_run",
    "abuse.ticket.update",
  ]);
  assert.deepEqual(byRole("ADMIN"), [
    // S3a: only the owner overrides the refund rule of a deletion.
    "account.delete.override",
    "egress.pool.create",
    "egress.pool.update",
    "money.approval.approve",
    "money.approval.reject",
    "staff.2fa.reset",
    "worker.egress.update",
    "worker.register",
    "worker.rotate_token",
  ]);
  for (const action of ["run.kill", "hold.place", "payment.refund", "wallet.adjust", "clean_credit.decide", "egress.ip.quarantine", "email.flush", "domain.approve", "worker.status"]) {
    assert.equal(STAFF_ACTIONS[action], "OPS", action);
  }
  // Every key has words for the refusal page, and only the keys of the matrix count as actions.
  assert.deepEqual(Object.keys(STAFF_ACTION_LABELS).sort(), Object.keys(STAFF_ACTIONS).sort());
  assert.ok(isStaffAction("payment.refund") && !isStaffAction("constructor") && !isStaffAction("payment"));
  assert.ok(actionAllowed("SUPPORT", "abuse.ticket.close") && !actionAllowed("SUPPORT", "payment.refund"));
  assert.ok(actionAllowed("OPS", "payment.refund") && !actionAllowed("OPS", "money.approval.approve"));
  assert.ok(actionAllowed("ADMIN", "money.approval.approve") && actionAllowed("ADMIN", "abuse.ticket.create"));
});

test("above $100, either way, a money action needs a second approver; $100.00 itself does not", () => {
  assert.equal(needsSecondApprover(5_000), false);
  assert.equal(needsSecondApprover(10_000), false, "exactly $100 acts at once");
  assert.equal(needsSecondApprover(10_001), true);
  assert.equal(needsSecondApprover(-10_000), false);
  assert.equal(needsSecondApprover(-10_001), true, "a removal counts as well");
  assert.equal(needsSecondApprover(50_000), true);
  assert.equal(formatThreshold(), "$100");
});
