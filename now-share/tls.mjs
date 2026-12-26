// The Mac's own certificate for phone connections. Phones pin it at pairing, so no authority is needed.

import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { chmod, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const make = (keyFile, certFile) => new Promise((resolve, reject) => {
  execFile('/usr/bin/openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '3650', '-subj', '/CN=now-share', '-keyout', keyFile, '-out', certFile,
  ], (err) => (err ? reject(err) : resolve()));
});

// The short form both screens show so the owner can compare them.
export function safetyCode(certPem) {
  const hex = new X509Certificate(certPem).fingerprint256.replaceAll(':', '').slice(0, 24);
  return hex.match(/.{4}/g).join(' ');
}

export async function loadCertificate(dir) {
  const keyFile = path.join(dir, 'phone-key.pem');
  const certFile = path.join(dir, 'phone-cert.pem');
  const read = () => Promise.all([readFile(keyFile, 'utf8'), readFile(certFile, 'utf8')]);
  let pair;
  try {
    pair = await read();
  } catch {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await make(keyFile, certFile);
    await chmod(keyFile, 0o600);
    pair = await read();
  }
  const [key, cert] = pair;
  return { key, cert, code: safetyCode(cert) };
}
