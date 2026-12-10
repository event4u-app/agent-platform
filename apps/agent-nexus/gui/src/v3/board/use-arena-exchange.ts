import { useEffect, useState } from "react";

import { getArenaExchange, onArenaExchangeChange, type ArenaExchange } from "../../settings-store.js";

/** The arena-exchange setting, kept current while a board is open (set in this window or another). */
export function useArenaExchange(): ArenaExchange {
  const [mode, setMode] = useState<ArenaExchange>(getArenaExchange);
  useEffect(() => onArenaExchangeChange(() => setMode(getArenaExchange())), []);
  return mode;
}
