import { useLayoutEffect, useRef, useState } from "react";

export type SceneReadingBookmark = {
  scope: string;
  sceneId: string;
  zoneArrivalId?: string;
  replyId?: string;
  lineId: string;
  paragraph: number;
  run?: number;
  momentIndex: number;
  anchorCursor?: string;
  atEnd: boolean;
  reveal?: true;
};
type ReadingCheckpoint = {
  readStep: number;
  cursor: { key: string; offset: number };
  bookmark?: SceneReadingBookmark;
};

// One browser bookmark for the current reply. Step keys contain only scope,
// arrival, reply and line identities and paragraph/run indices. Never save prose.
const positionKey = "villages-scene-position";
type Position = ReadingCheckpoint["cursor"];
function savedPosition(): Position {
  try {
    const raw = window.localStorage.getItem(positionKey);
    const spot = raw && JSON.parse(raw);
    if (typeof spot?.key === "string" && Number.isSafeInteger(spot.offset) && spot.offset >= 0)
      return { key: spot.key, offset: spot.offset };
  } catch {
    /* Reading still works when storage is unavailable. */
  }
  return { key: "", offset: 0 };
}

export function rememberScenePosition(position?: Position) {
  try {
    if (position) window.localStorage.setItem(positionKey, JSON.stringify(position));
    else window.localStorage.removeItem(positionKey);
  } catch {
    /* Keep the in-memory checkpoint. */
  }
}

/** Retain committed positions while the panel is away; React state and layout stay local. */
export function useSceneReadingSession(isFounded?: boolean) {
  const [initial] = useState(savedPosition);
  const checkpoint = useRef<ReadingCheckpoint>({ readStep: 0, cursor: initial });
  const [reset, setReset] = useState(0);
  const anchor = useRef(initial);
  const enterAtEnd = useRef(false);
  useLayoutEffect(() => {
    if (isFounded !== false) return;
    rememberScenePosition();
    checkpoint.current = { readStep: 0, cursor: { key: "", offset: 0 } };
    setReset((current) => current + 1);
    const cleared = { key: "", offset: 0 };
    anchor.current = cleared;
    enterAtEnd.current = false;
  }, [isFounded]);
  return { checkpoint, reset, isFounded, anchor, enterAtEnd };
}
export type SceneReadingSession = ReturnType<typeof useSceneReadingSession>;
