import type { SecureKeyValueStore } from "./secure-storage";

const MANIFEST_KEY = "cab4sure.ios-app-attest.v1.manifest";
const CHUNK_PREFIX = "cab4sure.ios-app-attest.v1";
const CHUNK_SIZE = 400;
const MAX_CHUNKS = 120;
type Manifest = { version: 1; digest: string; chunks: number };

/** Attestations exceed a single SecureStore value. Commit only after verified chunk writes. */
export function createAppAttestKeyStorage(
  store: SecureKeyValueStore,
  digestHex: (value: string) => Promise<string>,
) {
  const requireAvailable = async () => {
    if (!await store.isAvailableAsync()) throw new Error("Beveiligde toestelopslag is niet beschikbaar.");
  };
  const parseManifest = (value: string | null): Manifest | null => {
    if (value === null) return null;
    const parsed = JSON.parse(value) as Manifest;
    if (!parsed || parsed.version !== 1 || !/^[a-f0-9]{64}$/.test(parsed.digest) ||
        !Number.isInteger(parsed.chunks) || parsed.chunks < 1 || parsed.chunks > MAX_CHUNKS) {
      throw new Error("De App Attest-opslag is beschadigd. Er is niets verstuurd.");
    }
    return parsed;
  };
  const chunkKey = (manifest: Manifest, index: number) => `${CHUNK_PREFIX}.${manifest.digest}.${index}`;
  return {
    async read() {
      await requireAvailable();
      const manifest = parseManifest(await store.getItemAsync(MANIFEST_KEY));
      if (!manifest) return null;
      const chunks: string[] = [];
      for (let i = 0; i < manifest.chunks; i++) {
        const chunk = await store.getItemAsync(chunkKey(manifest, i));
        if (chunk === null) throw new Error("De App Attest-opslag is onvolledig. Er is niets verstuurd.");
        chunks.push(chunk);
      }
      const payload = chunks.join("");
      if (await digestHex(payload) !== manifest.digest) {
        throw new Error("De App Attest-opslag kon niet worden gecontroleerd.");
      }
      return payload;
    },
    async write(value: string) {
      await requireAvailable();
      const previous = parseManifest(await store.getItemAsync(MANIFEST_KEY));
      const digest = await digestHex(value);
      const chunks: string[] = [];
      for (let i = 0; i < value.length; i += CHUNK_SIZE) chunks.push(value.slice(i, i + CHUNK_SIZE));
      if (!/^[a-f0-9]{64}$/.test(digest) || chunks.length < 1 || chunks.length > MAX_CHUNKS) {
        throw new Error("De App Attest-registratie is te groot of ongeldig.");
      }
      const manifest: Manifest = { version: 1, digest, chunks: chunks.length };
      // The old manifest continues pointing at the old complete snapshot until
      // the single new manifest value is committed. No in-place chunk overwrite.
      for (let i = 0; i < chunks.length; i++) {
        await store.setItemAsync(chunkKey(manifest, i), chunks[i]);
        if (await store.getItemAsync(chunkKey(manifest, i)) !== chunks[i]) {
          throw new Error("De App Attest-registratie kon niet veilig worden opgeslagen.");
        }
      }
      const serialized = JSON.stringify(manifest);
      await store.setItemAsync(MANIFEST_KEY, serialized);
      if (await store.getItemAsync(MANIFEST_KEY) !== serialized) {
        throw new Error("De App Attest-registratie kon niet worden vastgelegd.");
      }
      if (previous && previous.digest !== digest) {
        for (let i = 0; i < previous.chunks; i++) {
          await store.deleteItemAsync(chunkKey(previous, i)).catch(() => undefined);
        }
      }
    },
  };
}
