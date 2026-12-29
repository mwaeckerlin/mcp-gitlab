// the certificates of the private CA test of the image contract, tests/make-test-certs.cjs
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { writeCertificates } = createRequire(import.meta.url)("../tests/make-test-certs.cjs") as {
  writeCertificates: (directory: string, random: (size: number) => Buffer) => void;
};

test("make-test-certs: a random serial number that starts with a zero byte gives certificates OpenSSL reads", () => {
  const directory = mkdtempSync(join(tmpdir(), "test-certs-"));
  try {
    writeCertificates(directory, (size) => Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07].slice(0, size)));
    for (const file of ["test-ca.pem", "localhost.pem"]) {
      assert.match(new X509Certificate(readFileSync(join(directory, file))).serialNumber, /^0?[1-7]/, file);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
