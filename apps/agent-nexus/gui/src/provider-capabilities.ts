/**
 * What a provider can do, as the CLI states it in `providers status --json`
 * (and `agents --json`). Views ask this record, never a provider's name; the
 * keys and the built-in table are the CLI's own (src/protocol).
 */

import {
  NO_PROVIDER_CAPABILITIES,
  PROVIDER_CAPABILITIES,
  PROVIDER_CAPABILITY_KEYS,
  parseProviderCapabilities,
  type ProviderCapabilities,
  type ProviderCapability,
} from "../../src/protocol/provider-capabilities.js";

export { NO_PROVIDER_CAPABILITIES, PROVIDER_CAPABILITIES, PROVIDER_CAPABILITY_KEYS, type ProviderCapabilities, type ProviderCapability };

const builtin = (id: string): ProviderCapabilities | undefined => (Object.hasOwn(PROVIDER_CAPABILITIES, id) ? PROVIDER_CAPABILITIES[id as keyof typeof PROVIDER_CAPABILITIES] : undefined);

/** A provider's record from its readout row. Absent (a CLI from before the record, older-cli.ts):
 *  the built-in provider's own record; a provider the app has none for can do nothing. Pure. */
export function capsFromStatus(id: string, raw: unknown): ProviderCapabilities {
  return parseProviderCapabilities(raw) ?? builtin(id) ?? NO_PROVIDER_CAPABILITIES;
}

/** Look-up by provider id over the loaded providers; one not loaded reads as `capsFromStatus` without a row. Pure. */
export function capabilitiesOf(providers: readonly { id: string; capabilities?: ProviderCapabilities }[]): (id: string) => ProviderCapabilities {
  const byId = new Map(providers.flatMap((p) => (p.capabilities ? [[p.id, p.capabilities] as const] : [])));
  return (id) => byId.get(id) ?? capsFromStatus(id, undefined);
}
