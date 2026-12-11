import { useState } from 'react';

function readFlags(storageKey) {
  try {
    return JSON.parse(localStorage.getItem(storageKey)) || {};
  } catch {
    return {};
  }
}

/** On/off settings by name, remembered in this browser. */
export default function useStoredFlags(storageKey) {
  const [flags, setFlags] = useState(() => readFlags(storageKey));

  const toggleFlag = (name) => {
    const changed = { ...flags, [name]: !flags[name] };
    setFlags(changed);
    try {
      localStorage.setItem(storageKey, JSON.stringify(changed));
    } catch {
      // Without storage the setting lasts until the page is closed.
    }
  };

  return [flags, toggleFlag];
}
