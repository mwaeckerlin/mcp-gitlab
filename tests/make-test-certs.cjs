// writes test-ca.pem, localhost.pem and localhost.key: a test CA and a certificate for localhost signed by it
const { generateKeyPairSync, sign, randomBytes } = require('node:crypto')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const length = (n) => n < 128 ? Buffer.from([n]) : Buffer.concat([Buffer.from([0x80 | Math.ceil(n.toString(16).length / 2)]), Buffer.from(n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, '0'), 'hex')])
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), length(body.length), body]) }
const seq = (...parts) => tlv(0x30, ...parts)
const integer = (bytes) => tlv(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes)
const oid = (text) => {
  const [a, b, ...rest] = text.split('.').map(Number)
  const bytes = [40 * a + b]
  for (const value of rest) {
    const chunk = [value & 0x7f]
    for (let v = value >> 7; v > 0; v >>= 7) chunk.unshift(0x80 | (v & 0x7f))
    bytes.push(...chunk)
  }
  return tlv(0x06, Buffer.from(bytes))
}
const name = (cn) => seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn)))))
const extension = (id, value) => seq(oid(id), tlv(0x01, Buffer.from([0xff])), tlv(0x04, value))
const ecdsaSha256 = seq(oid('1.2.840.10045.4.3.2'))
const validity = seq(tlv(0x17, Buffer.from('000101000000Z')), tlv(0x18, Buffer.from('20991231235959Z')))

// a DER integer is positive and has no leading zero byte, or OpenSSL refuses the certificate
// (ERR_OSSL_ASN1_ILLEGAL_PADDING): the first byte of the random serial number lies between 01 and 7f
const serialNumber = (random) => {
  const bytes = Buffer.from(random(8))
  bytes[0] = (bytes[0] & 0x7f) || 0x01
  return bytes
}

const certificate = (serial, subject, issuer, publicKey, issuerKey, extensions) => {
  const tbs = seq(tlv(0xa0, integer(Buffer.from([2]))), integer(serial), ecdsaSha256, name(issuer), validity, name(subject),
    publicKey.export({ type: 'spki', format: 'der' }), tlv(0xa3, seq(...extensions)))
  const der = seq(tbs, ecdsaSha256, tlv(0x03, Buffer.from([0]), sign('sha256', tbs, issuerKey)))
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`
}

const writeCertificates = (directory, random = randomBytes) => {
  const ca = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const leaf = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  writeFileSync(join(directory, 'test-ca.pem'), certificate(serialNumber(random), 'sea test CA', 'sea test CA', ca.publicKey, ca.privateKey,
    [extension('2.5.29.19', seq(tlv(0x01, Buffer.from([0xff])))), extension('2.5.29.15', tlv(0x03, Buffer.from([0x01, 0x06])))]))
  writeFileSync(join(directory, 'localhost.pem'), certificate(serialNumber(random), 'localhost', 'sea test CA', leaf.publicKey, ca.privateKey,
    [extension('2.5.29.19', seq()), extension('2.5.29.17', seq(tlv(0x82, Buffer.from('localhost'))))]))
  writeFileSync(join(directory, 'localhost.key'), leaf.privateKey.export({ type: 'pkcs8', format: 'pem' }))
}

module.exports = { writeCertificates }

if (require.main === module) writeCertificates(process.cwd())
