import assert from "node:assert/strict";
import { test } from "node:test";
import { gradeScope, gradeScopeLabel, parseQualifiedGrade, sortGradeScopes } from "./grade-scope";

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

test("qualified grades: the qualifier stays attached to the scope, in one spelling", () => {
  // Slice 4 rule: PSA-9 (OC) is a different series from PSA-9 — a
  // qualified sale never counts toward the unqualified median, and
  // vice versa. Every spelling of the same qualified grade builds
  // the same scope, so the series never splits.
  assert.equal(gradeScope({ company: "PSA", grade: "9 (OC)" }), "PSA-9 (OC)");
  assert.equal(gradeScope({ company: "PSA", grade: "9(OC)" }), "PSA-9 (OC)");
  assert.equal(gradeScope({ company: "PSA", grade: "9 OC" }), "PSA-9 (OC)");
  assert.equal(gradeScope({ company: "psa", grade: "9 (oc)" }), "PSA-9 (OC)");
  assert.equal(gradeScope({ company: "PSA", grade: "9" }), "PSA-9");
  assert.notEqual(gradeScope({ company: "PSA", grade: "9 (OC)" }), gradeScope({ company: "PSA", grade: "9" }));
  assert.equal(gradeScope({ company: "PSA", grade: "9 (MC)" }), "PSA-9 (MC)");
  assert.equal(gradeScope({ company: "PSA", grade: "9.5" }), "PSA-9.5");
  // An unknown parenthetical still scopes separately — never silently
  // folded into the unqualified series.
  assert.equal(gradeScope({ company: "PSA", grade: "9 (XX)" }), "PSA-9 (XX)");
});

test("parseQualifiedGrade: number + qualifier, normalized", () => {
  assert.deepEqual(parseQualifiedGrade("9 (OC)"), { grade: "9", qualifier: "OC" });
  assert.deepEqual(parseQualifiedGrade("9(OC)"), { grade: "9", qualifier: "OC" });
  assert.deepEqual(parseQualifiedGrade("9 OC"), { grade: "9", qualifier: "OC" });
  assert.deepEqual(parseQualifiedGrade("9"), { grade: "9", qualifier: null });
  assert.deepEqual(parseQualifiedGrade("9.0"), { grade: "9", qualifier: null });
  assert.deepEqual(parseQualifiedGrade("8.5"), { grade: "8.5", qualifier: null });
  assert.deepEqual(parseQualifiedGrade("9 (oc)"), { grade: "9", qualifier: "OC" });
  // A bare trailing word that is not a known qualifier is not split
  // off — "GEM" is a condition word, not a qualifier.
  assert.deepEqual(parseQualifiedGrade("9 GEM"), { grade: "9 GEM", qualifier: null });
  assert.equal(gradeScope({ company: "PSA", grade: "9 GEM" }), "PSA-9 GEM");
});

test("gradeScopeLabel and sortGradeScopes order Raw first, then by company and grade", () => {
  assert.equal(gradeScopeLabel("raw"), "Raw");
  assert.equal(gradeScopeLabel("PSA-8"), "PSA 8");
  assert.equal(gradeScopeLabel("PSA-9 (OC)"), "PSA 9 (OC)");
  assert.deepEqual(sortGradeScopes(["PSA-9", "raw", "BGS-9.5", "PSA-8", "weird"]), ["raw", "BGS-9.5", "PSA-8", "PSA-9", "weird"]);
  // A qualified scope sorts with its number (stable order among equal ranks).
  assert.deepEqual(sortGradeScopes(["PSA-9", "PSA-9 (OC)", "PSA-8"]), ["PSA-8", "PSA-9", "PSA-9 (OC)"]);
});
