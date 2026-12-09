// E3 — OS engine: mutual exclusion for room bookings.
//
// withRoomMutex() serialises critical sections per room inside this Node process
// (a promise-chain mutex: each caller waits for the previous holder of that
// room's lock). Locks are always taken in sorted order, so two requests that
// need rooms {A,B} and {B,A} can never deadlock. Across processes/servers the
// same guarantee comes from E1's `SELECT ... FOR UPDATE` row locks on Rooms.
const locks = new Map();

export async function withRoomMutex(roomIds, fn) {
  const keys = [...new Set((Array.isArray(roomIds) ? roomIds : [roomIds]).filter((x) => x != null).map(String))].sort();
  const releases = [];
  try {
    for (const key of keys) {
      const previous = locks.get(key) || Promise.resolve();
      let release;
      const gate = new Promise((resolve) => (release = resolve));
      const tail = previous.then(() => gate);
      locks.set(key, tail);
      releases.push(() => {
        release();
        if (locks.get(key) === tail) locks.delete(key);
      });
      await previous;
    }
    return await fn();
  } finally {
    for (const release of releases.reverse()) release();
  }
}

/** Number of rooms currently locked in this process (used by tests). */
export const activeRoomLocks = () => locks.size;
