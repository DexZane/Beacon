import {
  beginPasskeyLogin,
  beginPasskeyRegister,
  beginStepUpPasskey,
  finishPasskeyLogin,
  finishPasskeyRegister,
  finishStepUpPasskey,
} from "../api/client";
import type { PasskeyItem } from "../types/contract";

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.credentials)
  );
}

export function base64urlToBuffer(b64u: string): ArrayBuffer {
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64u.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

export function bufferToBase64url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function registerPasskey(deviceName: string): Promise<PasskeyItem> {
  if (!isWebAuthnSupported()) {
    throw new Error("当前浏览器或非 HTTPS 环境不支持 WebAuthn / Passkey");
  }
  const opts = await beginPasskeyRegister();
  const challenge = String(opts.challenge ?? "");
  const rp = opts.rp as { id: string; name: string };
  const user = opts.user as { id: string; name: string; displayName: string };
  const excludeCredentials = Array.isArray(opts.excludeCredentials)
    ? (opts.excludeCredentials as Array<{ type: "public-key"; id: string }>).map((c) => ({
        type: "public-key" as const,
        id: base64urlToBuffer(c.id),
      }))
    : [];

  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: base64urlToBuffer(challenge),
    rp,
    user: {
      id: base64urlToBuffer(user.id),
      name: user.name,
      displayName: user.displayName,
    },
    pubKeyCredParams: (opts.pubKeyCredParams as PublicKeyCredentialParameters[]) ?? [
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -257 },
    ],
    excludeCredentials,
    authenticatorSelection: (opts.authenticatorSelection as AuthenticatorSelectionCriteria) ?? {
      residentKey: "preferred",
      userVerification: "preferred",
    },
    timeout: Number(opts.timeout ?? 60000),
    attestation: "none",
  };

  const cred = (await navigator.credentials.create({
    publicKey,
  })) as PublicKeyCredential | null;
  if (!cred) {
    throw new Error("已取消 Passkey 注册");
  }
  const resp = cred.response as AuthenticatorAttestationResponse;
  const transports =
    typeof resp.getTransports === "function" ? resp.getTransports() : undefined;

  return finishPasskeyRegister({
    challenge,
    name: deviceName.trim() || "本机 Passkey",
    client_data_json: bufferToBase64url(resp.clientDataJSON),
    attestation_object: bufferToBase64url(resp.attestationObject),
    transports,
  });
}

export async function loginWithPasskey(): Promise<{
  username: string;
  authenticated: boolean;
}> {
  if (!isWebAuthnSupported()) {
    throw new Error("当前浏览器或非 HTTPS 环境不支持 WebAuthn / Passkey");
  }
  const opts = await beginPasskeyLogin();
  const challenge = String(opts.challenge ?? "");
  const allowCredentials = Array.isArray(opts.allowCredentials)
    ? (opts.allowCredentials as Array<{ type: "public-key"; id: string }>).map((c) => ({
        type: "public-key" as const,
        id: base64urlToBuffer(c.id),
      }))
    : [];

  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: base64urlToBuffer(challenge),
    rpId: String(opts.rpId ?? window.location.hostname),
    allowCredentials,
    userVerification: "preferred",
    timeout: Number(opts.timeout ?? 60000),
  };

  const cred = (await navigator.credentials.get({
    publicKey,
  })) as PublicKeyCredential | null;
  if (!cred) {
    throw new Error("已取消 Passkey 登录");
  }
  const resp = cred.response as AuthenticatorAssertionResponse;
  return finishPasskeyLogin({
    challenge,
    credential_id: bufferToBase64url(cred.rawId),
    client_data_json: bufferToBase64url(resp.clientDataJSON),
    authenticator_data: bufferToBase64url(resp.authenticatorData),
    signature: bufferToBase64url(resp.signature),
  });
}

export async function verifyStepUpWithPasskey(): Promise<{
  verified: boolean;
  expires_at: number;
}> {
  if (!isWebAuthnSupported()) {
    throw new Error("当前浏览器或非 HTTPS 环境不支持 WebAuthn / Passkey");
  }
  const opts = await beginStepUpPasskey();
  const challenge = String(opts.challenge ?? "");
  const allowCredentials = Array.isArray(opts.allowCredentials)
    ? (opts.allowCredentials as Array<{ type: "public-key"; id: string }>).map((c) => ({
        type: "public-key" as const,
        id: base64urlToBuffer(c.id),
      }))
    : [];

  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: base64urlToBuffer(challenge),
    rpId: String(opts.rpId ?? window.location.hostname),
    allowCredentials,
    userVerification: "required",
    timeout: Number(opts.timeout ?? 60000),
  };

  const cred = (await navigator.credentials.get({
    publicKey,
  })) as PublicKeyCredential | null;
  if (!cred) {
    throw new Error("已取消 Passkey 验证");
  }
  const resp = cred.response as AuthenticatorAssertionResponse;
  return finishStepUpPasskey({
    challenge,
    credential_id: bufferToBase64url(cred.rawId),
    client_data_json: bufferToBase64url(resp.clientDataJSON),
    authenticator_data: bufferToBase64url(resp.authenticatorData),
    signature: bufferToBase64url(resp.signature),
  });
}
