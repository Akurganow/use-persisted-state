import { useMemo } from 'react'

import type { PersistedStateDefinition } from '../@types/hook'

import { buildSyncDefinitionOnce, requireSyncDeclaration, type SyncDefinition } from './sync-definition'

/**
 * The internal definition behind `definition`. A definition made during render is new on every render. While nothing
 * else has used it, it takes the internal definition that this hook used first for the same storage and name. So the
 * hook keeps its subscription and its setter, and a clear through the new definition reaches the hook.
 *
 * A definition that already has an internal one keeps it, because the other hooks that use it listen there. The hook
 * then moves to that one, and its subscription and its setter change. It moves back to its first one when it gets a
 * definition that nothing else has used.
 */
export default function useSyncDefinition(definition: PersistedStateDefinition): SyncDefinition {
  const declaration = requireSyncDeclaration(definition)
  const { storage, name } = declaration
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another storage or name needs another internal definition.
  const firstUsed = useMemo(() => buildSyncDefinitionOnce(declaration), [storage, name])

  declaration.built ??= firstUsed

  return declaration.built
}
