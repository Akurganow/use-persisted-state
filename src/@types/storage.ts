export interface StorageChange {
  oldValue?: string | null
  newValue?: string | null
}

export type StorageChangeListener = (changes: { [key: string]: StorageChange }) => void

export interface StorageChangeEvent {
  addListener(listener: StorageChangeListener): void
  /** Does nothing for a listener that is not registered; the hooks call it on cleanup without checking first. */
  removeListener(listener: StorageChangeListener): void
  /** Not called by the library; kept because the WebExtensions `events.Event` this contract follows has it. */
  hasListener(listener: StorageChangeListener): boolean
}

export interface Storage {
  get: (keys: string | string[]) => { [key: string]: string }
  set: (items: { [key: string]: string }) => void
  remove: (keys: string | string[]) => void
  /** Report a change only once `get` returns it, because the hooks read the entry again on each report. */
  onChanged: StorageChangeEvent
}

export interface AsyncStorage {
  get: (keys: string | string[]) => Promise<{ [key: string]: string }>
  set: (items: { [key: string]: string }) => Promise<void>
  remove: (keys: string | string[]) => Promise<void>
  /** Report a change only once `get` returns it, because the hooks read the entry again on each report. */
  onChanged: StorageChangeEvent
}
