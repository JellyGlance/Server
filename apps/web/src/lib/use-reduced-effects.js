import { useEffect, useState } from "react";
import { EFFECTS_EVENT, getEffectsMode, isReduced } from "./effects-mode";

// True while "Reduce motion & effects" is in force (setting or system preference).
export function useReducedEffects() {
  const [reduced, setReduced] = useState(isReduced);
  useEffect(() => {
    const sync = () => setReduced(isReduced());
    window.addEventListener(EFFECTS_EVENT, sync);
    return () => window.removeEventListener(EFFECTS_EVENT, sync);
  }, []);
  return reduced;
}

export function useEffectsMode() {
  const [mode, setMode] = useState(getEffectsMode);
  useEffect(() => {
    const sync = () => setMode(getEffectsMode());
    window.addEventListener(EFFECTS_EVENT, sync);
    return () => window.removeEventListener(EFFECTS_EVENT, sync);
  }, []);
  return mode;
}
