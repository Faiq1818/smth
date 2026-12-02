// Logic test for MediaPipe-based semaphore classification (no browser/model needed).
// Run: node tests/pose-tracker-logic-test.mjs
import assert from 'node:assert/strict';
import { PoseTracker } from '../src/vision/pose-tracker.js';

const ASPECT = 4 / 3;

function makeLandmarks({ left = 'down', right = 'down', visible = true } = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: visible ? 0.99 : 0.01 }));
  // Raw (unmirrored) camera coords: player's LEFT shoulder appears on the image RIGHT.
  const sy = 0.5;
  lm[11] = { x: 0.62, y: sy, z: 0, visibility: 0.99 };
  lm[12] = { x: 0.38, y: sy, z: 0, visibility: 0.99 };

  const place = (shIdx, elIdx, wrIdx, rawDir, state) => {
    const sh = lm[shIdx];
    if (state === 'down') {
      lm[elIdx] = { x: sh.x + rawDir * 0.02, y: sy + 0.15, z: 0, visibility: 0.99 };
      lm[wrIdx] = { x: sh.x + rawDir * 0.03, y: sy + 0.3, z: 0, visibility: 0.99 };
    } else if (state === 'side') {
      lm[elIdx] = { x: sh.x + rawDir * 0.17, y: sy, z: 0, visibility: 0.99 };
      lm[wrIdx] = { x: sh.x + rawDir * 0.34, y: sy - 0.01, z: 0, visibility: 0.99 };
    } else if (state === 'up') {
      lm[elIdx] = { x: sh.x + rawDir * 0.1, y: sy - 0.12, z: 0, visibility: 0.99 };
      lm[wrIdx] = { x: sh.x + rawDir * 0.2, y: sy - 0.27, z: 0, visibility: 0.99 };
    } else if (state === 'forward') {
      // pointing at the camera: wrist barely moves in 2D
      lm[elIdx] = { x: sh.x + rawDir * 0.03, y: sy + 0.05, z: 0, visibility: 0.99 };
      lm[wrIdx] = { x: sh.x + rawDir * 0.05, y: sy + 0.02, z: 0, visibility: 0.99 };
    }
  };
  place(11, 13, 15, +1, left); // user's left arm -> image right side (raw)
  place(12, 14, 16, -1, right);
  if (!visible) {
    lm[15].visibility = 0.01;
    lm[16].visibility = 0.01;
  }
  return lm;
}

function run(label, state, expectedPose, expectCommand) {
  const tracker = new PoseTracker({});
  let last = null;
  let confirmed = null;
  for (let i = 0; i < 6; i += 1) {
    const result = state.noPerson ? { landmarks: [] } : { landmarks: [makeLandmarks(state)] };
    last = tracker._buildPayload(result, ASPECT);
    if (last.confirmedCommand) confirmed = last.confirmedCommand;
  }
  console.log(
    `${label.padEnd(26)} pose=${last.activePose.padEnd(7)} cmd=${String(confirmed).padEnd(5)} status=${last.status} ` +
      `L=${last.hands.left ? `${last.hands.left.angle}°/${last.hands.left.reach}` : '-'} ` +
      `R=${last.hands.right ? `${last.hands.right.angle}°/${last.hands.right.reach}` : '-'}`,
  );
  assert.equal(last.activePose, expectedPose, `${label}: pose`);
  assert.equal(confirmed, expectCommand, `${label}: command`);
  return last;
}

run('NEUTRAL arms down', { left: 'down', right: 'down' }, 'NEUTRAL', null);
run('arm pointing at camera', { left: 'forward', right: 'forward' }, 'NEUTRAL', null);
const l = run('LEFT arm sideways', { left: 'side' }, 'LEFT', 'LEFT');
assert.ok(l.hands.left.x < 0.3, 'left hand must be on screen-left in the mirrored view');
const r = run('RIGHT arm sideways', { right: 'side' }, 'RIGHT', 'RIGHT');
assert.ok(r.hands.right.x > 0.7, 'right hand must be on screen-right in the mirrored view');
run('STOP T-pose', { left: 'side', right: 'side' }, 'STOP', 'STOP');
run('GO V-up', { left: 'up', right: 'up' }, 'GO', 'GO');
run('LEFT up', { left: 'up' }, 'LEFT', 'LEFT');
run('no person', { noPerson: true }, 'NEUTRAL', null);
run('low visibility', { visible: false, left: 'side' }, 'NEUTRAL', null);

// Rapid alternation keeps tracking
const tracker = new PoseTracker({});
const cmds = [];
for (const st of ['side', 'side', 'side', 'side', 'side']) {
  // left x5 then right x5 then left x5
  void st;
}
const seq = [
  ...Array(5).fill({ left: 'side' }),
  ...Array(5).fill({ right: 'side' }),
  ...Array(5).fill({ left: 'side' }),
];
for (const st of seq) {
  const p = tracker._buildPayload({ landmarks: [makeLandmarks(st)] }, ASPECT);
  if (p.confirmedCommand) cmds.push(p.confirmedCommand);
}
console.log('rapid sequence commands:', cmds.join(','));
assert.deepEqual(cmds, ['LEFT', 'RIGHT', 'LEFT']);

console.log('ALL_POSE_LOGIC_TESTS_PASSED');
