import assert from "node:assert/strict";
import { test } from "node:test";
import { gradeScope, gradeScopeLabel, sortGradeScopes } from "./grade-scope";

// The grade-scope helpers are pure and live apart from price-history
// so client components can use them without pulling the server-only
// database module (pg) into the browser bundle — that import broke
// the production build (slice 18C).
test("gradeScope: raw for ungraded, COMPANY-grade otherwise", () => {
  assert.equal(gradeScope(null), "raw");
  assert.equal(gradeScope({ company: "PSA", grade: "8" }), "PSA-8");
  assert.equal(gradeScope({ company: "bgs", grade: "9.5" }), "BGS-9.5");
  assert.equal(gradeScope({ company: "", grade: "8" }), "raw");
  assert.equal(gradeScope({ company: "PSA", grade: "" }), "raw");
});

test("gradeScopeLabel and sortGradeScopes order Raw first, then by company and grade", () => {
  assert.equal(gradeScopeLabel("raw"), "Raw");
  assert.equal(gradeScopeLabel("PSA-8"), "PSA 8");
  assert.deepEqual(sortGradeScopes(["PSA-9", "raw", "BGS-9.5", "PSA-8", "weird"]), ["raw", "BGS-9.5", "PSA-8", "PSA-9", "weird"]);
});
