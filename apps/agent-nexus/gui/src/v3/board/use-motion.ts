import { useEffect, useState } from "react";

import { getMotion, onMotionChange } from "../../settings-store.js";
import type { PetMotion } from "../../pet/model.js";

/** The one motion setting, kept current while a board is open (set in this window or another). */
export function useMotion(): PetMotion {
  const [motion, setMotion] = useState<PetMotion>(getMotion);
  useEffect(() => onMotionChange(() => setMotion(getMotion())), []);
  // Also on the document root, for the board header's dot (outside the board roots); gone when the last board closes.
  useEffect(() => {
    document.documentElement.setAttribute("data-motion", motion);
  }, [motion]);
  useEffect(() => {
    users++;
    return () => {
      if (--users === 0) document.documentElement.removeAttribute("data-motion");
    };
  }, []);
  return motion;
}

let users = 0;
