import { meshViewerSection } from './sectionMesh.js';

const scope = /** @type {{addEventListener:(type:string,listener:(event:MessageEvent)=>void)=>void,postMessage:(message:unknown,transfer:ArrayBuffer[])=>void}} */ (/** @type {unknown} */ (globalThis));
scope.addEventListener('message', event => {
  const request = event.data;
  if (!request || request.schemaVersion !== 1 || request.type !== 'mesh' || !Number.isSafeInteger(request.id) ||
      !Array.isArray(request.models) || request.models.length > 5832) return;
  try {
    const mesh = meshViewerSection(request.section, new Map(request.models));
    const transfer = [];
    for (const layer of [mesh.solid, mesh.cutout, mesh.translucent]) {
      for (const buffer of Object.values(layer)) transfer.push(/** @type {ArrayBuffer} */ (buffer.buffer));
    }
    scope.postMessage({ schemaVersion: 1, type: 'mesh', id: request.id, mesh }, transfer);
  } catch (error) {
    scope.postMessage({ schemaVersion: 1, type: 'failed', id: request.id,
      code: error instanceof Error && 'code' in error ? error.code : 'meshFailed' }, []);
  }
});
