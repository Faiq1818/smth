import backgroundModelSource from '../python/background_model.py?raw';
import polarDetectorSource from '../python/polar_detector.py?raw';
import semaphoreClassifierSource from '../python/semaphore_classifier.py?raw';
import visionPipelineSource from '../python/vision_pipeline.py?raw';

const PYODIDE_VERSION = 'v0.29.5';
const PYODIDE_INDEX_URL = `https://cdn.jsdelivr.net/pyodide/${PYODIDE_VERSION}/full/`;
const PYODIDE_MODULE_URL = `${PYODIDE_INDEX_URL}pyodide.mjs`;

let pyodide = null;
let pyInitPipeline = null;
let pyStartCalibration = null;
let pySetSensitivity = null;
let pyProcessFrame = null;
let pyGetLastMask = null;
let debugMaskEnabled = false;
let busy = false;

function postStatus(stage, progress, message) {
  self.postMessage({
    type: 'STATUS',
    payload: { stage, progress, message },
  });
}

async function handleInit({ width = 160, height = 120 }) {
  try {
    postStatus('loading-pyodide', 15, 'Mengunduh runtime Pyodide WebAssembly...');
    const { loadPyodide } = await import(/* @vite-ignore */ PYODIDE_MODULE_URL);

    pyodide = await loadPyodide({
      indexURL: PYODIDE_INDEX_URL,
    });

    postStatus('loading-packages', 50, 'Memuat NumPy & OpenCV-Python (Pure CPU WASM)...');
    await pyodide.loadPackage(['numpy', 'opencv-python']);

    postStatus('mounting-python', 82, 'Menginisialisasi modul CV Python...');
    pyodide.FS.writeFile('/home/pyodide/background_model.py', backgroundModelSource);
    pyodide.FS.writeFile('/home/pyodide/polar_detector.py', polarDetectorSource);
    pyodide.FS.writeFile('/home/pyodide/semaphore_classifier.py', semaphoreClassifierSource);
    pyodide.FS.writeFile('/home/pyodide/vision_pipeline.py', visionPipelineSource);

    await pyodide.runPythonAsync(`
import sys
if '/home/pyodide' not in sys.path:
    sys.path.insert(0, '/home/pyodide')
import vision_pipeline
`);

    const moduleProxy = pyodide.globals.get('vision_pipeline');
    pyInitPipeline = moduleProxy.init_pipeline.copy();
    pyStartCalibration = moduleProxy.start_calibration.copy();
    pySetSensitivity = moduleProxy.set_sensitivity.copy();
    pyProcessFrame = moduleProxy.process_frame.copy();
    pyGetLastMask = moduleProxy.get_last_mask_bytes.copy();
    moduleProxy.destroy();

    pyInitPipeline(width, height);

    postStatus('ready', 100, 'Engine Pure CPU Python CV siap.');
  } catch (err) {
    self.postMessage({
      type: 'ERROR',
      payload: {
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

function handleCalibrate({ frames = 24 }) {
  if (!pyStartCalibration) return;
  pyStartCalibration(frames);
}

function handleFrame({ buffer }) {
  if (!pyProcessFrame || busy) {
    return;
  }
  busy = true;
  try {
    const view = new Uint8Array(buffer);
    const jsonResult = pyProcessFrame(view, debugMaskEnabled);
    const result = JSON.parse(jsonResult);

    if (debugMaskEnabled && result.hasMask && pyGetLastMask) {
      const rawMask = pyGetLastMask();
      const maskArray =
        rawMask && typeof rawMask.toJs === 'function'
          ? rawMask.toJs({ create_proxies: false })
          : rawMask;
      if (rawMask && typeof rawMask.destroy === 'function') {
        rawMask.destroy();
      }
      const maskCopy = new Uint8Array(maskArray);
      self.postMessage(
        {
          type: 'RESULT',
          payload: { ...result, maskBuffer: maskCopy.buffer },
        },
        [maskCopy.buffer],
      );
    } else {
      self.postMessage({
        type: 'RESULT',
        payload: result,
      });
    }
  } catch (err) {
    self.postMessage({
      type: 'ERROR',
      payload: {
        message: err instanceof Error ? err.message : String(err),
      },
    });
  } finally {
    busy = false;
  }
}

self.onmessage = async (event) => {
  const { type, payload = {} } = event.data || {};
  switch (type) {
    case 'INIT':
      await handleInit(payload);
      break;
    case 'CALIBRATE':
      handleCalibrate(payload);
      break;
    case 'SET_SENSITIVITY':
      if (pySetSensitivity) {
        pySetSensitivity(Number(payload.value ?? 1.0));
      }
      break;
    case 'SET_DEBUG_MASK':
      debugMaskEnabled = Boolean(payload.enabled);
      break;
    case 'FRAME':
      handleFrame(payload);
      break;
    default:
      break;
  }
};
