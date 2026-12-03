import assert from "node:assert/strict";
import { test } from "node:test";
import { asCertNumber, certLookupUrl, extractCertNumber } from "./cert";

test("a PSA cert reads off the label, spaces and all", () => {
  assert.equal(extractCertNumber("PSA Cert # 12345678 GEM MT 10", "PSA"), "12345678");
  assert.equal(extractCertNumber("Cert 1234 5678", "PSA"), "12345678");
  assert.equal(extractCertNumber("Cert 1234567890", "PSA"), "1234567890");
  assert.equal(extractCertNumber("Cert 1234567", "PSA"), null);
});

test("OCR confusions are undone for digit certs", () => {
  assert.equal(extractCertNumber("Cert l2345678", "PSA"), "12345678");
  assert.equal(extractCertNumber("Cert O1234567", "PSA"), "01234567");
});

test("BGS and CGC want exactly ten digits", () => {
  assert.equal(extractCertNumber("Cert 0012345678", "BGS"), "0012345678");
  assert.equal(extractCertNumber("Cert 4023970313", "CGC"), "4023970313");
  assert.equal(extractCertNumber("Cert 12345678", "BGS"), null);
  assert.equal(extractCertNumber("Cert 12345678", "CGC"), null);
});

test("a TAG cert is one letter and seven digits", () => {
  assert.equal(extractCertNumber("TAG P5445154 GEM MINT 10", "TAG"), "P5445154");
  assert.equal(extractCertNumber("cert p5445154", "TAG"), "P5445154");
  assert.equal(extractCertNumber("P 5445154", "TAG"), "P5445154");
});

test("a keyword nearby beats a stray number of the same length", () => {
  assert.equal(extractCertNumber("2024 Bowman 12345678 Cert 87654321", "PSA"), "87654321");
});

test("cert validation trims, uppercases and rejects wrong shapes", () => {
  assert.equal(asCertNumber(" 1234-5678 ", "PSA"), "12345678");
  assert.equal(asCertNumber("p5445154", "TAG"), "P5445154");
  assert.equal(asCertNumber("12345678", "TAG"), null);
  assert.equal(asCertNumber("1234567", "PSA"), null);
  assert.equal(asCertNumber("12345678901", "PSA"), null);
  assert.equal(asCertNumber("", "PSA"), null);
  assert.equal(asCertNumber("12345678", "NOPE"), null);
});

test("lookup URLs point at each grader's own verification page", () => {
  assert.equal(certLookupUrl("PSA", "12345678"), "https://www.psacard.com/cert/12345678");
  assert.equal(certLookupUrl("CGC", "4023970313"), "https://www.cgccards.com/certlookup/4023970313/");
  assert.equal(certLookupUrl("TAG", "p5445154"), "https://my.taggrading.com/card/P5445154");
  assert.equal(certLookupUrl("BGS", "0012345678"), "https://www.beckett.com/grading/card-lookup");
  assert.equal(certLookupUrl("SGC", "1234567"), "https://gosgc.com/cert-code-lookup");
  assert.equal(certLookupUrl("NOPE", "12345678"), null);
});
