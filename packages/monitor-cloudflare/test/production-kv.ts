/**
 * `kv` with production's bulk-read refusal, which Miniflare does not have: a
 * bulk `get` or `getWithMetadata` as text or json over any value that is not
 * valid UTF-8 fails the whole read with `KV GET_BULK failed: 400 Bad Request`
 * (observed on production KV), where Miniflare decodes it leniently.
 */
export function withProductionBulkReads(kv: KVNamespace): KVNamespace {
    const utf8 = new TextDecoder("utf-8", { fatal: true })
    async function refuseBinary(keys: string[]): Promise<void> {
        for (const key of keys) {
            const value = await kv.get(key, "arrayBuffer")
            if (value === null) continue
            try {
                utf8.decode(value)
            } catch {
                throw new Error("KV GET_BULK failed: 400 Bad Request")
            }
        }
    }
    return new Proxy(kv, {
        get(target, prop, receiver) {
            if (prop !== "get" && prop !== "getWithMetadata") return Reflect.get(target, prop, receiver)
            const method = Reflect.get(target, prop, receiver) as (...args: unknown[]) => Promise<unknown>
            return async (key: unknown, ...rest: unknown[]) => {
                if (Array.isArray(key)) await refuseBinary(key as string[])
                return method.call(target, key, ...rest)
            }
        },
    })
}
