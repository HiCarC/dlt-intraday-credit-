import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contract } from "@stellar/stellar-sdk";
import { creditErrors } from "../lib/credit-errors.mjs";
const load = (kind) =>
  new contract.Spec(
    JSON.parse(
      readFileSync(`frontend/src/generated/${kind}-spec.json`, "utf8"),
    ),
  ).entries.map((entry) => ({ type: entry.type, value: entry.value.toJSON() }));
for (const kind of ["credit", "oracle"])
  test(`${kind} generated error codes match CLI/browser labels`, () => {
    const actual = Object.fromEntries(
      load(kind)
        .filter((e) => e.type === "scSpecEntryUdtErrorEnumV0")
        .flatMap((e) => e.value.cases.map((c) => [c.value, c.name])),
    );
    const expected = Object.fromEntries(
      Object.entries(creditErrors).filter(([code]) =>
        kind === "credit" ? Number(code) < 200 : Number(code) >= 200,
      ),
    );
    assert.deepEqual(actual, expected);
  });
test("standalone ABI has canonical types, minimum output, and no recovery methods", () => {
  const entries = load("credit");
  const functions = Object.fromEntries(
    entries
      .filter((e) => e.type === "scSpecEntryFunctionV0")
      .map((e) => [e.value.name, e.value]),
  );
  assert.deepEqual(
    functions.__constructor.inputs.map((i) => i.name),
    ["config"],
  );
  assert.deepEqual(
    functions.liquidate.inputs.map((i) => i.name),
    ["liquidator", "borrower", "debt_amount", "min_collateral_out"],
  );
  for (const name of [
    "is_paused",
    "position",
    "custody_status",
    "nav_status",
    "liquidator_status",
    "reconcile_collateral",
  ])
    assert.ok(functions[name], name);
  for (const name of [
    "approve_collateral_release",
    "withdraw_recovered_collateral",
    "release_approved",
  ])
    assert.equal(functions[name], undefined);
  const types = new Set(
    entries.filter((e) => /Udt/.test(e.type)).map((e) => e.value.name),
  );
  function check(value) {
    if (!value || typeof value !== "object") return;
    if (value.udt)
      assert.ok(
        types.has(value.udt.name),
        `Undefined ABI type ${value.udt.name}`,
      );
    for (const child of Object.values(value)) check(child);
  }
  for (const entry of entries) check(entry.value);
});
