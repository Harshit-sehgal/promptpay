import { importPKCS8, SignJWT } from 'jose';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';

import { loadConfig } from './config.js';
import { loadOrGenerateKeyPair } from './crypto.js';

const STUB_DURATION_MS = 5_000;
const MAX_JSON_BYTES = 64 * 1024;

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body too large');
  }
}

interface AttestationRequest {
  nonce: string;
  attestationSessionId: string;
  userId: string;
  deviceId: string;
  sessionId: string;
  waitStateId: string;
  provider: string;
  operationStartDeadline?: string;
  consumeDeadline?: string;
}

function tokensMatch(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a, 'utf8').digest();
  const digestB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(digestA, digestB);
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('error', fail);
    req.on('aborted', () => fail(new Error('Request aborted')));
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_JSON_BYTES) {
        req.pause();
        fail(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const body = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
  });
}

function send(res: ServerResponse, status: number, payload: unknown) {
  const data = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(data);
}

function isValidRequest(body: unknown): body is AttestationRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const record = body as Record<string, unknown>;
  const required = [
    'nonce',
    'attestationSessionId',
    'userId',
    'deviceId',
    'sessionId',
    'waitStateId',
    'provider',
  ];
  return required.every((key) => typeof record[key] === 'string' && record[key].trim().length > 0);
}

export interface BridgeServer {
  close: () => Promise<void>;
  publicKeyPem: string;
  kid: string;
  port: number;
}

export async function startBridge(config = loadConfig()): Promise<BridgeServer> {
  if (!config.bridgeToken.trim()) {
    throw new Error('Bridge cannot start without a non-empty bridgeToken');
  }
  const keyPair = loadOrGenerateKeyPair(
    config.privateKeyPath,
    config.publicKeyPath,
    config.generateKeyPair,
  );

  const privateKey = await importPKCS8(keyPair.privateKeyPem, 'RS256');

  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/attest') {
        send(res, 404, { error: 'not_found' });
        return;
      }

      const authz = req.headers.authorization ?? '';
      const token = authz.startsWith('Bearer ') ? authz.slice(7).trim() : '';
      if (!token || !tokensMatch(token, config.bridgeToken)) {
        send(res, 401, { error: 'unauthorized' });
        return;
      }

      let body: unknown;
      try {
        body = await readJson(req);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          send(res, 413, { error: 'payload_too_large' });
        } else {
          send(res, 400, { error: 'invalid_json' });
        }
        return;
      }

      if (!isValidRequest(body)) {
        send(res, 400, { error: 'invalid_request' });
        return;
      }

      if (body.provider !== config.provider) {
        send(res, 400, { error: 'provider_mismatch' });
        return;
      }

      const endedAtMs = Date.now();
      const durationMs = STUB_DURATION_MS; // stub duration; a real bridge measures the operation
      const startedAtMs = endedAtMs - durationMs;
      const nowSeconds = Math.floor(endedAtMs / 1_000);
      const nbf = nowSeconds - 1;
      const exp = nowSeconds + 300;

      const assertion = await new SignJWT({
        sub: body.userId,
        device_id: body.deviceId,
        nonce: body.nonce,
        session_id: body.sessionId,
        wait_state_id: body.waitStateId,
        provider: config.provider,
        event_id: randomUUID(),
        attestation_version: config.attestationVersion,
        started_at_ms: startedAtMs,
        ended_at_ms: endedAtMs,
        duration_ms: durationMs,
      })
        .setProtectedHeader({ alg: 'RS256', kid: keyPair.kid, typ: 'JWT' })
        .setIssuedAt()
        .setIssuer(config.issuer)
        .setAudience(config.audience)
        .setExpirationTime(exp)
        .setNotBefore(nbf)
        .sign(privateKey);

      send(res, 200, { assertion });
    } catch {
      if (!res.headersSent) {
        send(res, 500, { error: 'internal_error' });
      } else {
        res.destroy();
      }
    }
  });

  const listenHost = config.host?.trim() || '127.0.0.1';
  return new Promise<BridgeServer>((resolve, reject) => {
    const onError = (error: Error) => {
      reject(error);
    };
    server.once('error', onError);
    const httpServer = server.listen(config.port, listenHost, () => {
      server.removeListener('error', onError);
      const address = httpServer.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Unable to determine server port'));
        return;
      }
      console.log(`Wait-attestation bridge listening on ${listenHost}:${address.port}`);
      console.log(`Add this key id to WAIT_ATTESTATION_ISSUERS: ${keyPair.kid}`);
      resolve({
        publicKeyPem: keyPair.publicKeyPem,
        kid: keyPair.kid,
        port: address.port,
        close: () =>
          new Promise<void>((closeResolve, closeReject) => {
            httpServer.close((err) => (err ? closeReject(err) : closeResolve()));
          }),
      });
    });
  });
}
