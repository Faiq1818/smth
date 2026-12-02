/**
 * Pure-math collision detection between active trains.
 */
export function detectTrainCollision(trains, minSafeDistance = 3.2) {
  const minDistSq = minSafeDistance * minSafeDistance;

  for (let i = 0; i < trains.length; i += 1) {
    const a = trains[i];
    if (a.finished) continue;

    for (let j = i + 1; j < trains.length; j += 1) {
      const b = trains[j];
      if (b.finished) continue;

      const dx = a.position.x - b.position.x;
      const dz = a.position.z - b.position.z;
      if (dx * dx + dz * dz < minDistSq) {
        return [a, b];
      }
    }
  }
  return null;
}
