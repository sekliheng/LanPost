interface Leaving {
  /** Tells others and servers that we leave. May take a moment. */
  goodbye: () => Promise<unknown>;
  /** Each is tried, even if one before it fails. */
  cleanUps: readonly (() => void)[];
  exit: () => void;
  limitMs?: number;
}

/** Always ends the app. A failure on the way must not leave it running without a window. */
export async function leave({ goodbye, cleanUps, exit, limitMs = 2_000 }: Leaving): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise((resolve) => (timer = setTimeout(resolve, limitMs)));
  try {
    await Promise.race([goodbye(), limit]);
  } catch (error) {
    console.error('Could not say goodbye', error);
  }
  clearTimeout(timer);
  for (const cleanUp of cleanUps) {
    try {
      cleanUp();
    } catch (error) {
      console.error('Could not clean up', error);
    }
  }
  exit();
}
