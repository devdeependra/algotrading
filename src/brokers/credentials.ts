import type { AuthModeSpec, BrokerAdapter, BrokerCredentials } from './types.js';

export type CredentialCheck = { ok: true; value: BrokerCredentials; mode: AuthModeSpec } | { ok: false; error: string };

/**
 * Validate user-supplied credentials against the adapter's declared auth
 * mode. Only declared fields are kept, so nothing unexpected is ever stored.
 * Error messages name the field label, never the value.
 */
export function validateCredentials(adapter: BrokerAdapter, modeId: unknown, raw: unknown): CredentialCheck {
  const mode = adapter.capabilities.auth.modes.find((m) => m.id === modeId);
  if (!mode) {
    const ids = adapter.capabilities.auth.modes.map((m) => m.id).join(', ');
    return { ok: false, error: `authMode must be one of ${ids}` };
  }
  const values: Record<string, string> = {};
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  for (const field of mode.fields) {
    const v = input[field.key];
    if (typeof v !== 'string' || v.trim() === '') return { ok: false, error: `${field.label} is required` };
    const trimmed = v.trim();
    if (field.pattern && !new RegExp(field.pattern).test(trimmed)) return { ok: false, error: `${field.label} is not in the expected format` };
    if (trimmed.length > 512) return { ok: false, error: `${field.label} is too long` };
    values[field.key] = trimmed;
  }
  return { ok: true, value: { mode: mode.id, values }, mode };
}
