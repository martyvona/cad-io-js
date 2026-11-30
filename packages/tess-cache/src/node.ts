// Node: the caching tessellator with stores in memory and in a directory.

export {
  CachedTessellator, cacheKey, decodeEntry, encodeEntry, FORMAT_TAG, isFailure, keyPrefix, packEntry, unpackEntry,
  type CachedTessellatorOptions, type CacheEntry, type CacheStats, type CacheStore,
} from './cache.ts';
export { DEFAULT_MEMORY_BYTES, MemoryStore } from './memory.ts';
export { DEFAULT_FILE_BYTES, FileStore, type FileStoreOptions } from './file.ts';
export { STORAGE_CAP, STORAGE_CAP_HANDHELD, STORAGE_FLOOR, STORAGE_FRACTION, storageLimit, type StorageEstimator }
  from './limit.ts';
