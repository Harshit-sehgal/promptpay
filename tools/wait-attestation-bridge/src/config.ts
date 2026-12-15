import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface BridgeConfig {
  host?: string;
  port: number;
  provider: string;
  issuer: string;
  audience: string;
  attestationVersion: string;
  bridgeToken: string;
  privateKeyPath: string;
  publicKeyPath: string;
  generateKeyPair: boolean;
}

function getEnv(key: string, defaultValue?: string): string {
  const value = process.env[key] ?? defaultValue;
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function readEnvFile(path: string): string {
  return readFileSync(path, 'utf8').trim();
}

export function loadConfig(): BridgeConfig {
  const privateKeyPath = getEnv('PRIVATE_KEY_PATH', '.keys/bridge-private.pem');
  const publicKeyPath = getEnv('PUBLIC_KEY_PATH', '.keys/bridge-public.pem');

  let bridgeToken: string;
  const tokenPath = process.env.BRIDGE_TOKEN_PATH;
  if (tokenPath) {
    bridgeToken = readEnvFile(tokenPath);
  } else {
    bridgeToken = getEnv('BRIDGE_TOKEN').trim();
  }
  if (!bridgeToken) {
    throw new Error('BRIDGE_TOKEN must not be empty or whitespace');
  }

  const rawPort = getEnv('PORT', '4003').trim();
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`Invalid PORT value: ${rawPort}`);
  }

  return {
    host: getEnv('HOST', '127.0.0.1').trim() || '127.0.0.1',
    port,
    provider: getEnv('ATTESTATION_PROVIDER', 'ateva-stub-bridge'),
    issuer: getEnv('ISSUER', 'https://ateva.local/attestation'),
    audience: getEnv('AUDIENCE', 'ateva-client'),
    attestationVersion: getEnv('ATTESTATION_VERSION', 'stub-v1'),
    bridgeToken,
    privateKeyPath: resolve(process.cwd(), privateKeyPath),
    publicKeyPath: resolve(process.cwd(), publicKeyPath),
    generateKeyPair: getEnv('GENERATE_KEY_PAIR', 'true') === 'true',
  };
}
